import * as THREE from 'three';
import { getWeaponById, WEAPONS } from '@shared/constants.js';
import { MAP_DATA, raycastWorld, getSurfaceType } from '@shared/mapData.js';
import { buildWorld } from './worldBuilder.js';
import { createCharacterRig, buildWeaponMesh } from './character.js';
import { renderMinimap } from './minimap.js';
import { gameAudio } from './audio.js';

export class GameEngine {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.cb = callbacks;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.2, 720);

    this.world = buildWorld(this.scene);

    this.mode = 'lobby'; // lobby | loadout | match
    this.localPlayerId = null;
    this.spectateId = null;
    this.latestState = null;

    // Entity caches
    this.playerRigs = new Map(); // id -> { rig, data, skinId, camoId, lastX, lastZ }
    this.lootMeshes = new Map(); // id -> THREE.Group
    this.tracers = [];
    this.particles = [];
    this.recentShots = [];

    // Loadout preview turntable with studio lighting
    this.previewGroup = new THREE.Group();
    this.previewGroup.position.set(0, 120, 0);
    this.previewGroup.visible = false;
    this.previewRig = null;
    this.previewKey = '';
    const stageDisc = new THREE.Mesh(
      new THREE.CylinderGeometry(1.55, 1.72, 0.14, 40),
      new THREE.MeshStandardMaterial({ color: '#242b38', roughness: 0.38, metalness: 0.55 })
    );
    stageDisc.position.y = -0.07;
    const stageRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.56, 0.026, 8, 56),
      new THREE.MeshBasicMaterial({ color: '#f59e0b' })
    );
    stageRing.rotation.x = Math.PI / 2;
    this.previewGroup.add(stageDisc, stageRing);
    this.scene.add(this.previewGroup);

    // Fixed short-range studio lights illuminating only the loadout stage
    const studioKey = new THREE.PointLight('#fff3de', 22, 14, 1.5);
    studioKey.position.set(1.4, 122.6, 3.4);
    const studioRim = new THREE.PointLight('#60a5fa', 12, 12, 1.5);
    studioRim.position.set(-2.4, 122.1, -2.0);
    const studioFill = new THREE.PointLight('#fde68a', 8, 10, 1.5);
    studioFill.position.set(-1.8, 121.2, 2.8);
    this.scene.add(studioKey, studioRim, studioFill);

    // Camera & Input state
    this.yaw = 0;
    this.pitch = -0.06;
    this.recoilPitch = 0;
    this.camPos = new THREE.Vector3(0, 28, 86);
    this.camLook = new THREE.Vector3(0, 6, 0);
    this.pointerLocked = false;
    this.dragging = false;
    this.fullMapOpen = false;
    this.stepAccum = 0;
    this.sensitivity = 0.0024;
    this.input = {
      f: false, b: false, l: false, r: false, sp: false, cr: false, j: false, ad: false, fr: false,
    };

    // Callbacks / DOM canvases for minimap
    this.minimapCanvas = null;
    this.fullMapCanvas = null;

    this.bindEvents();
    this.clock = new THREE.Clock();
    this.running = true;
    this.inputSendTimer = 0;
    this.animate();
  }

  setMode(mode, previewConfig = null) {
    this.mode = mode;
    if (mode === 'loadout' && previewConfig) {
      this.previewGroup.rotation.y = Math.PI - 0.32;
      this.updatePreviewCharacter(previewConfig.skinId, previewConfig.camoId, previewConfig.weaponId || 'sol47');
    }
    this.previewGroup.visible = mode === 'loadout';
    if (mode !== 'match') {
      this.unlockPointer();
      this.input.fr = false;
      this.input.ad = false;
    }
  }

  updatePreviewCharacter(skinId, camoId, weaponId = 'sol47') {
    const key = `${skinId}_${camoId}_${weaponId}`;
    if (key === this.previewKey && this.previewRig) return;
    this.previewKey = key;
    if (this.previewRig) this.previewGroup.remove(this.previewRig.root);
    this.previewRig = createCharacterRig({ skinId, camoId, showLabel: false });
    this.previewRig.setWeapon(weaponId, camoId);
    this.previewGroup.add(this.previewRig.root);
  }

  setLocalPlayerId(id) {
    this.localPlayerId = id;
    this.spectateId = null;
  }

  setMinimapCanvases(mini, full) {
    this.minimapCanvas = mini;
    this.fullMapCanvas = full;
  }

  toggleFullMap(open) {
    this.fullMapOpen = open;
  }

  lockPointer() {
    if (this.mode !== 'match') return;
    gameAudio.unlock();
    if (this.canvas.requestPointerLock) {
      try { this.canvas.requestPointerLock(); } catch { /* ignore */ }
    }
  }

  unlockPointer() {
    if (document.pointerLockElement && document.exitPointerLock) {
      try { document.exitPointerLock(); } catch { /* ignore */ }
    }
  }

  clearMatchEntities() {
    for (const entry of this.playerRigs.values()) {
      this.scene.remove(entry.rig.root);
    }
    this.playerRigs.clear();
    for (const m of this.lootMeshes.values()) {
      this.scene.remove(m);
    }
    this.lootMeshes.clear();
    for (const t of this.tracers) this.scene.remove(t.mesh);
    this.tracers.length = 0;
    for (const p of this.particles) this.scene.remove(p.mesh);
    this.particles.length = 0;
    this.latestState = null;
    this.recentShots.length = 0;
  }

  bindEvents() {
    this._onResize = () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', this._onResize);

    this._onLockChange = () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      this.cb.onPointerLockChange?.(this.pointerLocked);
    };
    document.addEventListener('pointerlockchange', this._onLockChange);

    this._onMouseMove = (e) => {
      if (this.mode !== 'match') return;
      if (!this.pointerLocked && !this.dragging) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * this.sensitivity, -1.1, 1.05);
    };
    window.addEventListener('mousemove', this._onMouseMove);

    this._onMouseDown = (e) => {
      if (this.mode !== 'match') return;
      if (e.target !== this.canvas) return;
      gameAudio.unlock();
      if (!this.pointerLocked) {
        this.lockPointer();
        this.dragging = true;
      }
      if (e.button === 0) this.input.fr = true;
      if (e.button === 2) this.input.ad = true;
    };
    window.addEventListener('mousedown', this._onMouseDown);

    this._onMouseUp = (e) => {
      if (e.button === 0) this.input.fr = false;
      if (e.button === 2) this.input.ad = false;
      this.dragging = false;
    };
    window.addEventListener('mouseup', this._onMouseUp);

    this._onContextMenu = (e) => {
      if (this.mode === 'match') e.preventDefault();
    };
    window.addEventListener('contextmenu', this._onContextMenu);

    this._onWheel = (e) => {
      if (this.mode !== 'match') return;
      const local = this.getLocalPlayerData();
      if (!local) return;
      const dir = e.deltaY > 0 ? 1 : -1;
      for (let i = 1; i <= 3; i++) {
        const next = (local.sl + dir * i + 3) % 3;
        if (local.ws?.[next]) {
          this.cb.onSlot?.(next);
          break;
        }
      }
    };
    window.addEventListener('wheel', this._onWheel, { passive: true });

    this._onKeyDown = (e) => {
      if (this.mode !== 'match') return;
      if (['INPUT', 'TEXTAREA'].includes(e.target?.tagName)) return;
      switch (e.code) {
        case 'KeyW': case 'ArrowUp': this.input.f = true; break;
        case 'KeyS': case 'ArrowDown': this.input.b = true; break;
        case 'KeyA': case 'ArrowLeft': this.input.l = true; break;
        case 'KeyD': case 'ArrowRight': this.input.r = true; break;
        case 'ShiftLeft': case 'ShiftRight': this.input.sp = true; break;
        case 'KeyC': this.input.cr = true; break;
        case 'Space': this.input.j = true; e.preventDefault(); break;
        case 'KeyR': this.cb.onReload?.(); break;
        case 'KeyE': case 'KeyF': this.cb.onLoot?.(); break;
        case 'KeyH': case 'KeyQ': this.cb.onHeal?.(); break;
        case 'Digit1': this.cb.onSlot?.(0); break;
        case 'Digit2': this.cb.onSlot?.(1); break;
        case 'Digit3': this.cb.onSlot?.(2); break;
        case 'Tab':
          e.preventDefault();
          this.fullMapOpen = true;
          this.cb.onToggleMap?.(true);
          break;
        case 'KeyM':
          this.cb.onToggleMute?.();
          break;
      }
    };
    window.addEventListener('keydown', this._onKeyDown);

    this._onKeyUp = (e) => {
      switch (e.code) {
        case 'KeyW': case 'ArrowUp': this.input.f = false; break;
        case 'KeyS': case 'ArrowDown': this.input.b = false; break;
        case 'KeyA': case 'ArrowLeft': this.input.l = false; break;
        case 'KeyD': case 'ArrowRight': this.input.r = false; break;
        case 'ShiftLeft': case 'ShiftRight': this.input.sp = false; break;
        case 'KeyC': this.input.cr = false; break;
        case 'Space': this.input.j = false; break;
        case 'Tab':
          this.fullMapOpen = false;
          this.cb.onToggleMap?.(false);
          break;
      }
    };
    window.addEventListener('keyup', this._onKeyUp);
  }

  getLocalPlayerData() {
    if (!this.latestState?.pl) return null;
    return this.latestState.pl.find((p) => p.id === this.localPlayerId) || null;
  }

  applyServerState(state) {
    this.latestState = state;
    const local = this.getLocalPlayerData();
    const seenIds = new Set();

    // Sync player rigs
    for (const p of state.pl) {
      seenIds.add(p.id);
      let entry = this.playerRigs.get(p.id);
      if (!entry || entry.skinId !== p.sk) {
        if (entry) this.scene.remove(entry.rig.root);
        const rig = createCharacterRig({
          skinId: p.sk,
          camoId: p.cm,
          name: p.n,
          showLabel: p.id !== this.localPlayerId,
        });
        rig.root.position.set(p.x, p.y, p.z);
        this.scene.add(rig.root);
        entry = {
          rig,
          skinId: p.sk,
          camoId: p.cm,
          targetPos: new THREE.Vector3(p.x, p.y, p.z),
          targetYaw: p.yw,
          data: p,
        };
        this.playerRigs.set(p.id, entry);
      } else {
        entry.targetPos.set(p.x, p.y, p.z);
        entry.targetYaw = p.yw;
        entry.data = p;
      }
      entry.rig.setWeapon(p.wp || 'm9', p.cm);
    }

    for (const [id, entry] of this.playerRigs.entries()) {
      if (!seenIds.has(id)) {
        this.scene.remove(entry.rig.root);
        this.playerRigs.delete(id);
      }
    }

    // Sync loot pickups
    const seenLoot = new Set();
    for (const l of state.lt || []) {
      seenLoot.add(l.id);
      if (!this.lootMeshes.has(l.id)) {
        const g = this.buildLootMesh(l);
        g.position.set(l.x, l.y + 0.42, l.z);
        this.scene.add(g);
        this.lootMeshes.set(l.id, g);
      }
    }
    for (const [id, m] of this.lootMeshes.entries()) {
      if (!seenLoot.has(id)) {
        this.scene.remove(m);
        this.lootMeshes.delete(id);
      }
    }

    // Handle shots (tracers, recoil, audio)
    const now = performance.now();
    for (const s of state.sh || []) {
      const shooter = this.playerRigs.get(s.shooterId);
      if (shooter) shooter.rig.triggerRecoil();
      this.recentShots.push({ shooterId: s.shooterId, ox: s.ox, oz: s.oz, time: now });

      const dist = local ? Math.hypot(s.ox - local.x, s.oz - local.z) : 0;
      gameAudio.playShot(s.weaponId, dist);

      if (s.shooterId === this.localPlayerId) {
        const def = getWeaponById(s.weaponId);
        this.recoilPitch = Math.min(0.08, this.recoilPitch + def.recoil * 0.65);
        this.cb.onFireSpread?.(def.recoil * 1.4);
      }

      const start = new THREE.Vector3(s.ox, s.oy, s.oz);
      for (const ray of s.rays || []) {
        const end = new THREE.Vector3(ray.ex, ray.ey, ray.ez);
        this.spawnTracer(start, end, s.weaponId === 'scarx' ? '#fbbf24' : '#fde68a');
        if (ray.hitWorld) this.spawnImpact(end, '#d6d3d1', 4);
        if (ray.hitPlayer) this.spawnImpact(end, '#ef4444', 5);
      }
    }

    // Handle hits (hitmarker & floating damage!)
    for (const h of state.ht || []) {
      if (h.attackerId === this.localPlayerId) {
        gameAudio.playHitmarker(h.headshot);
        this.cb.onHitmarker?.(h.damage, h.headshot);
      }
    }

    // Prune old radar shots
    while (this.recentShots.length > 40 || (this.recentShots.length && now - this.recentShots[0].time > 2000)) {
      this.recentShots.shift();
    }

    // Determine nearest interactable loot prompt
    let prompt = null;
    if (local && local.al) {
      if (state.ad && state.ad.l && !state.ad.lo && Math.hypot(local.x - state.ad.x, local.z - state.ad.z) < 4.4) {
        prompt = '[E] AIRDROP · GOLD SCAR-X + LEVEL 3 ARMOR';
      } else {
        let bestD = 3.6;
        for (const l of state.lt || []) {
          if (l.k !== 'weapon') continue;
          const d = Math.hypot(local.x - l.x, local.z - l.z);
          if (d < bestD) {
            bestD = d;
            const w = WEAPONS[l.i];
            if (w) prompt = `[E] ${w.name.toUpperCase()} (${w.tier.toUpperCase()})`;
          }
        }
      }
    }

    this.cb.onState?.(state, local, prompt);
  }

  buildLootMesh(l) {
    const g = new THREE.Group();
    let ringColor = '#94a3b8';

    if (l.k === 'weapon') {
      const def = getWeaponById(l.i);
      ringColor = def.color;
      const wMesh = buildWeaponMesh(l.i, 'obsidian');
      wMesh.scale.setScalar(1.35);
      wMesh.rotation.y = Math.PI / 4;
      wMesh.position.y = 0.25;
      g.add(wMesh);
    } else if (l.k === 'medkit') {
      ringColor = '#22c55e';
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, 0.42, 0.46),
        new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.4 })
      );
      const cross1 = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.48), new THREE.MeshBasicMaterial({ color: '#ef4444' }));
      const cross2 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.28, 0.48), new THREE.MeshBasicMaterial({ color: '#ef4444' }));
      box.position.y = 0.22;
      cross1.position.y = 0.22;
      cross2.position.y = 0.22;
      g.add(box, cross1, cross2);
    } else if (l.k === 'armor') {
      ringColor = '#38bdf8';
      const vest = new THREE.Mesh(
        new THREE.BoxGeometry(0.56, 0.62, 0.26),
        new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.35, metalness: 0.45 })
      );
      vest.position.y = 0.32;
      g.add(vest);
    } else {
      ringColor = '#f59e0b';
      const ammo = new THREE.Mesh(
        new THREE.BoxGeometry(0.48, 0.32, 0.36),
        new THREE.MeshStandardMaterial({ color: '#4b5563', roughness: 0.55, metalness: 0.4 })
      );
      ammo.position.y = 0.16;
      g.add(ammo);
    }

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.56, 20),
      new THREE.MeshBasicMaterial({ color: ringColor, side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.34;
    g.add(ring);
    return g;
  }

  spawnTracer(start, end, color = '#fde68a') {
    const dist = start.distanceTo(end);
    if (dist < 0.5) return;
    const geo = new THREE.CylinderGeometry(0.022, 0.012, Math.min(dist, 22), 5);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
    const mesh = new THREE.Mesh(geo, mat);
    const mid = start.clone().lerp(end, 0.5);
    mesh.position.copy(mid);
    mesh.lookAt(end);
    this.scene.add(mesh);
    this.tracers.push({ mesh, life: 0.09, maxLife: 0.09 });
  }

  spawnImpact(pos, color, count = 4) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.09), mat.clone());
      m.position.copy(pos);
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 4.5,
        1.5 + Math.random() * 3.5,
        (Math.random() - 0.5) * 4.5
      );
      this.scene.add(m);
      this.particles.push({ mesh: m, vel, life: 0.35, maxLife: 0.35 });
    }
  }

  animate() {
    if (!this.running) return;
    requestAnimationFrame(() => this.animate());

    const dt = Math.min(0.05, this.clock.getDelta());
    const elapsed = this.clock.elapsedTime;

    this.world.update(elapsed, this.latestState?.zn, this.latestState?.ad);

    if (this.mode === 'lobby') {
      // Sweeping GTA cinematic coastal sunset orbit over Downtown & Marina
      const ang = elapsed * 0.085;
      const rad = 104 + Math.sin(elapsed * 0.14) * 16;
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 58, dt * 4);
      this.camera.updateProjectionMatrix();
      this.camera.position.set(
        Math.cos(ang) * rad,
        34 + Math.sin(elapsed * 0.18) * 10,
        Math.sin(ang) * rad + 8
      );
      this.camera.lookAt(0, 8, -4);
      this.renderer.render(this.scene, this.camera);
      return;
    }

    if (this.mode === 'loadout') {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 40, dt * 6);
      this.camera.updateProjectionMatrix();
      this.previewGroup.rotation.y += dt * 0.28;
      if (this.previewRig) {
        this.previewRig.update(dt, { speed: 0, alive: true, pitch: 0, showcase: true });
      }
      this.camera.position.set(-0.95, 121.2, 4.25);
      this.camera.lookAt(-0.95, 120.92, 0);
      this.renderer.render(this.scene, this.camera);
      return;
    }

    // ---------- MATCH MODE ----------
    // Recover recoil gently
    this.recoilPitch = THREE.MathUtils.lerp(this.recoilPitch, 0, dt * 9);

    // Send input to server at 20Hz
    this.inputSendTimer += dt;
    if (this.inputSendTimer >= 0.045) {
      this.inputSendTimer = 0;
      this.cb.onSendInput?.({
        ...this.input,
        yw: Number(this.yaw.toFixed(4)),
        pt: Number(THREE.MathUtils.clamp(this.pitch + this.recoilPitch, -1.15, 1.15).toFixed(4)),
      });
    }

    // Interpolate all player rigs smoothly
    for (const [id, entry] of this.playerRigs.entries()) {
      const p = entry.data;
      const isLocal = id === this.localPlayerId;
      entry.rig.root.position.lerp(entry.targetPos, isLocal ? 0.38 : 0.24);
      const yawTarget = isLocal && p.al ? this.yaw : entry.targetYaw;
      let diff = yawTarget - entry.rig.root.rotation.y;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      entry.rig.root.rotation.y += diff * (isLocal ? 0.45 : 0.25);

      const speed = Math.hypot(p.vx || 0, p.vz || 0);
      entry.rig.update(dt, {
        speed,
        crouching: Boolean(p.cr),
        dropping: Boolean(p.dr),
        ads: Boolean(p.ad),
        pitch: isLocal ? this.pitch : p.pt || 0,
        alive: Boolean(p.al),
        sprinting: Boolean(p.sp),
      });

      // Local footsteps
      if (isLocal && p.al && !p.dr && speed > 1.2) {
        this.stepAccum += dt * (p.sp ? 1.45 : 1.0);
        if (this.stepAccum >= 0.38) {
          this.stepAccum = 0;
          gameAudio.playFootstep(getSurfaceType(p.x, p.z, MAP_DATA.roads), Boolean(p.sp));
        }
      }
    }

    // Rotate loot pickups gently
    for (const m of this.lootMeshes.values()) {
      m.rotation.y += dt * 1.6;
      m.children[0].position.y = 0.22 + Math.sin(elapsed * 3.0 + m.position.x) * 0.08;
    }

    // Update tracers & particles
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.life -= dt;
      if (t.life <= 0) {
        this.scene.remove(t.mesh);
        t.mesh.geometry.dispose();
        t.mesh.material.dispose();
        this.tracers.splice(i, 1);
      } else {
        t.mesh.material.opacity = (t.life / t.maxLife) * 0.85;
      }
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        this.scene.remove(pt.mesh);
        pt.mesh.geometry.dispose();
        pt.mesh.material.dispose();
        this.particles.splice(i, 1);
      } else {
        pt.vel.y -= 12 * dt;
        pt.mesh.position.addScaledVector(pt.vel, dt);
        pt.mesh.material.opacity = pt.life / pt.maxLife;
      }
    }

    // Update Over-The-Shoulder Third-Person Camera (with wall collision pull-in!)
    let focusEntry = this.playerRigs.get(this.localPlayerId);
    if (focusEntry && !focusEntry.data.al) {
      // Spectate an alive player automatically!
      for (const e of this.playerRigs.values()) {
        if (e.data.al) {
          focusEntry = e;
          break;
        }
      }
    }

    if (focusEntry) {
      const p = focusEntry.data;
      const isDropping = Boolean(p.dr);
      const isAds = Boolean(p.ad) && p.id === this.localPlayerId;
      const isCrouch = Boolean(p.cr);

      const targetFov = isDropping ? 72 : isAds ? (p.wp === 'aegis' ? 28 : 42) : 64;
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, dt * 11);
      this.camera.updateProjectionMatrix();

      const camYaw = p.id === this.localPlayerId ? this.yaw : p.yw;
      const camPitch = p.id === this.localPlayerId ? this.pitch + this.recoilPitch : (p.pt || -0.1);

      const pivotY = focusEntry.rig.root.position.y + (isDropping ? 2.4 : isCrouch ? 1.32 : 1.72);
      const pivot = new THREE.Vector3(focusEntry.rig.root.position.x, pivotY, focusEntry.rig.root.position.z);

      const shoulderRight = new THREE.Vector3(Math.cos(camYaw), 0, -Math.sin(camYaw));
      const shoulderOffset = isDropping ? 0.0 : isAds ? 0.62 : 0.78;
      pivot.addScaledVector(shoulderRight, shoulderOffset);

      const dist = isDropping ? 11.5 : isAds ? 2.15 : 4.95;
      const dir = new THREE.Vector3(
        Math.sin(camYaw) * Math.cos(camPitch),
        -Math.sin(camPitch),
        Math.cos(camYaw) * Math.cos(camPitch)
      ).normalize();

      // Wall collision check so camera never clips inside a building
      const wall = raycastWorld(pivot.x, pivot.y, pivot.z, dir.x, dir.y, dir.z, dist);
      const safeDist = wall.hit ? Math.max(0.9, wall.dist - 0.35) : dist;

      const desiredCam = pivot.clone().addScaledVector(dir, safeDist);
      desiredCam.y = Math.max(pivot.y - 1.2, desiredCam.y);

      this.camPos.lerp(desiredCam, 0.32);
      const forward = new THREE.Vector3(
        -Math.sin(camYaw) * Math.cos(camPitch),
        Math.sin(camPitch),
        -Math.cos(camYaw) * Math.cos(camPitch)
      );
      const lookTarget = pivot.clone().addScaledVector(forward, 32);
      this.camLook.lerp(lookTarget, 0.4);

      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);

      // Update live minimap & full map overlay
      if (this.latestState) {
        renderMinimap(this.minimapCanvas, this.latestState, p, this.recentShots, false);
        if (this.fullMapOpen && this.fullMapCanvas) {
          renderMinimap(this.fullMapCanvas, this.latestState, p, this.recentShots, true);
        }
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.running = false;
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    window.removeEventListener('contextmenu', this._onContextMenu);
    window.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    document.removeEventListener('pointerlockchange', this._onLockChange);
    this.renderer.dispose();
  }
}
