import { io } from 'socket.io-client';
import { SKINS, CAMOS, WEAPONS } from '@shared/constants.js';
import { GameEngine } from './engine.js';
import { gameAudio } from './audio.js';

const TOKEN_KEY = 'solaris_auth_token';

const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  user: null,
  socket: null,
  roomCode: null,
  inMatch: false,
  historyScope: 'mine',
  spreadPx: 0,
};

const $ = (id) => document.getElementById(id);

function showToast(msg, ms = 2800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Initialize 3D Engine immediately so the live coastal city renders behind the menu!
const engine = new GameEngine($('game-canvas'), {
  onSendInput: (inp) => {
    if (state.inMatch && state.socket?.connected) {
      state.socket.emit('input', inp);
    }
  },
  onReload: () => state.socket?.emit('action:reload'),
  onHeal: () => state.socket?.emit('action:heal'),
  onLoot: () => state.socket?.emit('action:loot'),
  onSlot: (idx) => state.socket?.emit('action:slot', idx),
  onToggleMap: (open) => {
    $('fullmap-overlay').classList.toggle('hidden', !open);
  },
  onToggleMute: () => toggleMute(),
  onPointerLockChange: (locked) => {
    if (state.inMatch) {
      $('click-to-aim').classList.toggle('hidden', locked || !$('match-result-modal').classList.contains('hidden'));
    }
  },
  onFireSpread: (amt) => {
    state.spreadPx = Math.min(18, state.spreadPx + amt * 180);
    $('crosshair').style.setProperty('--spread', `${state.spreadPx.toFixed(1)}px`);
  },
  onHitmarker: (dmg, hs) => {
    const hm = $('hitmarker');
    hm.classList.remove('hidden');
    hm.classList.toggle('hs', Boolean(hs));
    clearTimeout(hm._t);
    hm._t = setTimeout(() => hm.classList.add('hidden'), 140);

    const fd = $('floating-dmg');
    fd.textContent = hs ? `-${dmg} ★` : `-${dmg}`;
    fd.style.color = hs ? '#f87171' : '#fde68a';
    clearTimeout(fd._t);
    fd._t = setTimeout(() => (fd.textContent = ''), 420);
  },
  onState: (srvState, local, prompt) => updateHud(srvState, local, prompt),
});

engine.setMinimapCanvases($('minimap-canvas'), $('fullmap-canvas'));

// Smoothly recover crosshair bloom
setInterval(() => {
  if (state.spreadPx > 0.2) {
    state.spreadPx = Math.max(0, state.spreadPx - 1.2);
    $('crosshair').style.setProperty('--spread', `${state.spreadPx.toFixed(1)}px`);
  }
}, 40);

function toggleMute() {
  gameAudio.unlock();
  const next = !gameAudio.muted;
  gameAudio.setMuted(next);
  $('btn-mute').textContent = next ? 'MUTE' : 'SFX';
}

// ---------- AUTH & PROFILE ----------
async function bootstrapAuth() {
  if (state.token) {
    try {
      const { user } = await api('/api/auth/me');
      setUser(user, state.token);
      return;
    } catch {
      state.token = '';
      localStorage.removeItem(TOKEN_KEY);
    }
  }
  try {
    const { token, user } = await api('/api/auth/guest', { method: 'POST', body: JSON.stringify({}) });
    setUser(user, token);
  } catch (err) {
    showToast(`Auth init warning: ${err.message}`);
  }
}

function setUser(user, token) {
  state.user = user;
  if (token) {
    state.token = token;
    localStorage.setItem(TOKEN_KEY, token);
  }
  $('hud-coins').textContent = user.coins;
  $('meta-user-badge').textContent = `${user.callsign} · Lvl ${user.level}`;
  $('input-callsign').value = user.callsign;
  $('prof-callsign').textContent = user.callsign;
  $('prof-sub').textContent = `Level ${user.level} · ${user.isGuest ? 'Guest Operator (Register to keep forever)' : `@${user.username}`}`;
  $('st-wins').textContent = user.stats.wins;
  $('st-kills').textContent = user.stats.kills;
  $('st-kd').textContent = user.stats.kd;
  $('st-matches').textContent = user.stats.matches;

  renderLoadoutGrids();
  if (state.socket?.connected) {
    state.socket.emit('auth:refresh', { token: state.token });
  }
  if (engine.mode === 'loadout') {
    engine.updatePreviewCharacter(user.skinId, user.camoId, 'sol47');
  }
}

async function refreshUserProfile() {
  if (!state.token) return;
  try {
    const { user } = await api('/api/auth/me');
    setUser(user);
  } catch { /* ignore */ }
}

// ---------- SOCKET.IO ----------
function connectSocket() {
  const socket = io({ auth: { token: state.token } });
  state.socket = socket;

  socket.on('room:joined', ({ roomCode, playerId }) => {
    state.roomCode = roomCode;
    engine.setLocalPlayerId(playerId);
    $('lobby-code').textContent = roomCode;
    $('waiting-room-card').classList.remove('hidden');
  });

  socket.on('room:error', ({ error }) => showToast(error));

  socket.on('lobby:update', ({ roomCode, countdown, players }) => {
    $('lobby-code').textContent = roomCode;
    $('lobby-countdown').textContent = countdown;
    const list = $('lobby-players');
    list.innerHTML = '';
    for (const p of players) {
      const row = document.createElement('div');
      row.className = 'lobby-player-row';
      row.innerHTML = `<span>${p.name}</span><small style="color:var(--amber-hot)">READY</small>`;
      list.appendChild(row);
    }
  });

  socket.on('match:started', () => {
    enterMatchMode();
  });

  socket.on('state', (srvState) => {
    engine.applyServerState(srvState);
  });

  socket.on('kill:event', (entry) => {
    const feed = $('kill-feed');
    const row = document.createElement('div');
    row.className = 'kill-row';
    row.innerHTML = `<span class="killer">${entry.killer}</span><span class="weapon">[${entry.weapon}${entry.headshot ? ' ★' : ''}]</span><span>${entry.victim}</span>`;
    feed.prepend(row);
    while (feed.children.length > 4) feed.lastChild.remove();
    setTimeout(() => row.remove(), 5000);
  });

  socket.on('zone:alert', ({ phase, dps }) => {
    const b = $('zone-banner');
    b.textContent = `ZONE ${phase} SHRINKING · ${dps} DMG/S OUTSIDE`;
    b.classList.remove('hidden');
    gameAudio.playZoneAlert();
    clearTimeout(b._t);
    b._t = setTimeout(() => b.classList.add('hidden'), 4200);
  });

  socket.on('airdrop:incoming', () => {
    const b = $('zone-banner');
    b.textContent = 'SUPPLY DROP INCOMING · CHECK RADAR FOR GOLD SCAR-X';
    b.classList.remove('hidden');
    clearTimeout(b._t);
    b._t = setTimeout(() => b.classList.add('hidden'), 4800);
  });

  socket.on('airdrop:looted', ({ by }) => {
    showToast(`${by} secured the Supply Drop!`);
  });

  socket.on('player:damaged', () => {
    const v = $('damage-vignette');
    v.classList.add('hurt');
    clearTimeout(v._t);
    v._t = setTimeout(() => v.classList.remove('hurt'), 220);
  });

  socket.on('sfx', ({ type, kind }) => {
    if (type === 'reload') gameAudio.playReload();
    if (type === 'pickup') gameAudio.playPickup(kind);
    if (type === 'heal_done') gameAudio.playPickup('common');
  });

  socket.on('player:eliminated', (info) => {
    engine.unlockPointer();
    $('click-to-aim').classList.add('hidden');
    $('res-kicker').textContent = `ELIMINATED BY ${info.killerName}`;
    $('res-title').textContent = `#${info.placement}`;
    $('res-title').classList.add('lost');
    $('res-subtitle').textContent = `Defeated with ${info.weapon}. Your stats & credits are saved.`;
    $('res-rank').textContent = `#${info.placement}`;
    $('res-kills').textContent = info.kills;
    $('res-dmg').textContent = info.damageDealt;
    $('res-coins').textContent = `+${Math.max(25, Math.max(10, (13 - info.placement) * 14) + info.kills * 45)}`;
    $('btn-spectate').classList.remove('hidden');
    $('match-result-modal').classList.remove('hidden');
  });

  socket.on('match:finished', async (summary) => {
    engine.unlockPointer();
    $('click-to-aim').classList.add('hidden');
    const me = summary.scoreboard.find((p) => p.id === engine.localPlayerId);
    const won = me && me.placement === 1;
    if (won) gameAudio.playVictory();
    $('res-kicker').textContent = won ? 'VICTORY ROYALE' : 'MATCH COMPLETE';
    $('res-title').textContent = won ? 'BOOYAH!' : `#${me?.placement || '?'}`;
    $('res-title').classList.toggle('lost', !won);
    $('res-subtitle').textContent = won
      ? 'You conquered Solaris Bay. Rewards deposited to your SQLite account.'
      : `Winner: ${summary.winnerName}`;
    $('res-rank').textContent = `#${me?.placement || '-'}`;
    $('res-kills').textContent = me?.kills ?? 0;
    $('res-dmg').textContent = me?.damageDealt ?? 0;
    $('res-coins').textContent = `+${me?.coinsEarned ?? 0}`;
    $('btn-spectate').classList.add('hidden');
    $('match-result-modal').classList.remove('hidden');
    await refreshUserProfile();
  });
}

function enterMatchMode() {
  state.inMatch = true;
  $('menu-shell').classList.add('hidden');
  $('waiting-room-card').classList.add('hidden');
  $('match-result-modal').classList.add('hidden');
  $('game-hud').classList.remove('hidden');
  $('kill-feed').innerHTML = '';
  engine.clearMatchEntities();
  engine.setMode('match');
  $('click-to-aim').classList.remove('hidden');
  gameAudio.unlock();
}

function exitToLobby() {
  state.inMatch = false;
  state.socket?.emit('room:leave');
  engine.clearMatchEntities();
  engine.setMode('lobby');
  $('game-hud').classList.add('hidden');
  $('match-result-modal').classList.add('hidden');
  $('waiting-room-card').classList.add('hidden');
  $('menu-shell').classList.remove('hidden');
  switchTab('play');
  refreshUserProfile();
  refreshRoomMeta();
}

// ---------- HUD UPDATER ----------
function updateHud(srvState, local, prompt) {
  const aliveCount = srvState.pl.filter((p) => p.al).length;
  $('hud-alive').textContent = aliveCount;

  // Zone timer
  if (srvState.zn) {
    $('hud-zone-phase').textContent = srvState.zn.s === 'shrinking'
      ? `SHRINK ${srvState.zn.ph + 1}`
      : `ZONE ${srvState.zn.ph + 1}`;
    const sec = Math.ceil(srvState.zn.tm);
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    $('hud-zone-timer').textContent = `${m}:${s}`;
  }

  // Drop banner
  const dropping = srvState.st === 'dropping';
  $('drop-banner').classList.toggle('hidden', !dropping);
  if (dropping) $('drop-seconds').textContent = Math.ceil(srvState.dt);

  if (!local) return;
  $('hud-kills').textContent = local.k;
  $('hud-hp-fill').style.width = `${Math.max(0, local.hp)}%`;
  $('hud-hp-val').textContent = local.hp;
  $('hud-shield-fill').style.width = `${Math.max(0, local.sh)}%`;
  $('hud-shield-val').textContent = local.sh;
  $('hud-medkits').textContent = local.mk;
  $('hud-reload-pill').classList.toggle('hidden', !(local.rl > 0));
  $('hud-healing-pill').classList.toggle('hidden', !(local.hl > 0));

  const lp = $('loot-prompt');
  if (prompt) {
    lp.textContent = prompt;
    lp.classList.remove('hidden');
  } else {
    lp.classList.add('hidden');
  }

  // Weapon slots
  for (let i = 0; i < 3; i++) {
    const btn = $(`slot-${i}`);
    const w = local.ws?.[i];
    btn.classList.toggle('active', local.sl === i);
    btn.classList.toggle('empty', !w);
    if (w) {
      const def = WEAPONS[w.id];
      btn.querySelector('.slot-name').textContent = def?.name || w.id;
      btn.querySelector('.slot-ammo').textContent = `${w.ammo} / ${w.reserve}`;
    } else {
      btn.querySelector('.slot-name').textContent = 'EMPTY';
      btn.querySelector('.slot-ammo').textContent = '—';
    }
  }
}

// ---------- UI TABS & DATA ----------
function switchTab(tab) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));

  if (tab === 'loadout' && state.user) {
    engine.setMode('loadout', { skinId: state.user.skinId, camoId: state.user.camoId, weaponId: 'sol47' });
    renderLoadoutGrids();
  } else if (!state.inMatch) {
    engine.setMode('lobby');
  }
  if (tab === 'ranks') loadLeaderboard();
  if (tab === 'matches') loadMatchHistory();
}

