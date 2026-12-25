import crypto from 'node:crypto';
import {
  GAME_CONFIG,
  WEAPONS,
  ZONE_PHASES,
  BOT_NAMES,
  SKINS,
  CAMOS,
  getWeaponById,
} from '../shared/constants.js';
import {
  MAP_DATA,
  getGroundHeight,
  resolvePlayerCollision,
  raycastWorld,
} from '../shared/mapData.js';
import { recordMatchResult } from './db.js';

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function dist2D(x1, z1, x2, z2) {
  return Math.hypot(x2 - x1, z2 - z1);
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Ray vs vertical player cylinder check for authoritative hit detection + headshot bonus.
 */
function rayHitPlayer(ox, oy, oz, dx, dy, dz, target, maxDist) {
  const height = target.crouching ? GAME_CONFIG.CROUCH_HEIGHT : GAME_CONFIG.PLAYER_HEIGHT;
  const radius = GAME_CONFIG.PLAYER_RADIUS + 0.14; // slight generous shooter hitfeel

  const cx = target.x;
  const cz = target.z;
  const rx = ox - cx;
  const rz = oz - cz;

  const a = dx * dx + dz * dz;
  if (a < 1e-6) return null;
  const b = 2 * (rx * dx + rz * dz);
  const c = rx * rx + rz * rz - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const sqrtD = Math.sqrt(disc);
  let t = (-b - sqrtD) / (2 * a);
  if (t < 0) t = (-b + sqrtD) / (2 * a);
  if (t < 0 || t > maxDist) return null;

  const hitY = oy + dy * t;
  const footY = target.y;
  if (hitY < footY - 0.1 || hitY > footY + height + 0.18) return null;

  const headThreshold = footY + height * 0.78;
  return { t, headshot: hitY >= headThreshold, hitY };
}

export class GameRoom {
  constructor(io, code, { isPrivate = false, hostName = 'SOLARIS' } = {}) {
    this.io = io;
    this.code = code;
    this.isPrivate = isPrivate;
    this.hostName = hostName;
    this.state = 'lobby'; // lobby | dropping | playing | finished
    this.players = new Map(); // id -> playerState
    this.loot = new Map(); // id -> lootItem
    this.killFeed = [];
    this.pendingShots = [];
    this.pendingHits = [];
    this.lobbyTimer = GAME_CONFIG.LOBBY_COUNTDOWN_SEC;
    this.dropTimer = 0;
    this.startedAt = 0;
    this.endedAt = 0;
    this.matchTime = 0;
    this.nextLootId = 1;
    this.nextAirdropTime = 28;
    this.airdrop = null; // { id, x, y, z, targetY, landed, looted, planeX, planeZ }
    this.winnerId = null;

    // Safe zone state
    this.zone = {
      phase: 0,
      status: 'waiting', // waiting | shrinking
      timer: ZONE_PHASES[0].wait,
      cx: 0,
      cz: 0,
      radius: 175,
      targetCx: 0,
      targetCz: 0,
      targetRadius: ZONE_PHASES[0].radius,
      startCx: 0,
      startCz: 0,
      startRadius: 175,
      dps: ZONE_PHASES[0].dps,
    };

    this.interval = null;
    this.lastTick = Date.now();
    this.emptySince = Date.now();
  }

  getHumanCount() {
    let c = 0;
    for (const p of this.players.values()) {
      if (!p.isBot) c++;
    }
    return c;
  }

  getAlivePlayers() {
    const arr = [];
    for (const p of this.players.values()) {
      if (p.alive) arr.push(p);
    }
    return arr;
  }

  addHumanPlayer(socket, user, desiredLoadout) {
    const id = socket.id;
    const spawn = MAP_DATA.spawnPoints[Math.floor(Math.random() * MAP_DATA.spawnPoints.length)];
    const gy = getGroundHeight(spawn.x, spawn.z);

    const player = {
      id,
      socket,
      userId: user?.id || null,
      name: (desiredLoadout?.callsign || user?.callsign || 'Survivor').slice(0, 18),
      skinId: desiredLoadout?.skinId || user?.skinId || 'sunset_runner',
      camoId: desiredLoadout?.camoId || user?.camoId || 'obsidian',
      isBot: false,
      x: spawn.x + randRange(-2, 2),
      y: gy,
      z: spawn.z + randRange(-2, 2),
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      pitch: 0,
      onGround: true,
      crouching: false,
      sprinting: false,
      ads: false,
      dropping: false,
      alive: true,
      hp: GAME_CONFIG.MAX_HP,
      shield: 30,
      medkits: 1,
      healingTimer: 0,
      reloadTimer: 0,
      fireCooldown: 0,
      activeSlot: 0,
      weapons: [
        { id: 'm9', ammo: WEAPONS.m9.magSize, reserve: WEAPONS.m9.defaultAmmo },
        null,
        null,
      ],
      kills: 0,
      damageDealt: 0,
      shotsFired: 0,
      shotsHit: 0,
      placement: 1,
      survivalSec: 0,
      input: {
        forward: false,
        backward: false,
        left: false,
        right: false,
        sprint: false,
        crouch: false,
        jump: false,
        ads: false,
        firing: false,
        yaw: 0,
        pitch: 0,
      },
      // Stats snapshot when match finishes
      coinsEarned: 0,
      xpEarned: 0,
    };

    this.players.set(id, player);
    socket.join(this.code);
    this.emptySince = 0;

    if (!this.interval) {
      this.startLoop();
    }

    socket.emit('room:joined', {
      roomCode: this.code,
      playerId: id,
      state: this.state,
      isPrivate: this.isPrivate,
    });

    this.broadcastLobbyState();
    return player;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.socket) p.socket.leave(this.code);
    this.players.delete(id);
    if (this.getHumanCount() === 0) {
      this.emptySince = Date.now();
    }
    if (this.state === 'lobby') {
      this.broadcastLobbyState();
    }
  }

  startMatchNow() {
    if (this.state !== 'lobby') return;
    this.state = 'dropping';
    this.startedAt = Date.now();
    this.dropTimer = GAME_CONFIG.DROP_PHASE_SEC;
    this.matchTime = 0;
    this.killFeed = [];
    this.airdrop = null;
    this.nextAirdropTime = 24;
    this.winnerId = null;

    // Reset zone with randomized final coastal district center!
    const finalAngle = randRange(0, Math.PI * 2);
    const finalDist = randRange(8, 48);
    const zcx = Math.cos(finalAngle) * finalDist;
    const zcz = Math.sin(finalAngle) * finalDist;
    this.zone = {
      phase: 0,
      status: 'waiting',
      timer: ZONE_PHASES[0].wait,
      cx: 0,
      cz: 0,
      radius: 178,
      startCx: 0,
      startCz: 0,
      startRadius: 178,
      targetCx: zcx,
      targetCz: zcz,
      targetRadius: ZONE_PHASES[0].radius,
      dps: ZONE_PHASES[0].dps,
    };

    // Fill empty slots with smart AI bots up to MAX_PLAYERS_PER_ROOM
    const usedNames = new Set(Array.from(this.players.values()).map((p) => p.name));
    const shuffledBots = [...BOT_NAMES].sort(() => Math.random() - 0.5);
    let botIdx = 0;
    while (this.players.size < GAME_CONFIG.MAX_PLAYERS_PER_ROOM && botIdx < shuffledBots.length) {
      const bName = shuffledBots[botIdx++];
      if (usedNames.has(bName)) continue;
      usedNames.add(bName);
      this.spawnBot(bName);
    }

    // Place all combatants in the sky around Solaris Bay for the drop-in!
    const playersArr = Array.from(this.players.values());
    playersArr.forEach((p, idx) => {
      const sp = MAP_DATA.spawnPoints[idx % MAP_DATA.spawnPoints.length];
      p.x = sp.x + randRange(-14, 14);
      p.z = sp.z + randRange(-14, 14);
      p.y = GAME_CONFIG.DROP_START_HEIGHT + randRange(-6, 10);
      p.vx = 0;
      p.vy = -7.5;
      p.vz = 0;
      p.yaw = Math.atan2(-p.x, -p.z);
      p.dropping = true;
      p.onGround = false;
      p.alive = true;
      p.hp = GAME_CONFIG.MAX_HP;
      p.shield = 25;
      p.medkits = 1;
      p.healingTimer = 0;
      p.reloadTimer = 0;
      p.fireCooldown = 0;
      p.kills = 0;
      p.damageDealt = 0;
      p.shotsFired = 0;
      p.shotsHit = 0;
      p.survivalSec = 0;
      p.placement = playersArr.length;
      p.activeSlot = 0;
      // Start with M9 sidearm so drop-in fights feel crisp immediately
      p.weapons = [
        { id: 'm9', ammo: WEAPONS.m9.magSize, reserve: WEAPONS.m9.defaultAmmo },
        null,
        null,
      ];
    });

    this.spawnInitialLoot();

    this.io.to(this.code).emit('match:started', {
      roomCode: this.code,
      totalPlayers: this.players.size,
      dropSec: GAME_CONFIG.DROP_PHASE_SEC,
      zone: this.zone,
    });
  }

  spawnBot(name) {
    const id = `bot_${crypto.randomBytes(4).toString('hex')}`;
    const skin = SKINS[Math.floor(Math.random() * SKINS.length)].id;
    const camo = CAMOS[Math.floor(Math.random() * CAMOS.length)].id;
    this.players.set(id, {
      id,
      socket: null,
      userId: null,
      name,
      skinId: skin,
      camoId: camo,
      isBot: true,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      pitch: 0,
      onGround: false,
      crouching: false,
      sprinting: false,
      ads: false,
      dropping: true,
      alive: true,
      hp: 88, // tuned slightly under human max for great solo feel
      shield: 20,
      medkits: 1,
      healingTimer: 0,
      reloadTimer: 0,
      fireCooldown: 0,
      activeSlot: 0,
      weapons: [{ id: 'm9', ammo: WEAPONS.m9.magSize, reserve: WEAPONS.m9.defaultAmmo }, null, null],
      kills: 0,
      damageDealt: 0,
      shotsFired: 0,
      shotsHit: 0,
      placement: 12,
      survivalSec: 0,
      input: {},
      ai: {
        goalX: randRange(-60, 60),
        goalZ: randRange(-60, 60),
        repathTimer: randRange(1, 3),
        strafeDir: Math.random() > 0.5 ? 1 : -1,
        strafeTimer: randRange(0.8, 2.2),
        skill: randRange(0.28, 0.52), // realistic human-beatable aim accuracy
        targetId: null,
        aggroTimer: 0,
      },
    });
  }

  spawnInitialLoot() {
    this.loot.clear();
    const weaponPool = ['vektor', 'vektor', 'sol47', 'sol47', 'striker12', 'aegis', 'vektor', 'sol47'];

    for (const sp of MAP_DATA.lootSpawns) {
      const y = getGroundHeight(sp.x, sp.z);
      const roll = Math.random();
      if (roll < 0.48) {
        const wId = weaponPool[Math.floor(Math.random() * weaponPool.length)];
        this.addLootItem('weapon', wId, sp.x + randRange(-1.2, 1.2), y, sp.z + randRange(-1.2, 1.2));
      } else if (roll < 0.72) {
        this.addLootItem('medkit', 'medkit', sp.x + randRange(-1.1, 1.1), y, sp.z + randRange(-1.1, 1.1));
      } else if (roll < 0.88) {
        this.addLootItem('armor', 'armor', sp.x + randRange(-1.1, 1.1), y, sp.z + randRange(-1.1, 1.1));
      } else {
        this.addLootItem('ammo', 'ammo_pack', sp.x + randRange(-1.1, 1.1), y, sp.z + randRange(-1.1, 1.1));
      }
      // Bonus secondary pickup at hotspots
      if (Math.random() < 0.36) {
        const kind = Math.random() < 0.5 ? 'armor' : 'medkit';
        this.addLootItem(kind, kind, sp.x + randRange(-2.2, 2.2), y, sp.z + randRange(-2.2, 2.2));
      }
    }
  }

  addLootItem(kind, itemId, x, y, z) {
    const id = `l_${this.nextLootId++}`;
    this.loot.set(id, { id, kind, itemId, x, y, z });
    return id;
  }

  startLoop() {
    this.lastTick = Date.now();
    const tickMs = Math.round(1000 / GAME_CONFIG.TICK_RATE);
    this.interval = setInterval(() => this.tick(), tickMs);
  }

  stopLoop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  tick() {
    const now = Date.now();
    const dt = Math.min(0.1, Math.max(0.005, (now - this.lastTick) / 1000));
    this.lastTick = now;

    if (this.state === 'lobby') {
      if (this.getHumanCount() > 0) {
        this.lobbyTimer -= dt;
        if (this.lobbyTimer <= 0) {
          this.startMatchNow();
        } else if (Math.floor(this.lobbyTimer * 2) !== Math.floor((this.lobbyTimer + dt) * 2)) {
          this.broadcastLobbyState();
        }
      }
      return;
    }

    if (this.state === 'finished') {
      return;
    }

    this.matchTime += dt;

    if (this.state === 'dropping') {
      this.dropTimer -= dt;
      if (this.dropTimer <= 0) {
        this.state = 'playing';
        for (const p of this.players.values()) {
          if (p.dropping) {
            p.dropping = false;
            p.y = getGroundHeight(p.x, p.z);
            p.onGround = true;
            p.vy = 0;
          }
        }
      }
    }

    // Update safe zone during playing phase
    if (this.state === 'playing') {
      this.updateZone(dt);
      this.updateAirdrop(dt);
    }

    // Update every alive player & bot
    const alive = this.getAlivePlayers();
    for (const p of alive) {
      p.survivalSec = this.matchTime;
      if (p.isBot) {
        this.updateBotAI(p, dt, alive);
      }
      this.updatePlayerPhysicsAndActions(p, dt);

      // Storm damage outside safe zone
      if (this.state === 'playing') {
        const d = dist2D(p.x, p.z, this.zone.cx, this.zone.cz);
        if (d > this.zone.radius) {
          this.applyDamage(p, this.zone.dps * dt, null, 'STORM', false, true);
        }
      }
    }

    // Check victory condition
    const remaining = this.getAlivePlayers();
    if (this.state === 'playing' && remaining.length <= 1) {
      this.finishMatch(remaining[0] || null);
    }

    this.broadcastSnapshot();
    this.pendingShots.length = 0;
    this.pendingHits.length = 0;
  }

  updateZone(dt) {
    const z = this.zone;
    const phaseCfg = ZONE_PHASES[Math.min(z.phase, ZONE_PHASES.length - 1)];
    z.timer -= dt;

    if (z.status === 'waiting') {
      if (z.timer <= 0) {
        z.status = 'shrinking';
        z.timer = phaseCfg.shrink;
        z.startCx = z.cx;
        z.startCz = z.cz;
        z.startRadius = z.radius;
        z.dps = phaseCfg.dps;
        this.io.to(this.code).emit('zone:alert', { phase: z.phase + 1, status: 'shrinking', dps: z.dps });
      }
    } else {
      const progress = clamp(1 - z.timer / Math.max(0.1, phaseCfg.shrink), 0, 1);
      z.cx = z.startCx + (z.targetCx - z.startCx) * progress;
      z.cz = z.startCz + (z.targetCz - z.startCz) * progress;
      z.radius = z.startRadius + (z.targetRadius - z.startRadius) * progress;
      if (z.timer <= 0) {
        z.phase = Math.min(z.phase + 1, ZONE_PHASES.length - 1);
        const nextCfg = ZONE_PHASES[z.phase];
        z.status = 'waiting';
        z.timer = nextCfg.wait;
        // Shift next center slightly inside current zone
        const shift = randRange(0, Math.max(0, z.radius * 0.25));
        const ang = randRange(0, Math.PI * 2);
        z.targetCx = clamp(z.cx + Math.cos(ang) * shift, -90, 90);
        z.targetCz = clamp(z.cz + Math.sin(ang) * shift, -90, 90);
        z.targetRadius = nextCfg.radius;
      }
    }
  }

  updateAirdrop(dt) {
    if (!this.airdrop && this.matchTime >= this.nextAirdropTime) {
      const ax = clamp(this.zone.targetCx + randRange(-26, 26), -70, 70);
      const az = clamp(this.zone.targetCz + randRange(-26, 26), -70, 70);
      const groundY = getGroundHeight(ax, az);
      this.airdrop = {
        id: `drop_${Date.now()}`,
        x: ax,
        y: 68,
        z: az,
        groundY,
        landed: false,
        looted: false,
        planeX: -195,
        planeZ: az,
      };
      this.io.to(this.code).emit('airdrop:incoming', { x: ax, z: az });
    }
    if (this.airdrop) {
      this.airdrop.planeX = Math.min(240, this.airdrop.planeX + 34 * dt);
      if (!this.airdrop.landed) {
        this.airdrop.y = Math.max(this.airdrop.groundY, this.airdrop.y - 7.2 * dt);
        if (this.airdrop.y <= this.airdrop.groundY + 0.05) {
          this.airdrop.landed = true;
        }
      }
    }
  }

  updateBotAI(bot, dt, alivePlayers) {
    const ai = bot.ai;
    const inp = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      sprint: false,
      crouch: false,
      jump: false,
      ads: false,
      firing: false,
      yaw: bot.yaw,
      pitch: 0,
    };

    if (bot.dropping) {
      const dx = ai.goalX - bot.x;
      const dz = ai.goalZ - bot.z;
      inp.yaw = Math.atan2(-dx, -dz);
      inp.forward = true;
      bot.input = inp;
      return;
    }

    // Check zone pull
    const distFromZone = dist2D(bot.x, bot.z, this.zone.targetCx, this.zone.targetCz);
    const mustMoveToZone = distFromZone > this.zone.radius * 0.85;

    // Heal if hurt and safe
    if (bot.hp < 52 && bot.medkits > 0 && bot.healingTimer <= 0 && !ai.targetId) {
      this.startHeal(bot);
    }

    // Find closest visible enemy
    let bestEnemy = null;
    let bestDist = 72;
    for (const other of alivePlayers) {
      if (other.id === bot.id || other.dropping) continue;
      const d = dist2D(bot.x, bot.z, other.x, other.z);
      if (d < bestDist) {
        const dx = other.x - bot.x;
        const dy = other.y + 1.2 - (bot.y + 1.4);
        const dz = other.z - bot.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const wall = raycastWorld(bot.x, bot.y + 1.4, bot.z, dx / len, dy / len, dz / len, len);
        if (!wall.hit || wall.dist >= len - 0.8) {
          bestDist = d;
          bestEnemy = other;
        }
      }
    }

    // Opportunistic loot grab if bot only has sidearm
    const hasPrimary = Boolean(bot.weapons[1]);
    if (!hasPrimary && !bestEnemy) {
      let nearLoot = null;
      let nd = 28;
      for (const l of this.loot.values()) {
        if (l.kind !== 'weapon') continue;
        const d = dist2D(bot.x, bot.z, l.x, l.z);
        if (d < nd) {
          nd = d;
          nearLoot = l;
        }
      }
      if (nearLoot) {
        ai.goalX = nearLoot.x;
        ai.goalZ = nearLoot.z;
      }
    }

    if (bestEnemy && !mustMoveToZone) {
      ai.targetId = bestEnemy.id;
      const dx = bestEnemy.x - bot.x;
      const dz = bestEnemy.z - bot.z;
      const dy = (bestEnemy.y + 1.15) - (bot.y + 1.48);
      const horiz = Math.hypot(dx, dz) || 1;
      const desiredYaw = Math.atan2(-dx, -dz);
      const diff = normalizeAngle(desiredYaw - bot.yaw);
      inp.yaw = bot.yaw + clamp(diff, -5.2 * dt, 5.2 * dt);
      inp.pitch = clamp(Math.atan2(dy, horiz), -0.45, 0.45);

      // Strafe while shooting
      ai.strafeTimer -= dt;
      if (ai.strafeTimer <= 0) {
        ai.strafeDir = -ai.strafeDir;
        ai.strafeTimer = randRange(0.7, 1.8);
      }
      inp.left = ai.strafeDir < 0;
      inp.right = ai.strafeDir > 0;
      if (bestDist > 26) inp.forward = true;
      else if (bestDist < 9) inp.backward = true;

      // Realistic intermittent bursts
      if (Math.abs(diff) < 0.28 && Math.random() < ai.skill * 0.52) {
        inp.firing = true;
        // Slight bot aim jitter so players can outplay bots fairly
        inp.yaw += randRange(-0.08, 0.08) * (1 - ai.skill * 0.5);
        inp.pitch += randRange(-0.04, 0.04);
      }
    } else {
      ai.targetId = null;
      ai.repathTimer -= dt;
      if (mustMoveToZone || dist2D(bot.x, bot.z, ai.goalX, ai.goalZ) < 5 || ai.repathTimer <= 0) {
        const ang = randRange(0, Math.PI * 2);
        const rad = mustMoveToZone ? randRange(0, Math.max(8, this.zone.radius * 0.5)) : randRange(12, Math.max(20, this.zone.radius * 0.8));
        ai.goalX = clamp(this.zone.targetCx + Math.cos(ang) * rad, -98, 98);
        ai.goalZ = clamp(this.zone.targetCz + Math.sin(ang) * rad, -98, 98);
        ai.repathTimer = randRange(2.2, 5.2);
      }
      const dx = ai.goalX - bot.x;
      const dz = ai.goalZ - bot.z;
      const desiredYaw = Math.atan2(-dx, -dz);
      const diff = normalizeAngle(desiredYaw - bot.yaw);
      inp.yaw = bot.yaw + clamp(diff, -4.0 * dt, 4.0 * dt);
      inp.forward = true;
      inp.sprint = mustMoveToZone;
    }

    // Auto switch to better weapon if picked up
    if (bot.weapons[1] && bot.activeSlot === 0) {
      bot.activeSlot = 1;
    }

    // Auto-pickup nearby loot
    for (const l of this.loot.values()) {
      if (dist2D(bot.x, bot.z, l.x, l.z) < 2.4) {
        this.pickupLoot(bot, l.id);
        break;
      }
    }

    bot.input = inp;
  }

  updatePlayerPhysicsAndActions(p, dt) {
    const inp = p.input || {};
    p.yaw = Number.isFinite(inp.yaw) ? inp.yaw : p.yaw;
    p.pitch = clamp(Number.isFinite(inp.pitch) ? inp.pitch : p.pitch, -1.18, 1.18);
    p.crouching = Boolean(inp.crouch) && !p.dropping;
    p.ads = Boolean(inp.ads) && !p.dropping;

    // Timers
    if (p.fireCooldown > 0) p.fireCooldown -= dt;
    if (p.reloadTimer > 0) {
      p.reloadTimer -= dt;
      if (p.reloadTimer <= 0) this.completeReload(p);
    }
    if (p.healingTimer > 0) {
      p.healingTimer -= dt;
      if (inp.firing) {
        p.healingTimer = 0; // firing cancels heal
      } else if (p.healingTimer <= 0 && p.medkits > 0) {
        p.medkits -= 1;
        p.hp = Math.min(GAME_CONFIG.MAX_HP, p.hp + GAME_CONFIG.HEAL_AMOUNT);
        if (!p.isBot && p.socket) p.socket.emit('sfx', { type: 'heal_done' });
      }
    }

    // Horizontal wish direction based on camera yaw (forward = -sin(yaw), -cos(yaw))
    const fwdX = -Math.sin(p.yaw);
    const fwdZ = -Math.cos(p.yaw);
    const rightX = Math.cos(p.yaw);
    const rightZ = -Math.sin(p.yaw);

    let mx = 0;
    let mz = 0;
    if (inp.forward) { mx += fwdX; mz += fwdZ; }
    if (inp.backward) { mx -= fwdX; mz -= fwdZ; }
    if (inp.right) { mx += rightX; mz += rightZ; }
    if (inp.left) { mx -= rightX; mz -= rightZ; }
    const mLen = Math.hypot(mx, mz);
    if (mLen > 0) {
      mx /= mLen;
      mz /= mLen;
    }

    if (p.dropping) {
      // Steerable parachute glide!
      const glideSpeed = 14.5;
      p.vx = mx * glideSpeed;
      p.vz = mz * glideSpeed;
      p.vy = -9.0;
      p.x = clamp(p.x + p.vx * dt, -140, 140);
      p.z = clamp(p.z + p.vz * dt, -140, 140);
      p.y += p.vy * dt;
      const gy = getGroundHeight(p.x, p.z);
      if (p.y <= gy) {
        p.y = gy;
        p.vy = 0;
        p.dropping = false;
        p.onGround = true;
      }
      return;
    }

    p.sprinting = Boolean(inp.sprint) && mLen > 0 && !p.crouching && !p.ads && p.healingTimer <= 0;
    let speed = GAME_CONFIG.BASE_SPEED;
    if (p.sprinting) speed = GAME_CONFIG.SPRINT_SPEED;
    if (p.crouching) speed = GAME_CONFIG.CROUCH_SPEED;
    if (p.ads || p.healingTimer > 0) speed = GAME_CONFIG.ADS_SPEED;

    p.vx = mx * speed;
    p.vz = mz * speed;

    if (inp.jump && p.onGround) {
      p.vy = GAME_CONFIG.JUMP_VELOCITY;
      p.onGround = false;
    }

    p.vy -= GAME_CONFIG.GRAVITY * dt;

    const nextX = p.x + p.vx * dt;
    const nextZ = p.z + p.vz * dt;
    const resolved = resolvePlayerCollision(nextX, p.y, nextZ);
    p.x = resolved.x;
    p.z = resolved.z;

    p.y += p.vy * dt;
    const groundY = getGroundHeight(p.x, p.z);
    if (p.y <= groundY) {
      p.y = groundY;
      p.vy = 0;
      p.onGround = true;
    } else {
      p.onGround = false;
    }

    // Auto-pickup ammo, armor, medkits when walking right over them
    for (const l of this.loot.values()) {
      if (l.kind === 'weapon') continue;
      if (dist2D(p.x, p.z, l.x, l.z) < 2.15) {
        this.pickupLoot(p, l.id);
      }
    }

    // Firing check
    if (inp.firing && p.fireCooldown <= 0 && p.reloadTimer <= 0) {
      this.handleFire(p);
    }
  }

  handleFire(p) {
    const slot = p.weapons[p.activeSlot];
    if (!slot) return;
    const def = getWeaponById(slot.id);
    if (slot.ammo <= 0) {
      this.startReload(p);
      return;
    }

    slot.ammo -= 1;
    p.fireCooldown = def.fireRate;
    p.shotsFired += 1;
    p.healingTimer = 0;

    const eyeY = p.y + (p.crouching ? 1.05 : 1.48);
    // Muzzle slightly forward from shoulder
    const baseDirX = -Math.sin(p.yaw) * Math.cos(p.pitch);
    const baseDirY = Math.sin(p.pitch);
    const baseDirZ = -Math.cos(p.yaw) * Math.cos(p.pitch);
    const ox = p.x + baseDirX * 0.45;
    const oy = eyeY + baseDirY * 0.45;
    const oz = p.z + baseDirZ * 0.45;

    const spread = p.ads ? def.adsSpread : def.spread;
    const pelletResults = [];

    for (let i = 0; i < def.pellets; i++) {
      let dx = baseDirX + randRange(-spread, spread);
      let dy = baseDirY + randRange(-spread, spread) * 0.7;
      let dz = baseDirZ + randRange(-spread, spread);
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len;
      dy /= len;
      dz /= len;

      const worldHit = raycastWorld(ox, oy, oz, dx, dy, dz, def.range);
      let maxT = worldHit.dist;
      let hitTarget = null;
      let hitHead = false;
      let hitY = oy + dy * maxT;

      for (const other of this.players.values()) {
        if (!other.alive || other.id === p.id || other.dropping) continue;
        const res = rayHitPlayer(ox, oy, oz, dx, dy, dz, other, maxT);
        if (res && res.t < maxT) {
          maxT = res.t;
          hitTarget = other;
          hitHead = res.headshot;
          hitY = res.hitY;
        }
      }

      const ex = ox + dx * maxT;
      const ey = hitY;
      const ez = oz + dz * maxT;
      pelletResults.push({ ex, ey, ez, hitPlayer: Boolean(hitTarget), hitWorld: worldHit.hit && !hitTarget });

      if (hitTarget) {
        p.shotsHit += 1;
        const dmg = def.damage * (hitHead ? def.headshotMult : 1.0);
        this.applyDamage(hitTarget, dmg, p, def.name, hitHead, false);
        this.pendingHits.push({
          attackerId: p.id,
          targetId: hitTarget.id,
          x: ex,
          y: ey,
          z: ez,
          damage: Math.round(dmg),
          headshot: hitHead,
        });
      }
    }

    this.pendingShots.push({
      shooterId: p.id,
      weaponId: def.id,
      ox,
      oy,
      oz,
      rays: pelletResults.slice(0, 7),
    });

    if (slot.ammo === 0 && slot.reserve > 0) {
      this.startReload(p);
    }
  }

  applyDamage(target, amount, attacker, weaponName, headshot = false, isStorm = false) {
    if (!target.alive) return;
    let remaining = amount;

    if (!isStorm && target.shield > 0) {
      const absorb = Math.min(target.shield, remaining * 0.55);
      target.shield = Math.max(0, target.shield - absorb);
      remaining -= absorb;
    }

    target.hp -= remaining;
    if (attacker && attacker.id !== target.id) {
      attacker.damageDealt += amount;
    }

    if (!target.isBot && target.socket && !isStorm && attacker) {
      target.socket.emit('player:damaged', {
        amount: Math.round(amount),
        fromX: attacker.x,
        fromZ: attacker.z,
        headshot,
      });
    }

    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
      const aliveCount = this.getAlivePlayers().length;
      target.placement = aliveCount + 1;

      if (attacker && attacker.id !== target.id) {
        attacker.kills += 1;
      }

      // Drop loot death box!
      const gy = getGroundHeight(target.x, target.z);
      const bestWeapon = target.weapons[1] || target.weapons[2];
      if (bestWeapon) {
        this.addLootItem('weapon', bestWeapon.id, target.x + 0.5, gy, target.z);
      }
      this.addLootItem('medkit', 'medkit', target.x - 0.5, gy, target.z + 0.4);
      this.addLootItem('armor', 'armor', target.x, gy, target.z - 0.5);

      const entry = {
        id: `kf_${Date.now()}_${Math.random()}`,
        killer: attacker ? attacker.name : 'STORM',
        victim: target.name,
        weapon: weaponName,
        headshot,
        time: Date.now(),
      };
      this.killFeed.unshift(entry);
      if (this.killFeed.length > 6) this.killFeed.pop();
      this.io.to(this.code).emit('kill:event', entry);

      if (!target.isBot && target.socket) {
        target.socket.emit('player:eliminated', {
          placement: target.placement,
          totalPlayers: this.players.size,
          kills: target.kills,
          damageDealt: Math.round(target.damageDealt),
          killerName: entry.killer,
          weapon: weaponName,
        });
      }
    }
  }

  startReload(p) {
    const slot = p.weapons[p.activeSlot];
    if (!slot) return;
    const def = getWeaponById(slot.id);
    if (p.reloadTimer > 0 || slot.ammo >= def.magSize || slot.reserve <= 0) return;
    p.reloadTimer = def.reloadTime;
    if (!p.isBot && p.socket) p.socket.emit('sfx', { type: 'reload' });
  }

  completeReload(p) {
    const slot = p.weapons[p.activeSlot];
    if (!slot) return;
    const def = getWeaponById(slot.id);
    const needed = def.magSize - slot.ammo;
    const taken = Math.min(needed, slot.reserve);
    slot.ammo += taken;
    slot.reserve -= taken;
  }

  startHeal(p) {
    if (p.medkits <= 0 || p.hp >= GAME_CONFIG.MAX_HP || p.healingTimer > 0) return;
    p.healingTimer = GAME_CONFIG.HEAL_DURATION_SEC;
    if (!p.isBot && p.socket) p.socket.emit('sfx', { type: 'heal_start' });
  }

  switchSlot(p, slotIdx) {
    if (slotIdx < 0 || slotIdx > 2) return;
    if (!p.weapons[slotIdx]) return;
    p.activeSlot = slotIdx;
    p.reloadTimer = 0;
    if (!p.isBot && p.socket) p.socket.emit('sfx', { type: 'switch' });
  }

  pickupLoot(p, lootId) {
    const item = this.loot.get(lootId);
    if (!item || dist2D(p.x, p.z, item.x, item.z) > GAME_CONFIG.INTERACT_RANGE + 1.0) return false;

    if (item.kind === 'medkit') {
      p.medkits = Math.min(6, p.medkits + 1);
    } else if (item.kind === 'armor') {
      if (p.shield >= GAME_CONFIG.MAX_SHIELD) return false;
      p.shield = Math.min(GAME_CONFIG.MAX_SHIELD, p.shield + 50);
    } else if (item.kind === 'ammo') {
      for (const s of p.weapons) {
        if (!s) continue;
        const d = getWeaponById(s.id);
        s.reserve = Math.min(240, s.reserve + Math.round(d.magSize * 1.5));
      }
    } else if (item.kind === 'weapon') {
      const def = getWeaponById(item.itemId);
      const newWeapon = { id: def.id, ammo: def.magSize, reserve: def.defaultAmmo };
      // Check empty slot first
      const emptyIdx = p.weapons.findIndex((w, i) => i > 0 && w === null);
      if (emptyIdx !== -1) {
        p.weapons[emptyIdx] = newWeapon;
        p.activeSlot = emptyIdx;
      } else {
        // Swap current primary or slot 1
        const swapIdx = p.activeSlot === 0 ? 1 : p.activeSlot;
        const prev = p.weapons[swapIdx];
        p.weapons[swapIdx] = newWeapon;
        p.activeSlot = swapIdx;
        if (prev) {
          this.addLootItem('weapon', prev.id, p.x, getGroundHeight(p.x, p.z), p.z);
        }
      }
      p.reloadTimer = 0;
    }

    this.loot.delete(lootId);
    if (!p.isBot && p.socket) {
      p.socket.emit('sfx', { type: 'pickup', kind: item.kind });
    }
    return true;
  }

  lootNearest(p) {
    // Check airdrop first!
    if (this.airdrop && this.airdrop.landed && !this.airdrop.looted) {
      if (dist2D(p.x, p.z, this.airdrop.x, this.airdrop.z) < 4.2) {
        this.airdrop.looted = true;
        const def = WEAPONS.scarx;
        const targetSlot = p.weapons[1] === null ? 1 : (p.weapons[2] === null ? 2 : 1);
        p.weapons[targetSlot] = { id: def.id, ammo: def.magSize, reserve: def.defaultAmmo };
        p.activeSlot = targetSlot;
        p.shield = GAME_CONFIG.MAX_SHIELD;
        p.medkits = Math.min(6, p.medkits + 2);
        this.io.to(this.code).emit('airdrop:looted', { by: p.name });
        if (!p.isBot && p.socket) p.socket.emit('sfx', { type: 'pickup', kind: 'legendary' });
        return;
      }
    }

    let best = null;
    let bestD = GAME_CONFIG.INTERACT_RANGE + 0.8;
    for (const l of this.loot.values()) {
      const d = dist2D(p.x, p.z, l.x, l.z);
      if (d < bestD) {
        bestD = d;
        best = l;
      }
    }
    if (best) this.pickupLoot(p, best.id);
  }

  finishMatch(winner) {
    if (this.state === 'finished') return;
    this.state = 'finished';
    this.endedAt = Date.now();
    this.winnerId = winner ? winner.id : null;

    if (winner) {
      winner.placement = 1;
    }

    const summaryPlayers = Array.from(this.players.values())
      .map((p) => ({
        id: p.id,
        userId: p.userId,
        name: p.name,
        skinId: p.skinId,
        isBot: p.isBot,
        placement: p.placement,
        kills: p.kills,
        damageDealt: Math.round(p.damageDealt),
        shotsFired: p.shotsFired,
        shotsHit: p.shotsHit,
        survivalSec: Math.round(p.survivalSec),
        coinsEarned: 0,
        xpEarned: 0,
      }))
      .sort((a, b) => a.placement - b.placement);

    // Persist complete match + player rewards to SQLite
    recordMatchResult({
      roomCode: this.code,
      startedAt: this.startedAt || this.endedAt - 1000,
      endedAt: this.endedAt,
      winnerUserId: winner && !winner.isBot ? winner.userId : null,
      winnerName: winner ? winner.name : 'SOLARIS STORM',
      players: summaryPlayers,
    });

    this.io.to(this.code).emit('match:finished', {
      roomCode: this.code,
      winnerId: this.winnerId,
      winnerName: winner ? winner.name : 'STORM',
      durationSec: Math.max(1, Math.round((this.endedAt - this.startedAt) / 1000)),
      scoreboard: summaryPlayers.slice(0, 12),
    });

    this.stopLoop();
  }

  broadcastLobbyState() {
    const members = Array.from(this.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      skinId: p.skinId,
      isBot: p.isBot,
    }));
    this.io.to(this.code).emit('lobby:update', {
      roomCode: this.code,
      isPrivate: this.isPrivate,
      countdown: Math.max(0, Math.ceil(this.lobbyTimer)),
      players: members,
      maxPlayers: GAME_CONFIG.MAX_PLAYERS_PER_ROOM,
    });
  }

  broadcastSnapshot() {
    const alivePlayers = [];
    for (const p of this.players.values()) {
      alivePlayers.push({
        id: p.id,
        n: p.name,
        sk: p.skinId,
        cm: p.camoId,
        b: p.isBot ? 1 : 0,
        al: p.alive ? 1 : 0,
        x: Number(p.x.toFixed(2)),
        y: Number(p.y.toFixed(2)),
        z: Number(p.z.toFixed(2)),
        vx: Number(p.vx.toFixed(2)),
        vz: Number(p.vz.toFixed(2)),
        yw: Number(p.yaw.toFixed(3)),
        pt: Number(p.pitch.toFixed(3)),
        cr: p.crouching ? 1 : 0,
        sp: p.sprinting ? 1 : 0,
        ad: p.ads ? 1 : 0,
        dr: p.dropping ? 1 : 0,
        hp: Math.round(p.hp),
        sh: Math.round(p.shield),
        mk: p.medkits,
        hl: p.healingTimer > 0 ? Number(p.healingTimer.toFixed(2)) : 0,
        rl: p.reloadTimer > 0 ? Number(p.reloadTimer.toFixed(2)) : 0,
        sl: p.activeSlot,
        k: p.kills,
        dm: Math.round(p.damageDealt),
        wp: p.weapons[p.activeSlot]?.id || 'm9',
        ws: p.weapons,
      });
    }

    const lootArr = [];
    for (const l of this.loot.values()) {
      lootArr.push({
        id: l.id,
        k: l.kind,
        i: l.itemId,
        x: Number(l.x.toFixed(1)),
        y: Number(l.y.toFixed(1)),
        z: Number(l.z.toFixed(1)),
      });
    }

    this.io.to(this.code).emit('state', {
      st: this.state,
      t: Number(this.matchTime.toFixed(2)),
      dt: Number(Math.max(0, this.dropTimer).toFixed(1)),
      zn: {
        ph: this.zone.phase,
        s: this.zone.status,
        tm: Number(Math.max(0, this.zone.timer).toFixed(1)),
        cx: Number(this.zone.cx.toFixed(1)),
        cz: Number(this.zone.cz.toFixed(1)),
        r: Number(this.zone.radius.toFixed(1)),
        tcx: Number(this.zone.targetCx.toFixed(1)),
        tcz: Number(this.zone.targetCz.toFixed(1)),
        tr: Number(this.zone.targetRadius.toFixed(1)),
      },
      ad: this.airdrop
        ? {
            id: this.airdrop.id,
            x: Number(this.airdrop.x.toFixed(1)),
            y: Number(this.airdrop.y.toFixed(1)),
            z: Number(this.airdrop.z.toFixed(1)),
            l: this.airdrop.landed ? 1 : 0,
            lo: this.airdrop.looted ? 1 : 0,
            px: Number(this.airdrop.planeX.toFixed(1)),
            pz: Number(this.airdrop.planeZ.toFixed(1)),
          }
        : null,
      pl: alivePlayers,
      lt: lootArr,
      sh: this.pendingShots,
      ht: this.pendingHits,
    });
  }
}
