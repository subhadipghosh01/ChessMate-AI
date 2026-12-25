import * as THREE from 'three';
import { getSkinById, getCamoById } from '@shared/constants.js';

/**
 * Builds a detailed 3D weapon mesh oriented forward along -Z.
 */
export function buildWeaponMesh(weaponId, camoId = 'obsidian') {
  const camo = getCamoById(camoId);
  const g = new THREE.Group();

  const isGold = weaponId === 'scarx';
  const bodyMat = new THREE.MeshStandardMaterial({
    color: isGold ? '#eab308' : camo.body,
    roughness: isGold ? 0.25 : 0.48,
    metalness: isGold ? 0.85 : 0.55,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: isGold ? '#292524' : camo.trim,
    roughness: 0.55,
    metalness: 0.45,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: camo.metal,
    roughness: 0.35,
    metalness: 0.82,
  });

  if (weaponId === 'm9') {
    const slide = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.075, 0.28), metalMat);
    slide.position.set(0, 0.04, -0.1);
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.14, 0.07), bodyMat);
    grip.position.set(0, -0.045, 0.01);
    grip.rotation.x = 0.18;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.09, 8), trimMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.045, -0.25);
    g.add(slide, grip, barrel);
  } else if (weaponId === 'vektor') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.13, 0.38), bodyMat);
    body.position.set(0, 0.03, -0.12);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.19, 0.055), trimMat);
    mag.position.set(0, -0.09, -0.17);
    mag.rotation.x = 0.12;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.2, 8), metalMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.045, -0.37);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.07, 0.18), trimMat);
    stock.position.set(0, 0.025, 0.12);
    g.add(body, mag, barrel, stock);
  } else if (weaponId === 'striker12') {
    const recv = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.42), bodyMat);
    recv.position.set(0, 0.03, -0.14);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.48, 10), metalMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.055, -0.45);
    const pump = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.18, 10), trimMat);
    pump.rotation.x = Math.PI / 2;
    pump.position.set(0, 0.01, -0.38);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.11, 0.26), trimMat);
    stock.position.set(0, 0.0, 0.16);
    stock.rotation.x = -0.12;
    g.add(recv, barrel, pump, stock);
  } else if (weaponId === 'aegis') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.095, 0.56), bodyMat);
    body.position.set(0, 0.025, -0.18);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.62, 10), metalMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.045, -0.68);
    const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.026, 0.28, 10), metalMat);
    scope.rotation.x = Math.PI / 2;
    scope.position.set(0, 0.12, -0.16);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.12, 0.28), trimMat);
    stock.position.set(0, 0.0, 0.2);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.14, 0.08), metalMat);
    mag.position.set(0, -0.07, -0.2);
    g.add(body, barrel, scope, stock, mag);
  } else {
    // SOL-47 / Gold Scar-X assault rifle
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.115, 0.48), bodyMat);
    body.position.set(0, 0.03, -0.16);
    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.085, 0.26), trimMat);
    handguard.position.set(0, 0.032, -0.45);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.32, 8), metalMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.042, -0.68);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.22, 0.075), isGold ? trimMat : metalMat);
    mag.position.set(0, -0.1, -0.24);
    mag.rotation.x = 0.22;
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.105, 0.24), trimMat);
    stock.position.set(0, 0.015, 0.17);
    const optic = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.05, 0.11), metalMat);
    optic.position.set(0, 0.11, -0.12);
    g.add(body, handguard, barrel, mag, stock, optic);
  }

  g.traverse((c) => {
    if (c.isMesh) c.castShadow = true;
  });

  // Muzzle anchor
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.045, weaponId === 'aegis' ? -1.0 : weaponId === 'm9' ? -0.32 : -0.82);
  g.add(muzzle);
  g.userData.muzzle = muzzle;

  return g;
}

function makeNameSprite(name) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 48;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(15,20,28,0.68)';
  ctx.beginPath();
  ctx.roundRect(24, 6, 208, 34, 8);
  ctx.fill();
  ctx.fillStyle = '#fffaf0';
  ctx.font = '700 22px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(name.slice(0, 14), 128, 31);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(1.7, 0.32, 1);
  sp.position.set(0, 2.24, 0);
  return sp;
}

/**
 * Builds an articulated stylized-realistic 3D combatant character.
 * Faces -Z in local space (matching Three.js camera forward).
 */