function renderLoadoutGrids() {
  if (!state.user) return;
  const skinGrid = $('skin-grid');
  skinGrid.innerHTML = '';
  for (const s of SKINS) {
    const owned = state.user.unlocks.skins.includes(s.id);
    const equipped = state.user.skinId === s.id;
    const btn = document.createElement('button');
    btn.className = `item-card ${equipped ? 'equipped' : ''}`;
    btn.innerHTML = `
      <div class="item-swatch" style="background:linear-gradient(90deg,${s.torso},${s.accent})"></div>
      <strong>${s.name}</strong>
      <small>${equipped ? 'EQUIPPED' : owned ? 'OWNED · EQUIP' : `${s.cost} CREDITS`}</small>
    `;
    btn.onclick = async () => {
      engine.updatePreviewCharacter(s.id, state.user.camoId, 'sol47');
      try {
        const res = owned
          ? await api('/api/loadout', { method: 'PUT', body: JSON.stringify({ skinId: s.id }) })
          : await api('/api/shop/unlock', { method: 'POST', body: JSON.stringify({ itemType: 'skin', itemId: s.id }) });
        setUser(res.user);
        showToast(owned ? `Equipped ${s.name}` : `Unlocked & equipped ${s.name}!`);
      } catch (err) {
        showToast(err.message);
      }
    };
    skinGrid.appendChild(btn);
  }

  const camoGrid = $('camo-grid');
  camoGrid.innerHTML = '';
  for (const c of CAMOS) {
    const owned = state.user.unlocks.camos.includes(c.id);
    const equipped = state.user.camoId === c.id;
    const btn = document.createElement('button');
    btn.className = `item-card ${equipped ? 'equipped' : ''}`;
    btn.innerHTML = `
      <div class="item-swatch" style="background:linear-gradient(90deg,${c.body},${c.trim})"></div>
      <strong>${c.name}</strong>
      <small>${equipped ? 'EQUIPPED' : owned ? 'OWNED · EQUIP' : `${c.cost} CREDITS`}</small>
    `;
    btn.onclick = async () => {
      engine.updatePreviewCharacter(state.user.skinId, c.id, 'sol47');
      try {
        const res = owned
          ? await api('/api/loadout', { method: 'PUT', body: JSON.stringify({ camoId: c.id }) })
          : await api('/api/shop/unlock', { method: 'POST', body: JSON.stringify({ itemType: 'camo', itemId: c.id }) });
        setUser(res.user);
        showToast(owned ? `Equipped ${c.name}` : `Unlocked & equipped ${c.name}!`);
      } catch (err) {
        showToast(err.message);
      }
    };
    camoGrid.appendChild(btn);
  }
}

