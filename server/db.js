import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { computeLevelFromXp, SKINS, CAMOS } from '../shared/constants.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'solaris.db');
export const db = new DatabaseSync(DB_PATH);

// Enable WAL mode and foreign key constraints for production-grade integrity
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    callsign TEXT NOT NULL,
    is_guest INTEGER NOT NULL DEFAULT 0,
    skin_id TEXT NOT NULL DEFAULT 'sunset_runner',
    camo_id TEXT NOT NULL DEFAULT 'obsidian',
    coins INTEGER NOT NULL DEFAULT 500,
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    total_matches INTEGER NOT NULL DEFAULT 0,
    total_wins INTEGER NOT NULL DEFAULT 0,
    total_kills INTEGER NOT NULL DEFAULT 0,
    total_deaths INTEGER NOT NULL DEFAULT 0,
    total_damage INTEGER NOT NULL DEFAULT 0,
    best_kills INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_login INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS unlocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    unlocked_at INTEGER NOT NULL,
    UNIQUE (user_id, item_type, item_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL,
    map_name TEXT NOT NULL DEFAULT 'Solaris Bay',
    mode TEXT NOT NULL DEFAULT 'SOLO',
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL,
    winner_user_id INTEGER,
    winner_name TEXT NOT NULL,
    total_players INTEGER NOT NULL,
    human_players INTEGER NOT NULL,
    FOREIGN KEY (winner_user_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS match_players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id INTEGER NOT NULL,
    user_id INTEGER,
    player_name TEXT NOT NULL,
    is_bot INTEGER NOT NULL DEFAULT 0,
    placement INTEGER NOT NULL,
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    damage_dealt INTEGER NOT NULL DEFAULT 0,
    shots_fired INTEGER NOT NULL DEFAULT 0,
    shots_hit INTEGER NOT NULL DEFAULT 0,
    survival_sec INTEGER NOT NULL DEFAULT 0,
    coins_earned INTEGER NOT NULL DEFAULT 0,
    xp_earned INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_users_wins_kills ON users(total_wins DESC, total_kills DESC);
  CREATE INDEX IF NOT EXISTS idx_match_players_user ON match_players(user_id);
  CREATE INDEX IF NOT EXISTS idx_matches_ended ON matches(ended_at DESC);
`);

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + 30 * 24 * 60 * 60 * 1000; // 30 days
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(hashToken(token), userId, now, expiresAt);
  return token;
}

export function getUserUnlocks(userId) {
  const rows = db.prepare(`SELECT item_type, item_id FROM unlocks WHERE user_id = ?`).all(userId);
  const skins = new Set(['sunset_runner']);
  const camos = new Set(['obsidian']);
  for (const r of rows) {
    if (r.item_type === 'skin') skins.add(r.item_id);
    if (r.item_type === 'camo') camos.add(r.item_id);
  }
  return { skins: Array.from(skins), camos: Array.from(camos) };
}

export function formatPublicUser(row) {
  if (!row) return null;
  const unlocks = getUserUnlocks(row.id);
  return {
    id: row.id,
    username: row.username,
    callsign: row.callsign,
    isGuest: Boolean(row.is_guest),
    skinId: row.skin_id,
    camoId: row.camo_id,
    coins: row.coins,
    xp: row.xp,
    level: row.level,
    stats: {
      matches: row.total_matches,
      wins: row.total_wins,
      kills: row.total_kills,
      deaths: row.total_deaths,
      damage: row.total_damage,
      bestKills: row.best_kills,
      kd: row.total_deaths > 0 ? Number((row.total_kills / row.total_deaths).toFixed(2)) : row.total_kills,
      winRate: row.total_matches > 0 ? Math.round((row.total_wins / row.total_matches) * 100) : 0,
    },
    unlocks,
    createdAt: row.created_at,
  };
}

export function getUserByToken(token) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.* FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), Date.now());
  return row ? formatPublicUser(row) : null;
}

export function deleteSession(token) {
  if (!token) return;
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token));
}

export function registerUser(username, password, callsign) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const cleanCall = String(callsign || cleanUser).trim().slice(0, 18);

  if (!/^[a-zA-Z0-9_]{3,18}$/.test(cleanUser)) {
    throw new Error('Username must be 3-18 characters (letters, numbers, underscore).');
  }
  if (cleanPass.length < 4) {
    throw new Error('Password must be at least 4 characters.');
  }

  const existing = db.prepare(`SELECT id FROM users WHERE username = ?`).get(cleanUser);
  if (existing) {
    throw new Error('That username is already taken.');
  }

  const now = Date.now();
  const hash = bcrypt.hashSync(cleanPass, 10);
  const res = db.prepare(`
    INSERT INTO users (username, password_hash, callsign, is_guest, coins, created_at, last_login)
    VALUES (?, ?, ?, 0, 650, ?, ?)
  `).run(cleanUser, hash, cleanCall || cleanUser, now, now);

  const userId = Number(res.lastInsertRowid);
  db.prepare(`INSERT OR IGNORE INTO unlocks (user_id, item_type, item_id, unlocked_at) VALUES (?, 'skin', 'sunset_runner', ?)`).run(userId, now);
  db.prepare(`INSERT OR IGNORE INTO unlocks (user_id, item_type, item_id, unlocked_at) VALUES (?, 'camo', 'obsidian', ?)`).run(userId, now);

  const token = createSession(userId);
  const user = formatPublicUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId));
  return { token, user };
}

export function loginUser(username, password) {
  const cleanUser = String(username || '').trim();
  const row = db.prepare(`SELECT * FROM users WHERE username = ?`).get(cleanUser);
  if (!row || !bcrypt.compareSync(String(password || ''), row.password_hash)) {
    throw new Error('Invalid username or password.');
  }
  db.prepare(`UPDATE users SET last_login = ? WHERE id = ?`).run(Date.now(), row.id);
  const token = createSession(row.id);
  return { token, user: formatPublicUser(row) };
}

export function createGuestUser(preferredName) {
  const suffix = crypto.randomInt(1000, 9999);
  const cleanBase = String(preferredName || 'Drifter').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 11) || 'Drifter';
  const username = `${cleanBase}_${suffix}`;
  const now = Date.now();
  const hash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 4);

  const res = db.prepare(`
    INSERT INTO users (username, password_hash, callsign, is_guest, coins, created_at, last_login)
    VALUES (?, ?, ?, 1, 500, ?, ?)
  `).run(username, hash, cleanBase, now, now);

  const userId = Number(res.lastInsertRowid);
  db.prepare(`INSERT OR IGNORE INTO unlocks (user_id, item_type, item_id, unlocked_at) VALUES (?, 'skin', 'sunset_runner', ?)`).run(userId, now);
  db.prepare(`INSERT OR IGNORE INTO unlocks (user_id, item_type, item_id, unlocked_at) VALUES (?, 'camo', 'obsidian', ?)`).run(userId, now);

  const token = createSession(userId);
  return { token, user: formatPublicUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId)) };
}

export function updateLoadout(userId, { callsign, skinId, camoId }) {
  const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  if (!row) throw new Error('User not found.');
  const unlocks = getUserUnlocks(userId);

  const nextSkin = skinId && unlocks.skins.includes(skinId) ? skinId : row.skin_id;
  const nextCamo = camoId && unlocks.camos.includes(camoId) ? camoId : row.camo_id;
  const nextCall = callsign ? String(callsign).trim().slice(0, 18) : row.callsign;

  db.prepare(`
    UPDATE users SET callsign = ?, skin_id = ?, camo_id = ? WHERE id = ?
  `).run(nextCall || row.callsign, nextSkin, nextCamo, userId);

  return formatPublicUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId));
}

export function purchaseUnlock(userId, itemType, itemId) {
  const catalog = itemType === 'skin' ? SKINS : itemType === 'camo' ? CAMOS : null;
  if (!catalog) throw new Error('Invalid item type.');
  const item = catalog.find((i) => i.id === itemId);
  if (!item) throw new Error('Item not found.');

  const unlocks = getUserUnlocks(userId);
  const owned = itemType === 'skin' ? unlocks.skins : unlocks.camos;
  if (owned.includes(itemId)) {
    return formatPublicUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId));
  }

  db.exec('BEGIN');
  try {
    const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
    if (!user) throw new Error('User not found.');
    if (user.coins < item.cost) {
      throw new Error(`Need ${item.cost} credits (you have ${user.coins}).`);
    }
    db.prepare(`UPDATE users SET coins = coins - ? WHERE id = ?`).run(item.cost, userId);
    db.prepare(`INSERT INTO unlocks (user_id, item_type, item_id, unlocked_at) VALUES (?, ?, ?, ?)`).run(
      userId,
      itemType,
      itemId,
      Date.now()
    );
    // Auto-equip newly bought item
    if (itemType === 'skin') {
      db.prepare(`UPDATE users SET skin_id = ? WHERE id = ?`).run(itemId, userId);
    } else {
      db.prepare(`UPDATE users SET camo_id = ? WHERE id = ?`).run(itemId, userId);
    }
    db.exec('COMMIT');
    return formatPublicUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId));
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function recordMatchResult({ roomCode, startedAt, endedAt, winnerUserId, winnerName, players }) {
  const durationSec = Math.max(1, Math.round((endedAt - startedAt) / 1000));
  const humanPlayers = players.filter((p) => !p.isBot).length;

  db.exec('BEGIN');
  try {
    const res = db.prepare(`
      INSERT INTO matches (room_code, map_name, mode, started_at, ended_at, duration_sec, winner_user_id, winner_name, total_players, human_players)
      VALUES (?, 'Solaris Bay', 'SOLO', ?, ?, ?, ?, ?, ?, ?)
    `).run(roomCode, startedAt, endedAt, durationSec, winnerUserId || null, winnerName, players.length, humanPlayers);

    const matchId = Number(res.lastInsertRowid);
    const insertPlayer = db.prepare(`
      INSERT INTO match_players (
        match_id, user_id, player_name, is_bot, placement, kills, deaths,
        damage_dealt, shots_fired, shots_hit, survival_sec, coins_earned, xp_earned
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateUser = db.prepare(`
      UPDATE users SET
        coins = coins + ?,
        xp = xp + ?,
        level = ?,
        total_matches = total_matches + 1,
        total_wins = total_wins + ?,
        total_kills = total_kills + ?,
        total_deaths = total_deaths + ?,
        total_damage = total_damage + ?,
        best_kills = CASE WHEN ? > best_kills THEN ? ELSE best_kills END
      WHERE id = ?
    `);

    for (const p of players) {
      const coinsEarned = p.isBot ? 0 : Math.max(25, (p.placement === 1 ? 220 : Math.max(10, (13 - p.placement) * 14)) + p.kills * 45);
      const xpEarned = p.isBot ? 0 : Math.max(40, (p.placement === 1 ? 300 : Math.max(15, (13 - p.placement) * 18)) + p.kills * 65 + Math.round(p.damageDealt * 0.25));
      p.coinsEarned = coinsEarned;
      p.xpEarned = xpEarned;

      insertPlayer.run(
        matchId,
        p.isBot ? null : p.userId || null,
        p.name,
        p.isBot ? 1 : 0,
        p.placement,
        p.kills,
        p.placement === 1 ? 0 : 1,
        Math.round(p.damageDealt),
        p.shotsFired || 0,
        p.shotsHit || 0,
        Math.round(p.survivalSec),
        coinsEarned,
        xpEarned
      );

      if (!p.isBot && p.userId) {
        const cur = db.prepare(`SELECT xp FROM users WHERE id = ?`).get(p.userId);
        if (cur) {
          const newLevel = computeLevelFromXp(cur.xp + xpEarned);
          updateUser.run(
            coinsEarned,
            xpEarned,
            newLevel,
            p.placement === 1 ? 1 : 0,
            p.kills,
            p.placement === 1 ? 0 : 1,
            Math.round(p.damageDealt),
            p.kills,
            p.kills,
            p.userId
          );
        }
      }
    }

    db.exec('COMMIT');
    return matchId;
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('[DB] recordMatchResult failed:', err);
    return null;
  }
}

export function getLeaderboard(limit = 20) {
  return db.prepare(`
    SELECT id, username, callsign, skin_id, level, total_matches, total_wins, total_kills, total_deaths, total_damage, best_kills
    FROM users
    WHERE total_matches > 0
    ORDER BY total_wins DESC, total_kills DESC, total_damage DESC
    LIMIT ?
  `).all(limit).map((r, i) => ({
    rank: i + 1,
    id: r.id,
    callsign: r.callsign,
    skinId: r.skin_id,
    level: r.level,
    matches: r.total_matches,
    wins: r.total_wins,
    kills: r.total_kills,
    kd: r.total_deaths > 0 ? Number((r.total_kills / r.total_deaths).toFixed(2)) : r.total_kills,
    damage: r.total_damage,
    bestKills: r.best_kills,
  }));
}

export function getRecentMatches(userId = null, limit = 15) {
  if (userId) {
    return db.prepare(`
      SELECT m.id, m.room_code, m.map_name, m.ended_at, m.duration_sec, m.winner_name, m.total_players,
             mp.placement, mp.kills, mp.damage_dealt, mp.survival_sec, mp.coins_earned, mp.xp_earned
      FROM match_players mp
      JOIN matches m ON m.id = mp.match_id
      WHERE mp.user_id = ?
      ORDER BY m.ended_at DESC
      LIMIT ?
    `).all(userId, limit);
  }
  return db.prepare(`
    SELECT id, room_code, map_name, ended_at, duration_sec, winner_name, total_players, human_players
    FROM matches
    ORDER BY ended_at DESC
    LIMIT ?
  `).all(limit);
}

/**
 * Seeds a handful of realistic initial champion records once if DB is empty
 * so the leaderboard and match feed feel populated on first launch.
 */
function seedInitialRecords() {
  const count = db.prepare(`SELECT COUNT(*) AS c FROM users`).get().c;
  if (count > 0) return;

  const now = Date.now();
  const seeds = [
    { username: 'SunsetAce', callsign: 'SunsetAce', skin: 'golden_syndicate', level: 11, matches: 24, wins: 8, kills: 79, deaths: 16, dmg: 14820, best: 9 },
    { username: 'VinewoodKing', callsign: 'VinewoodKing', skin: 'downtown_ghost', level: 9, matches: 19, wins: 5, kills: 58, deaths: 14, dmg: 11240, best: 7 },
    { username: 'MarinaWolf', callsign: 'MarinaWolf', skin: 'viper_ops', level: 7, matches: 15, wins: 3, kills: 41, deaths: 12, dmg: 8390, best: 6 },
    { username: 'HarborDrift', callsign: 'HarborDrift', skin: 'harbor_enforcer', level: 6, matches: 11, wins: 2, kills: 29, deaths: 9, dmg: 5910, best: 5 },
    { username: 'CoastRunner', callsign: 'CoastRunner', skin: 'coast_guard', level: 4, matches: 8, wins: 1, kills: 19, deaths: 7, dmg: 3820, best: 4 },
  ];

  const hash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 4);
  for (const s of seeds) {
    const res = db.prepare(`
      INSERT INTO users (username, password_hash, callsign, is_guest, skin_id, coins, xp, level,
        total_matches, total_wins, total_kills, total_deaths, total_damage, best_kills, created_at, last_login)
      VALUES (?, ?, ?, 0, ?, 900, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(s.username, hash, s.callsign, s.skin, s.level * s.level * 180, s.level, s.matches, s.wins, s.kills, s.deaths, s.dmg, s.best, now - 86400000 * 7, now - 3600000);
    const uid = Number(res.lastInsertRowid);
    db.prepare(`INSERT OR IGNORE INTO unlocks (user_id, item_type, item_id, unlocked_at) VALUES (?, 'skin', ?, ?)`).run(uid, s.skin, now);
  }
}

seedInitialRecords();