export function createCharacterRig({ skinId = 'sunset_runner', camoId = 'obsidian', name = '', showLabel = false } = {}) {
  const skin = getSkinById(skinId);
  const root = new THREE.Group();

  const skinMat = new THREE.MeshStandardMaterial({ color: skin.skin, roughness: 0.62, metalness: 0.04 });
  const torsoMat = new THREE.MeshStandardMaterial({ color: skin.torso, roughness: 0.58, metalness: 0.08 });
  const vestMat = new THREE.MeshStandardMaterial({ color: skin.vest, roughness: 0.68, metalness: 0.15 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: skin.pants, roughness: 0.72, metalness: 0.04 });
  const bootMat = new THREE.MeshStandardMaterial({ color: skin.boots, roughness: 0.55, metalness: 0.12 });
  const accentMat = new THREE.MeshStandardMaterial({ color: skin.accent, roughness: 0.4, metalness: 0.35 });
  const headMat = new THREE.MeshStandardMaterial({ color: skin.headgearColor, roughness: 0.55, metalness: 0.1 });

  // Ground shadow anchor / body group (pivots for crouch & death)
  const hips = new THREE.Group();
  hips.position.set(0, 0.92, 0);
  root.add(hips);

  // Pelvis
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.16, 0.24), pantsMat);
  pelvis.castShadow = true;
  hips.add(pelvis);

  // Torso group (twists with aim!)
  const torsoGroup = new THREE.Group();
  torsoGroup.position.set(0, 0.08, 0);
  hips.add(torsoGroup);

  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.52, 0.27), torsoMat);
  chest.position.set(0, 0.28, 0);
  chest.castShadow = true;
  torsoGroup.add(chest);

  // Tactical plate carrier vest
  const vest = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.38, 0.3), vestMat);
  vest.position.set(0, 0.29, 0);
  vest.castShadow = true;
  torsoGroup.add(vest);

  // Shoulder accent strips
  const strapL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.31), accentMat);
  strapL.position.set(-0.15, 0.48, 0);
  const strapR = strapL.clone();
  strapR.position.x = 0.15;
  torsoGroup.add(strapL, strapR);

  // Tactical backpack
  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.36, 0.16), vestMat);
  pack.position.set(0, 0.3, 0.2);
  pack.castShadow = true;
  torsoGroup.add(pack);

  // Neck + Head
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.56, 0);
  torsoGroup.add(headGroup);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.12, 8), skinMat);
  neck.position.set(0, 0.04, 0);
  headGroup.add(neck);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.28, 0.26), skinMat);
  head.position.set(0, 0.2, 0);
  head.castShadow = true;
  headGroup.add(head);

  // Subtle nose/jaw dimension facing -Z
  const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.09, 0.08), skinMat);
  jaw.position.set(0, 0.1, -0.11);
  headGroup.add(jaw);

  // Sunglasses / tactical visor
  if (skin.glasses) {
    const glasses = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.065, 0.05),
      new THREE.MeshStandardMaterial({ color: '#09090b', roughness: 0.12, metalness: 0.85 })
    );
    glasses.position.set(0, 0.21, -0.13);
    headGroup.add(glasses);
  }

  // Headgear
  if (skin.headgear === 'helmet') {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), headMat);
    helm.position.set(0, 0.23, 0.01);
    helm.castShadow = true;
    headGroup.add(helm);
  } else if (skin.headgear === 'cap') {
    const crown = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.1, 0.28), headMat);
    crown.position.set(0, 0.34, 0);
    const brim = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.025, 0.15), headMat);
    brim.position.set(0, 0.295, -0.17);
    headGroup.add(crown, brim);
  } else {
    const hair = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.11, 0.28), headMat);
    hair.position.set(0, 0.34, 0.01);
    headGroup.add(hair);
  }

  // Arms
  function buildArm(side) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.31, 0.48, 0);
    const upper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.32, 0.14), torsoMat);
    upper.position.set(0, -0.13, 0);
    upper.castShadow = true;
    const fore = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.29, 0.12), skinMat);
    fore.position.set(0, -0.4, -0.02);
    fore.castShadow = true;
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.11), vestMat);
    hand.position.set(0, -0.56, -0.03);
    pivot.add(upper, fore, hand);
    torsoGroup.add(pivot);
    return pivot;
  }

  const armL = buildArm(-1);
  const armR = buildArm(1);

  // Weapon mount on right hand (counter-rotates arm forward X rotation so barrel stays level along -Z)
  const weaponMount = new THREE.Group();
  weaponMount.position.set(0.0, -0.54, -0.06);
  weaponMount.rotation.x = -Math.PI / 2;
  armR.add(weaponMount);

  // Legs
  function buildLeg(side) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.13, -0.04, 0);
    const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.42, 0.17), pantsMat);
    thigh.position.set(0, -0.2, 0);
    thigh.castShadow = true;
    const shin = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.4, 0.15), pantsMat);
    shin.position.set(0, -0.56, 0);
    shin.castShadow = true;
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.13, 0.26), bootMat);
    boot.position.set(0, -0.8, -0.04);
    boot.castShadow = true;
    pivot.add(thigh, shin, boot);
    hips.add(pivot);
    return pivot;
  }

  const legL = buildLeg(-1);
  const legR = buildLeg(1);

  // Parachute canopy (shown during drop phase!)
  const chute = new THREE.Group();
  chute.position.set(0, 2.75, 0.15);
  const canopy = new THREE.Mesh(
    new THREE.SphereGeometry(2.35, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.45),
    new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.6, side: THREE.DoubleSide })
  );
  canopy.scale.set(1.25, 0.65, 0.85);
  chute.add(canopy);
  const lineMat = new THREE.LineBasicMaterial({ color: '#e5e7eb' });
  [[-1.6, 0.5], [1.6, 0.5], [-1.6, -0.5], [1.6, -0.5]].forEach(([lx, lz]) => {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -1.65, -0.1),
      new THREE.Vector3(lx, 0.2, lz),
    ]);
    chute.add(new THREE.Line(geo, lineMat));
  });
  chute.visible = false;
  root.add(chute);

  // Muzzle flash sprite
  const flashMat = new THREE.MeshBasicMaterial({ color: '#fde047', transparent: true, opacity: 0.92 });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), flashMat);
  flashMesh.visible = false;
  root.add(flashMesh);

  let labelSprite = null;
  if (showLabel && name) {
    labelSprite = makeNameSprite(name);
    root.add(labelSprite);
  }

  let currentWeaponId = '';
  let currentCamoId = camoId;
  let currentWeaponMesh = null;
  let animPhase = Math.random() * 10;
  let recoilAmt = 0;
  let flashTimer = 0;

  function setWeapon(weaponId, newCamoId = currentCamoId) {
    if (weaponId === currentWeaponId && newCamoId === currentCamoId && currentWeaponMesh) return;
    currentWeaponId = weaponId;
    currentCamoId = newCamoId;
    if (currentWeaponMesh) weaponMount.remove(currentWeaponMesh);
    currentWeaponMesh = buildWeaponMesh(weaponId, currentCamoId);
    weaponMount.add(currentWeaponMesh);
  }

  setWeapon('m9', camoId);

  function triggerRecoil() {
    recoilAmt = 1.0;
    flashTimer = 0.055;
  }

  function update(dt, { speed = 0, crouching = false, dropping = false, ads = false, pitch = 0, alive = true, sprinting = false, showcase = false } = {}) {
    recoilAmt = Math.max(0, recoilAmt - dt * 9.5);
    flashTimer = Math.max(0, flashTimer - dt);

    if (!alive) {
      root.rotation.x = THREE.MathUtils.lerp(root.rotation.x, -Math.PI / 2, dt * 8);
      hips.position.y = THREE.MathUtils.lerp(hips.position.y, 0.2, dt * 8);
      chute.visible = false;
      flashMesh.visible = false;
      if (labelSprite) labelSprite.visible = false;
      return;
    }

    root.rotation.x = 0;
    chute.visible = dropping;

    if (dropping) {
      hips.position.y = 0.92;
      torsoGroup.rotation.x = -0.18;
      legL.rotation.x = -0.25 + Math.sin(animPhase * 2) * 0.08;
      legR.rotation.x = 0.2 - Math.sin(animPhase * 2) * 0.08;
      armL.rotation.x = -2.6;
      armR.rotation.x = -2.6;
      armL.rotation.z = -0.15;
      armR.rotation.z = 0.15;
      animPhase += dt;
      flashMesh.visible = false;
      return;
    }

    if (showcase) {
      animPhase += dt * 1.8;
      hips.position.y = 0.92 + Math.sin(animPhase) * 0.015;
      torsoGroup.rotation.x = 0.02;
      legL.rotation.x = -0.04;
      legR.rotation.x = 0.04;
      // Confident low-ready tactical showcase pose
      armR.rotation.x = THREE.MathUtils.lerp(armR.rotation.x, 1.15, dt * 8);
      armR.rotation.z = THREE.MathUtils.lerp(armR.rotation.z, 0.14, dt * 8);
      armL.rotation.x = THREE.MathUtils.lerp(armL.rotation.x, 0.35, dt * 8);
      armL.rotation.z = THREE.MathUtils.lerp(armL.rotation.z, -0.12, dt * 8);
      headGroup.rotation.x = 0;
      headGroup.rotation.y = Math.sin(animPhase * 0.5) * 0.08;
      flashMesh.visible = false;
      return;
    }

    const moving = speed > 0.35;
    const cycleRate = sprinting ? 12.5 : moving ? 8.8 : 2.1;
    animPhase += dt * cycleRate;

    const targetHipY = crouching ? 0.64 : 0.92 + (moving ? Math.abs(Math.sin(animPhase)) * 0.055 : Math.sin(animPhase) * 0.015);
    hips.position.y = THREE.MathUtils.lerp(hips.position.y, targetHipY, dt * 12);

    const swingAmp = sprinting ? 0.72 : moving ? 0.48 : 0.0;
    legL.rotation.x = THREE.MathUtils.lerp(legL.rotation.x, Math.sin(animPhase) * swingAmp + (crouching ? -0.45 : 0), dt * 12);
    legR.rotation.x = THREE.MathUtils.lerp(legR.rotation.x, -Math.sin(animPhase) * swingAmp + (crouching ? 0.35 : 0), dt * 12);

    // Subtle sprint lean + weapon aiming stance
    torsoGroup.rotation.x = THREE.MathUtils.lerp(torsoGroup.rotation.x, sprinting ? -0.14 : crouching ? -0.1 : 0, dt * 10);

    // Right arm aims weapon horizontally along pitch
    const aimAngle = Math.PI / 2 + pitch * 0.75 - recoilAmt * 0.18;
    armR.rotation.x = THREE.MathUtils.lerp(armR.rotation.x, aimAngle, dt * 16);
    armR.rotation.z = THREE.MathUtils.lerp(armR.rotation.z, ads ? 0.05 : 0.02, dt * 12);

    // Left arm bends inward to support the rifle naturally
    const supportAngle = Math.PI / 2 - 0.15 + pitch * 0.6 - recoilAmt * 0.1;
    armL.rotation.x = THREE.MathUtils.lerp(armL.rotation.x, supportAngle, dt * 14);
    armL.rotation.z = THREE.MathUtils.lerp(armL.rotation.z, 0.28, dt * 12);

    // Head tracks pitch softly
    headGroup.rotation.x = THREE.MathUtils.lerp(headGroup.rotation.x, -pitch * 0.45, dt * 12);
    headGroup.rotation.y = 0;

    if (flashTimer > 0 && currentWeaponMesh?.userData?.muzzle) {
      const mPos = new THREE.Vector3();
      currentWeaponMesh.userData.muzzle.getWorldPosition(mPos);
      root.worldToLocal(mPos);
      flashMesh.position.copy(mPos);
      flashMesh.scale.setScalar(0.8 + Math.random() * 0.6);
      flashMesh.rotation.z = Math.random() * Math.PI;
      flashMesh.visible = true;
    } else {
      flashMesh.visible = false;
    }
  }

  return {
    root,
    setWeapon,
    triggerRecoil,
    update,
    getMuzzleWorldPos(out = new THREE.Vector3()) {
      if (currentWeaponMesh?.userData?.muzzle) {
        currentWeaponMesh.userData.muzzle.getWorldPosition(out);
      } else {
        out.copy(root.position).add(new THREE.Vector3(0, 1.45, 0));
      }
      return out;
    },
    setLabelVisible(v) {
      if (labelSprite) labelSprite.visible = v;
    },
  };
}