async function loadLeaderboard() {
  const tb = $('leaderboard-body');
  try {
    const { leaderboard } = await api('/api/leaderboard');
    tb.innerHTML = leaderboard?.length
      ? leaderboard.map((r) => `
          <tr>
            <td style="color:var(--amber-hot);font-weight:700">#${r.rank}</td>
            <td><strong>${r.callsign}</strong></td>
            <td>${r.level}</td>
            <td>${r.wins}</td>
            <td>${r.kills}</td>
            <td>${r.kd}</td>
            <td>${r.bestKills}</td>
            <td>${r.damage.toLocaleString()}</td>
          </tr>
        `).join('')
      : `<tr><td colspan="8" style="color:var(--text-muted);text-align:center;padding:24px">No ranked matches recorded yet.</td></tr>`;
  } catch (err) {
    tb.innerHTML = `<tr><td colspan="8" style="color:#fca5a5;text-align:center;padding:24px">Could not load leaderboard: ${err.message}</td></tr>`;
    showToast(err.message);
  }
}

async function loadMatchHistory() {
  try {
    const { matches } = await api(`/api/matches/recent?scope=${state.historyScope}`);
    const th = $('history-head');
    const tb = $('history-body');
    if (state.historyScope === 'mine') {
      th.innerHTML = `<tr><th>ROOM</th><th>RANK</th><th>KILLS</th><th>DAMAGE</th><th>DURATION</th><th>REWARDS</th></tr>`;
      tb.innerHTML = matches.length
        ? matches.map((m) => `
            <tr>
              <td>${m.room_code}</td>
              <td style="color:${m.placement === 1 ? 'var(--amber-hot)' : 'inherit'};font-weight:700">#${m.placement}</td>
              <td>${m.kills}</td>
              <td>${m.damage_dealt}</td>
              <td>${m.duration_sec}s</td>
              <td>+${m.coins_earned} cr · +${m.xp_earned} xp</td>
            </tr>
          `).join('')
        : `<tr><td colspan="6" style="color:var(--text-muted);text-align:center;padding:24px">No matches played yet. Hit DEPLOY NOW to drop into Solaris Bay!</td></tr>`;
    } else {
      th.innerHTML = `<tr><th>ROOM</th><th>WINNER</th><th>PLAYERS</th><th>DURATION</th></tr>`;
      tb.innerHTML = matches.length
        ? matches.map((m) => `
            <tr>
              <td>${m.room_code}</td>
              <td style="color:var(--amber-hot);font-weight:700">${m.winner_name}</td>
              <td>${m.total_players} (${m.human_players} human)</td>
              <td>${m.duration_sec}s</td>
            </tr>
          `).join('')
        : `<tr><td colspan="4" style="color:var(--text-muted);text-align:center;padding:24px">No matches recorded yet.</td></tr>`;
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshRoomMeta() {
  try {
    const { rooms, onlinePlayers } = await api('/api/rooms');
    $('meta-online').textContent = `${onlinePlayers} online`;
    $('meta-rooms').textContent = `${rooms.length} active ${rooms.length === 1 ? 'lobby' : 'lobbies'}`;
  } catch { /* ignore */ }
}

// ---------- WIRE EVENTS ----------
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('btn-mute').onclick = toggleMute;

$('btn-instant-deploy').onclick = () => {
  gameAudio.unlock();
  state.socket?.emit('room:quick_join', {
    token: state.token,
    instantStart: true,
    loadout: { callsign: state.user?.callsign, skinId: state.user?.skinId, camoId: state.user?.camoId },
  });
};

$('btn-create-room').onclick = () => {
  gameAudio.unlock();
  state.socket?.emit('room:create', {
    token: state.token,
    isPrivate: true,
    loadout: { callsign: state.user?.callsign, skinId: state.user?.skinId, camoId: state.user?.camoId },
  });
};

$('btn-join-code').onclick = () => {
  const code = $('input-room-code').value.trim().toUpperCase();
  if (code.length < 4) return showToast('Enter a valid 5-character room code.');
  state.socket?.emit('room:join', {
    code,
    token: state.token,
    loadout: { callsign: state.user?.callsign, skinId: state.user?.skinId, camoId: state.user?.camoId },
  });
};

$('btn-start-match').onclick = () => state.socket?.emit('room:start_now');
$('btn-leave-room').onclick = () => {
  state.socket?.emit('room:leave');
  $('waiting-room-card').classList.add('hidden');
};
$('btn-exit-match').onclick = exitToLobby;
$('btn-back-lobby').onclick = exitToLobby;
$('btn-play-again').onclick = () => {
  $('match-result-modal').classList.add('hidden');
  state.socket?.emit('room:quick_join', {
    token: state.token,
    instantStart: true,
    loadout: { callsign: state.user?.callsign, skinId: state.user?.skinId, camoId: state.user?.camoId },
  });
};
$('btn-spectate').onclick = () => {
  $('match-result-modal').classList.add('hidden');
  showToast('Spectating surviving combatants…');
};

// Weapon slot clicks
for (let i = 0; i < 3; i++) {
  $(`slot-${i}`).onclick = () => state.socket?.emit('action:slot', i);
}

$('btn-save-callsign').onclick = async () => {
  try {
    const { user } = await api('/api/loadout', {
      method: 'PUT',
      body: JSON.stringify({ callsign: $('input-callsign').value }),
    });
    setUser(user);
    showToast('Callsign updated!');
  } catch (err) {
    showToast(err.message);
  }
};

$('btn-refresh-ranks').onclick = loadLeaderboard;
$('btn-history-mine').onclick = () => {
  state.historyScope = 'mine';
  $('btn-history-mine').classList.add('active');
  $('btn-history-all').classList.remove('active');
  loadMatchHistory();
};
$('btn-history-all').onclick = () => {
  state.historyScope = 'all';
  $('btn-history-all').classList.add('active');
  $('btn-history-mine').classList.remove('active');
  loadMatchHistory();
};

$('btn-login').onclick = async () => {
  $('auth-error').textContent = '';
  try {
    const { token, user } = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: $('auth-user').value, password: $('auth-pass').value }),
    });
    setUser(user, token);
    showToast(`Welcome back, ${user.callsign}!`);
  } catch (err) {
    $('auth-error').textContent = err.message;
  }
};

$('btn-register').onclick = async () => {
  $('auth-error').textContent = '';
  try {
    const { token, user } = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: $('auth-user').value,
        password: $('auth-pass').value,
        callsign: $('auth-user').value,
      }),
    });
    setUser(user, token);
    showToast(`Account created! +650 starter credits.`);
  } catch (err) {
    $('auth-error').textContent = err.message;
  }
};

$('btn-logout').onclick = async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  state.token = '';
  localStorage.removeItem(TOKEN_KEY);
  await bootstrapAuth();
  showToast('Switched to a fresh operator session.');
};

// Boot!
(async () => {
  await bootstrapAuth();
  connectSocket();
  refreshRoomMeta();
  setInterval(refreshRoomMeta, 8000);
})();
