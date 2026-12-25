import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Server } from 'socket.io';
import {
  getUserByToken,
  registerUser,
  loginUser,
  createGuestUser,
  deleteSession,
  updateLoadout,
  purchaseUnlock,
  getLeaderboard,
  getRecentMatches,
} from './db.js';
import { GameRoom } from './gameRoom.js';
import { SKINS, CAMOS, WEAPON_LIST, GAME_CONFIG } from '../shared/constants.js';

const PORT = Number(process.env.PORT || 3000);
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 20000,
});

app.use(express.json());
app.get('/favicon.ico', (_req, res) => res.status(204).end());

// Auth helper extracting Bearer token
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const user = getUserByToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = user;
  req.token = token;
  next();
}

// ---------- REST API ----------
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    title: GAME_CONFIG.TITLE,
    activeRooms: rooms.size,
    onlinePlayers: io.engine.clientsCount,
  });
});

app.get('/api/catalog', (_req, res) => {
  res.json({
    skins: SKINS,
    camos: CAMOS,
    weapons: WEAPON_LIST,
  });
});

app.post('/api/auth/register', (req, res) => {
  try {
    const result = registerUser(req.body?.username, req.body?.password, req.body?.callsign);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const result = loginUser(req.body?.username, req.body?.password);
    res.json(result);
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

app.post('/api/auth/guest', (req, res) => {
  try {
    const result = createGuestUser(req.body?.name);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  deleteSession(token);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.put('/api/loadout', requireAuth, (req, res) => {
  try {
    const user = updateLoadout(req.user.id, req.body || {});
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/shop/unlock', requireAuth, (req, res) => {
  try {
    const user = purchaseUnlock(req.user.id, req.body?.itemType, req.body?.itemId);
    res.json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/leaderboard', (_req, res) => {
  res.json({ leaderboard: getLeaderboard(25) });
});

app.get('/api/matches/recent', (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const user = getUserByToken(token);
  const scope = req.query.scope === 'mine' && user ? user.id : null;
  res.json({ matches: getRecentMatches(scope, 20) });
});

// Room directory
const rooms = new Map(); // code -> GameRoom
const socketToRoom = new Map(); // socket.id -> code

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 5; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

function getOrCreatePublicRoom() {
  for (const room of rooms.values()) {
    if (!room.isPrivate && room.state === 'lobby' && room.getHumanCount() < GAME_CONFIG.MAX_PLAYERS_PER_ROOM) {
      return room;
    }
  }
  let code = makeRoomCode();
  while (rooms.has(code)) code = makeRoomCode();
  const room = new GameRoom(io, code, { isPrivate: false });
  rooms.set(code, room);
  return room;
}

app.get('/api/rooms', (_req, res) => {
  const list = [];
  for (const r of rooms.values()) {
    if (r.isPrivate || r.state === 'finished') continue;
    list.push({
      code: r.code,
      state: r.state,
      humans: r.getHumanCount(),
      total: r.players.size,
      maxPlayers: GAME_CONFIG.MAX_PLAYERS_PER_ROOM,
      countdown: Math.ceil(r.lobbyTimer),
    });
  }
  res.json({ rooms: list, onlinePlayers: io.engine.clientsCount });
});

// Periodically clean up empty/finished rooms
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (room.getHumanCount() === 0 && room.emptySince > 0 && now - room.emptySince > 15000) {
      room.stopLoop();
      rooms.delete(code);
    } else if (room.state === 'finished' && room.endedAt > 0 && now - room.endedAt > 90000) {
      room.stopLoop();
      rooms.delete(code);
    }
  }
}, 10000);

// ---------- Socket.io Multiplayer ----------
io.on('connection', (socket) => {
  let activeUser = null;
  const authToken = socket.handshake.auth?.token;
  if (authToken) {
    activeUser = getUserByToken(authToken);
  }

  function leaveCurrentRoom() {
    const prevCode = socketToRoom.get(socket.id);
    if (!prevCode) return;
    const prevRoom = rooms.get(prevCode);
    if (prevRoom) prevRoom.removePlayer(socket.id);
    socketToRoom.delete(socket.id);
  }

  socket.on('auth:refresh', ({ token } = {}) => {
    activeUser = getUserByToken(token);
  });

  socket.on('room:quick_join', (payload = {}) => {
    leaveCurrentRoom();
    if (payload.token) activeUser = getUserByToken(payload.token);
    const room = getOrCreatePublicRoom();
    socketToRoom.set(socket.id, room.code);
    room.addHumanPlayer(socket, activeUser, payload.loadout);
    if (payload.instantStart) {
      room.startMatchNow();
    }
  });

  socket.on('room:create', (payload = {}) => {
    leaveCurrentRoom();
    if (payload.token) activeUser = getUserByToken(payload.token);
    let code = makeRoomCode();
    while (rooms.has(code)) code = makeRoomCode();
    const room = new GameRoom(io, code, {
      isPrivate: Boolean(payload.isPrivate),
      hostName: activeUser?.callsign || 'HOST',
    });
    rooms.set(code, room);
    socketToRoom.set(socket.id, code);
    room.addHumanPlayer(socket, activeUser, payload.loadout);
  });

  socket.on('room:join', (payload = {}) => {
    const code = String(payload.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      socket.emit('room:error', { error: `Room "${code}" not found.` });
      return;
    }
    if (room.state !== 'lobby') {
      socket.emit('room:error', { error: `Room "${code}" is already in progress.` });
      return;
    }
    leaveCurrentRoom();
    if (payload.token) activeUser = getUserByToken(payload.token);
    socketToRoom.set(socket.id, code);
    room.addHumanPlayer(socket, activeUser, payload.loadout);
  });

  socket.on('room:start_now', () => {
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (room && room.state === 'lobby') {
      room.startMatchNow();
    }
  });

  socket.on('room:leave', () => {
    leaveCurrentRoom();
  });

  socket.on('input', (inp) => {
    const code = socketToRoom.get(socket.id);
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p || !p.alive) return;
    p.input = {
      forward: Boolean(inp?.f),
      backward: Boolean(inp?.b),
      left: Boolean(inp?.l),
      right: Boolean(inp?.r),
      sprint: Boolean(inp?.sp),
      crouch: Boolean(inp?.cr),
      jump: Boolean(inp?.j),
      ads: Boolean(inp?.ad),
      firing: Boolean(inp?.fr),
      yaw: Number(inp?.yw) || 0,
      pitch: Number(inp?.pt) || 0,
    };
  });

  socket.on('action:reload', () => {
    const room = rooms.get(socketToRoom.get(socket.id));
    const p = room?.players.get(socket.id);
    if (p && p.alive) room.startReload(p);
  });

  socket.on('action:heal', () => {
    const room = rooms.get(socketToRoom.get(socket.id));
    const p = room?.players.get(socket.id);
    if (p && p.alive) room.startHeal(p);
  });

  socket.on('action:slot', (slotIdx) => {
    const room = rooms.get(socketToRoom.get(socket.id));
    const p = room?.players.get(socket.id);
    if (p && p.alive) room.switchSlot(p, Number(slotIdx));
  });

  socket.on('action:loot', () => {
    const room = rooms.get(socketToRoom.get(socket.id));
    const p = room?.players.get(socket.id);
    if (p && p.alive) room.lootNearest(p);
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom();
  });
});

// Serve built Vite frontend
const DIST_DIR = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.send('<h1>SOLARIS: DROP Server Running</h1><p>Run <code>npm run build</code> first to compile the 3D client.</p>');
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`SOLARIS: DROP running at http://localhost:${PORT}`);
});
