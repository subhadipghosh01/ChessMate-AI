import * as THREE from 'three';
import { GAME_CONFIG } from '@shared/constants.js';
import { MAP_DATA, getTerrainHeight } from '@shared/mapData.js';
import { createTextureLibrary } from './textures.js';

export function buildWorld(scene) {
  const tex = createTextureLibrary();
  const animated = {
    swayTrees: [],
    boats: [],
    blinkLights: [],
    clouds: [],
  };

  // ---------- 1. GOLDEN-HOUR SKY DOME (GLSL Shader) ----------
  const skyUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-0.62, 0.24, -0.74).normalize() },
  };
  const skyGeo = new THREE.SphereGeometry(560, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec3 vWorldPos;
      void main() {
        vec3 dir = normalize(vWorldPos);
        float h = clamp(dir.y, 0.0, 1.0);

        // California Golden-Hour Gradient
        vec3 horizon = vec3(0.98, 0.62, 0.34);
        vec3 midSky  = vec3(0.68, 0.56, 0.62);
        vec3 zenith  = vec3(0.14, 0.36, 0.68);
        vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.24, h));
        col = mix(col, zenith, smoothstep(0.18, 0.78, h));

        // Mie scattering warm glow around sun
        float sunAmt = max(dot(dir, normalize(uSunDir)), 0.0);
        col += vec3(1.0, 0.55, 0.22) * pow(sunAmt, 6.0) * 0.42;
        col += vec3(1.0, 0.86, 0.58) * pow(sunAmt, 42.0) * 0.65;
        col += vec3(1.0, 0.96, 0.85) * smoothstep(0.9965, 0.9988, sunAmt) * 1.4;

        // Subtle high-altitude sunset cirrus streaks
        if (dir.y > 0.04) {
          vec2 uv = dir.xz / (dir.y + 0.22);
          float c1 = sin(uv.x * 2.2 + uTime * 0.015) * cos(uv.y * 1.6 - uTime * 0.008);
          float c2 = sin(uv.x * 4.8 - uv.y * 2.5 + uTime * 0.02);
          float cloud = smoothstep(0.32, 0.88, (c1 * 0.6 + c2 * 0.4));
          vec3 cloudCol = mix(vec3(1.0, 0.78, 0.56), vec3(1.0, 0.92, 0.82), pow(sunAmt, 3.0));
          col = mix(col, cloudCol, cloud * 0.28 * smoothstep(0.04, 0.22, dir.y) * smoothstep(0.92, 0.25, dir.y));
        }

        // Below horizon ocean bounce
        if (dir.y < 0.0) {
          col = mix(horizon, vec3(0.10, 0.26, 0.40), smoothstep(0.0, -0.35, dir.y));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  // ---------- 2. LIGHTING RIG (Sun + Hemisphere + Sunset Fog) ----------
  scene.fog = new THREE.FogExp2('#e8b288', 0.0028);

  const hemiLight = new THREE.HemisphereLight('#ffdcb8', '#3e5368', 0.92);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#ffd096', 2.35);
  sunLight.position.set(-140, 82, -165);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 480;
  const sc = 135;
  sunLight.shadow.camera.left = -sc;
  sunLight.shadow.camera.right = sc;
  sunLight.shadow.camera.top = sc;
  sunLight.shadow.camera.bottom = -sc;
  sunLight.shadow.bias = -0.0005;
  scene.add(sunLight);

  // Subtle cool sky fill light from opposite side for grounded GTA bounce
  const fillLight = new THREE.DirectionalLight('#7db4e0', 0.52);
  fillLight.position.set(120, 48, 120);
  scene.add(fillLight);

  // ---------- 3. ANIMATED OCEAN SHADER ----------
  const oceanUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: skyUniforms.uSunDir.value },
  };
  const oceanGeo = new THREE.PlaneGeometry(1100, 1100, 64, 64);
  oceanGeo.rotateX(-Math.PI / 2);
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: oceanUniforms,
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying float vWave;
      void main() {
        vec3 p = position;
        float w = sin(p.x * 0.08 + uTime * 1.1) * 0.18 + cos(p.z * 0.09 - uTime * 0.85) * 0.14;
        p.y += w;
        vWave = w;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec3 vWorldPos;
      varying float vWave;
      void main() {
        float dist = length(vWorldPos.xz);
        vec3 shallow = vec3(0.11, 0.56, 0.62);
        vec3 deep    = vec3(0.05, 0.22, 0.36);
        vec3 water   = mix(shallow, deep, smoothstep(125.0, 260.0, dist));

        // Sunset specular glitter (organic multi-frequency ripples)
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 n = normalize(vec3(
          cos(vWorldPos.x * 0.14 + vWorldPos.z * 0.05 + uTime * 1.1) * 0.045 +
          cos(vWorldPos.x * 0.31 - vWorldPos.z * 0.19 - uTime * 1.4) * 0.032,
          1.0,
          sin(vWorldPos.z * 0.16 - vWorldPos.x * 0.06 - uTime * 0.9) * 0.045 +
          sin(vWorldPos.z * 0.29 + vWorldPos.x * 0.17 + uTime * 1.2) * 0.032
        ));
        vec3 refl = reflect(-normalize(uSunDir), n);
        float spec = pow(max(dot(viewDir, refl), 0.0), 34.0);
        vec3 sunGlint = vec3(1.0, 0.78, 0.45) * spec * 0.95;

        // Shoreline foam ring
        float foam = smoothstep(150.0, 128.0, dist) * (0.45 + 0.55 * sin(dist * 0.6 - uTime * 2.2));
        vec3 col = mix(water, vec3(0.92, 0.96, 0.98), clamp(foam * 0.35, 0.0, 0.5)) + sunGlint;

        // Match distance horizon fog
        float fogAmt = 1.0 - exp(-pow(length(cameraPosition - vWorldPos) * 0.0024, 2.0));
        col = mix(col, vec3(0.91, 0.70, 0.53), clamp(fogAmt, 0.0, 0.92));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const ocean = new THREE.Mesh(oceanGeo, oceanMat);
  ocean.position.y = GAME_CONFIG.WATER_LEVEL;
  scene.add(ocean);

  // ---------- 4. COASTAL ISLAND TERRAIN ----------
  const tSegs = 112;
  const tGeo = new THREE.PlaneGeometry(GAME_CONFIG.MAP_SIZE, GAME_CONFIG.MAP_SIZE, tSegs, tSegs);
  tGeo.rotateX(-Math.PI / 2);
  const posAttr = tGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = getTerrainHeight(x, z);
    posAttr.setY(i, y);

    const dist = Math.hypot(x, z);
    if (y < -0.25) {
      tmpCol.set('#b89a6e'); // wet seabed sand
    } else if (y < 0.25 || z > 84 || dist > 122) {
      tmpCol.set('#dfd0a6'); // warm California beach sand
    } else if (Math.abs(x) < 92 && Math.abs(z) < 82) {
      tmpCol.set('#6d7d52'); // urban park olive grass / dry lawn
    } else if (y > 4.5) {
      tmpCol.set('#7a7558'); // sun-baked hillside chaparral/rock
    } else {
      tmpCol.set('#5f7848'); // coastal grass
    }
    // Slight natural tint variation
    const v = 0.94 + Math.sin(x * 0.13) * Math.cos(z * 0.11) * 0.06;
    colors[i * 3] = tmpCol.r * v;
    colors[i * 3 + 1] = tmpCol.g * v;
    colors[i * 3 + 2] = tmpCol.b * v;
  }
  tGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  tGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: tex.terrainGrain,
    roughness: 0.95,
    metalness: 0.02,
  });
  const terrain = new THREE.Mesh(tGeo, terrainMat);
  terrain.receiveShadow = true;
  scene.add(terrain);

  // ---------- 5. DISTANT COASTAL RIDGES (Soft Santa Monica Mountains Silhouette) ----------
  const ridgeColors = ['#7c7076', '#8d7a7b', '#6d6772'];
  for (let i = 0; i < 20; i++) {
    const ang = (i / 20) * Math.PI * 2;
    const dist = 335 + (i % 3) * 44;
    const h = 22 + Math.sin(i * 1.9) * 10 + (i % 3) * 7;
    const rx = 68 + (i % 4) * 20;
    const rz = 46 + (i % 3) * 16;
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: ridgeColors[i % ridgeColors.length],
      roughness: 1.0,
      metalness: 0.0,
    });
    const mtn = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), ridgeMat);
    mtn.scale.set(rx, h, rz);
    mtn.position.set(Math.cos(ang) * dist, -2.5, Math.sin(ang) * dist);
    mtn.rotation.y = ang + Math.PI / 2;
    scene.add(mtn);
  }

  // ---------- 6. ROADS, SIDEWALKS & INTERSECTIONS ----------
  const sidewalkMat = new THREE.MeshStandardMaterial({
    map: tex.sidewalk,
    roughness: 0.9,
    metalness: 0.02,
  });

  // Sidewalk slab layer under downtown grid
  const downtownPad = new THREE.Mesh(new THREE.BoxGeometry(176, 0.22, 166), sidewalkMat);
  downtownPad.position.set(0, -0.02, 4);
  downtownPad.receiveShadow = true;
  scene.add(downtownPad);

  for (const r of MAP_DATA.roads) {
    const repeatAlong = Math.round((r.axis === 'z' ? r.l : r.w) / 14);
    const roadMat = new THREE.MeshStandardMaterial({
      map: tex.road(r.axis, r.lanes, repeatAlong),
      roughness: 0.84,
      metalness: 0.06,
    });
    const road = new THREE.Mesh(new THREE.PlaneGeometry(r.w, r.l), roadMat);
    road.rotation.x = -Math.PI / 2;
    road.position.set(r.x, 0.14, r.z);
    road.receiveShadow = true;
    scene.add(road);

    // Subtle concrete median for 4-lane boulevards
    if (r.hasMedian) {
      const medGeo = r.axis === 'z' ? new THREE.BoxGeometry(0.55, 0.18, r.l - 18) : new THREE.BoxGeometry(r.w - 18, 0.18, 0.55);
      const med = new THREE.Mesh(medGeo, sidewalkMat);
      med.position.set(r.x, 0.18, r.z);
      med.receiveShadow = true;
      scene.add(med);
    }
  }

  // Crosswalk intersections
  const interMat = new THREE.MeshStandardMaterial({ map: tex.intersection, roughness: 0.84, metalness: 0.05 });
  for (const cw of MAP_DATA.crosswalks) {
    const isMainX = Math.abs(cw.z - 12) < 1;
    const isMainZ = Math.abs(cw.x) < 1;
    const w = isMainZ ? 14.2 : 11.2;
    const l = isMainX ? 14.2 : 11.2;
    const patch = new THREE.Mesh(new THREE.PlaneGeometry(w, l), interMat);
    patch.rotation.x = -Math.PI / 2;
    patch.position.set(cw.x, 0.155, cw.z);
    patch.receiveShadow = true;
    scene.add(patch);
  }

  // ---------- 7. BUILDINGS (Multi-district architecture!) ----------
  for (const b of MAP_DATA.buildings) {
    const baseY = getTerrainHeight(b.x, b.z);
    const group = new THREE.Group();
    group.position.set(b.x, baseY, b.z);

    let sideTex;
    let rough = 0.72;
    let metal = 0.08;
    if (b.style === 'tower') {
      sideTex = tex.towerFacade(b.color, b.trim);
      rough = 0.24;
      metal = 0.52;
    } else if (b.style === 'warehouse') {
      sideTex = tex.warehouseFacade(b.color, b.trim);
      rough = 0.62;
      metal = 0.38;
    } else if (b.style === 'villa') {
      sideTex = tex.villaFacade(b.color, b.trim);
      rough = 0.5;
      metal = 0.18;
    } else {
      sideTex = tex.stuccoFacade(b.color, b.trim);
      rough = 0.82;
      metal = 0.04;
    }

    const wallMat = new THREE.MeshStandardMaterial({ map: sideTex, roughness: rough, metalness: metal });
    const roofMat = new THREE.MeshStandardMaterial({ color: b.roof, roughness: 0.9, metalness: 0.05 });
    const trimMat = new THREE.MeshStandardMaterial({ color: b.trim, roughness: 0.5, metalness: 0.2 });

    if (b.style === 'lifeguard') {
      // Wooden stilts + coastal watch cabin
      const legMat = new THREE.MeshStandardMaterial({ color: '#e5e7eb', roughness: 0.7 });
      [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]].forEach(([lx, lz]) => {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.0, 0.28), legMat);
        leg.position.set(lx, 1.5, lz);
        leg.castShadow = true;
        group.add(leg);
      });
      const deck = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.8, 0.3, b.d + 0.8), trimMat);
      deck.position.y = 3.0;
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(b.w * 0.85, 2.5, b.d * 0.85), wallMat);
      cabin.position.y = 4.4;
      cabin.castShadow = true;
      const roof = new THREE.Mesh(new THREE.ConeGeometry(b.w * 0.85, 1.2, 4), roofMat);
      roof.position.y = 6.2;
      roof.rotation.y = Math.PI / 4;
      group.add(deck, cabin, roof);
    } else {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(b.w, b.h, b.d),
        [wallMat, wallMat, roofMat, roofMat, wallMat, wallMat]
      );
      mesh.position.y = b.h / 2 - 0.1;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);

      // Rooftop parapet trim
      const parapet = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.35, 0.45, b.d + 0.35), trimMat);
      parapet.position.y = b.h;
      group.add(parapet);

      // Rooftop AC units / penthouse detail on skyscrapers
      if (b.style === 'tower') {
        const crown = new THREE.Mesh(new THREE.BoxGeometry(b.w * 0.56, 2.8, b.d * 0.56), trimMat);
        crown.position.y = b.h + 1.4;
        crown.castShadow = true;
        group.add(crown);

        const spire = new THREE.Mesh(
          new THREE.CylinderGeometry(0.12, 0.25, 6.5, 8),
          new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.7, roughness: 0.3 })
        );
        spire.position.y = b.h + 5.8;
        group.add(spire);

        const beacon = new THREE.Mesh(
          new THREE.SphereGeometry(0.26, 8, 8),
          new THREE.MeshBasicMaterial({ color: '#ef4444' })
        );
        beacon.position.y = b.h + 9.1;
        group.add(beacon);
        animated.blinkLights.push(beacon);
      }
      if (b.style === 'stucco' || b.style === 'warehouse') {
        const hvac = new THREE.Mesh(
          new THREE.BoxGeometry(2.2, 0.9, 1.8),
          new THREE.MeshStandardMaterial({ color: '#6b7280', roughness: 0.7 })
        );
        hvac.position.set(b.w * 0.18, b.h + 0.45, -b.d * 0.14);
        group.add(hvac);
      }
    }

    scene.add(group);
  }

  // ---------- 8. GAS STATION CANOPY & PUMPS ----------
  const gc = MAP_DATA.gasCanopy;
  const gcY = getTerrainHeight(gc.x, gc.z);
  const gasGroup = new THREE.Group();
  gasGroup.position.set(gc.x, gcY, gc.z);
  const canopyRoof = new THREE.Mesh(
    new THREE.BoxGeometry(gc.w, 0.65, gc.d),
    new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.4 })
  );
  canopyRoof.position.y = gc.h;
  canopyRoof.castShadow = true;
  const fascia = new THREE.Mesh(
    new THREE.BoxGeometry(gc.w + 0.12, 0.32, gc.d + 0.12),
    new THREE.MeshStandardMaterial({ color: '#dc2626', emissive: '#7f1d1d', emissiveIntensity: 0.35 })
  );
  fascia.position.y = gc.h - 0.18;
  gasGroup.add(canopyRoof, fascia);
  [[-5.2, -2.6], [5.2, -2.6], [-5.2, 2.6], [5.2, 2.6]].forEach(([px, pz]) => {
    const col = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.28, gc.h, 10),
      new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.4 })
    );
    col.position.set(px, gc.h / 2, pz);
    col.castShadow = true;
    gasGroup.add(col);
  });
  [-2.8, 2.8].forEach((px) => {
    const pump = new THREE.Mesh(
      new THREE.BoxGeometry(0.75, 1.55, 0.55),
      new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.45 })
    );
    pump.position.set(px, 0.78, 0);
    gasGroup.add(pump);
  });
  scene.add(gasGroup);

  // ---------- 9. SHIPPING CONTAINERS ----------
  for (const c of MAP_DATA.containers) {
    const y = getTerrainHeight(c.x, c.z);
    const mat = new THREE.MeshStandardMaterial({
      map: tex.container(c.color),
      roughness: 0.65,
      metalness: 0.35,
    });
    const m = new THREE.Mesh(new THREE.BoxGeometry(c.w, c.h, c.d), mat);
    m.position.set(c.x, y + c.h / 2 - 0.05, c.z);
    m.rotation.y = c.rot;
    m.castShadow = true;
    m.receiveShadow = true;
    scene.add(m);
  }

  // ---------- 10. PARKED VEHICLES (GTA Clearcoat Cars!) ----------
  function buildVehicle(v) {
    const g = new THREE.Group();
    const y = getTerrainHeight(v.x, v.z);
    g.position.set(v.x, y + 0.14, v.z);
    g.rotation.y = v.rot;

    const paint = new THREE.MeshPhysicalMaterial({
      color: v.color,
      roughness: 0.24,
      metalness: 0.48,
      clearcoat: 0.9,
      clearcoatRoughness: 0.12,
    });
    const glass = new THREE.MeshStandardMaterial({
      color: '#111827',
      roughness: 0.08,
      metalness: 0.92,
    });
    const tireMat = new THREE.MeshStandardMaterial({ color: '#171717', roughness: 0.92 });
    const rimMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.85, roughness: 0.22 });

    const len = v.type === 'van' ? 5.1 : v.type === 'pickup' ? 4.8 : 4.3;
    const wid = v.type === 'van' ? 2.1 : 1.94;
    const bodyH = v.type === 'van' ? 1.55 : v.type === 'suv' ? 0.82 : 0.64;

    const body = new THREE.Mesh(new THREE.BoxGeometry(len, bodyH, wid), paint);
    body.position.y = 0.36 + bodyH / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    if (v.type !== 'van') {
      const cabLen = v.type === 'pickup' ? 1.9 : v.type === 'suv' ? 2.75 : 2.1;
      const cabX = v.type === 'pickup' ? 0.45 : -0.1;
      const cabH = v.type === 'suv' ? 0.68 : 0.56;
      const cab = new THREE.Mesh(new THREE.BoxGeometry(cabLen, cabH, wid * 0.88), glass);
      cab.position.set(cabX, 0.36 + bodyH + cabH / 2 - 0.04, 0);
      cab.castShadow = true;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(cabLen * 0.86, 0.09, wid * 0.84), paint);
      roof.position.set(cabX, 0.36 + bodyH + cabH - 0.04, 0);
      g.add(cab, roof);
    } else {
      const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.62, wid * 0.88), glass);
      windshield.position.set(len / 2 - 0.14, 1.38, 0);
      g.add(windshield);
    }

    // Wheels
    const wheelOffsets = [
      [len * 0.32, 0.36, wid / 2 - 0.05],
      [len * 0.32, 0.36, -wid / 2 + 0.05],
      [-len * 0.32, 0.36, wid / 2 - 0.05],
      [-len * 0.32, 0.36, -wid / 2 + 0.05],
    ];
    for (const [wx, wy, wz] of wheelOffsets) {
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.28, 12), tireMat);
      tire.rotation.x = Math.PI / 2;
      tire.position.set(wx, wy, wz);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.3, 8), rimMat);
      rim.rotation.x = Math.PI / 2;
      rim.position.set(wx, wy, wz);
      g.add(tire, rim);
    }

    // Headlights & Taillights
    const hlMat = new THREE.MeshBasicMaterial({ color: '#fef3c7' });
    const tlMat = new THREE.MeshBasicMaterial({ color: '#ef4444' });
    [-0.65, 0.65].forEach((tz) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.36), hlMat);
      hl.position.set(len / 2 + 0.02, 0.72, tz);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.38), tlMat);
      tl.position.set(-len / 2 - 0.02, 0.72, tz);
      g.add(hl, tl);
    });

    scene.add(g);
  }
  MAP_DATA.vehicles.forEach(buildVehicle);

  // ---------- 11. CONCRETE JERSEY BARRIERS ----------
  const barrierMat = new THREE.MeshStandardMaterial({ color: '#a8a29e', roughness: 0.9 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: '#eab308', roughness: 0.65 });
  for (const br of MAP_DATA.barriers) {
    const y = getTerrainHeight(br.x, br.z);
    const b = new THREE.Mesh(new THREE.BoxGeometry(br.w, br.h, br.d), barrierMat);
    b.position.set(br.x, y + br.h / 2 + 0.08, br.z);
    b.castShadow = true;
    b.receiveShadow = true;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(br.w * 0.95, 0.14, br.d * 0.95), stripeMat);
    cap.position.set(br.x, y + br.h + 0.08, br.z);
    scene.add(b, cap);
  }

  // ---------- 12. STREETLIGHTS ----------
  const poleMat = new THREE.MeshStandardMaterial({ color: '#334155', metalness: 0.6, roughness: 0.45 });
  const bulbMat = new THREE.MeshBasicMaterial({ color: '#ffedd5' });
  for (const sl of MAP_DATA.streetlights) {
    const g = new THREE.Group();
    g.position.set(sl.x, 0.12, sl.z);
    g.rotation.y = sl.rot;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.13, 6.4, 7), poleMat);
    pole.position.y = 3.2;
    pole.castShadow = true;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.1, 0.12), poleMat);
    arm.position.set(0.75, 6.25, 0);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.14, 0.28), bulbMat);
    lamp.position.set(1.35, 6.14, 0);
    g.add(pole, arm, lamp);
    scene.add(g);
  }

  // ---------- 13. PALM, OAK & CYPRESS TREES ----------
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#785a40', roughness: 0.95 });
  const frondMat = new THREE.MeshStandardMaterial({ color: '#3e6e36', roughness: 0.78, side: THREE.DoubleSide });
  const oakLeafMat = new THREE.MeshStandardMaterial({ color: '#4c6e38', roughness: 0.85 });
  const cypressMat = new THREE.MeshStandardMaterial({ color: '#31522b', roughness: 0.88 });

  for (const t of MAP_DATA.trees) {
    const y = getTerrainHeight(t.x, t.z);
    const g = new THREE.Group();
    g.position.set(t.x, y - 0.1, t.z);
    g.rotation.y = t.rot;
    g.scale.setScalar(t.scale);

    if (t.type === 'palm') {
      // Gently curved palm trunk
      const segs = 5;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < segs; i++) {
        const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.2 - i * 0.02, 0.24 - i * 0.02, 1.85, 7), trunkMat);
        seg.position.set(cx, cy + 0.9, 0);
        seg.rotation.z = -t.lean * (i * 0.55);
        seg.castShadow = true;
        g.add(seg);
        cx += Math.sin(t.lean * (i * 0.55)) * 1.4;
        cy += 1.72;
      }
      const crown = new THREE.Group();
      crown.position.set(cx, cy, 0);
      for (let f = 0; f < 7; f++) {
        const fa = (f / 7) * Math.PI * 2;
        const frond = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 3.8, 1, 3), frondMat);
        const p = frond.geometry.attributes.position;
        for (let k = 0; k < p.count; k++) {
          const vy = p.getY(k);
          p.setZ(k, -Math.pow(Math.max(0, (vy + 1.9) / 3.8), 2) * 1.35);
        }
        frond.geometry.computeVertexNormals();
        frond.rotation.x = Math.PI / 2 - 0.3;
        frond.position.y = 1.1;
        const wrap = new THREE.Group();
        wrap.rotation.y = fa;
        wrap.add(frond);
        crown.add(wrap);
      }
      g.add(crown);
      animated.swayTrees.push({ obj: crown, phase: Math.random() * 6.28 });
    } else if (t.type === 'cypress') {
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 2.2, 6), trunkMat);
      tr.position.y = 1.1;
      const body = new THREE.Mesh(new THREE.ConeGeometry(1.4, 7.6, 8), cypressMat);
      body.position.y = 5.4;
      body.castShadow = true;
      g.add(tr, body);
    } else {
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.42, 3.2, 7), trunkMat);
      tr.position.y = 1.6;
      tr.castShadow = true;
      const foliage = new THREE.Mesh(new THREE.DodecahedronGeometry(2.6, 1), oakLeafMat);
      foliage.position.y = 4.5;
      foliage.scale.set(1.15, 0.82, 1.05);
      foliage.castShadow = true;
      g.add(tr, foliage);
    }

    scene.add(g);
  }

  // ---------- 14. MARINA WOODEN PIER & BOATS ----------
  const pier = MAP_DATA.pier;
  const pierMat = new THREE.MeshStandardMaterial({ map: tex.woodPier, roughness: 0.88 });
  const deck = new THREE.Mesh(new THREE.BoxGeometry(pier.w, 0.35, pier.l), pierMat);
  deck.position.set(pier.x, pier.y, pier.z);
  deck.receiveShadow = true;
  deck.castShadow = true;
  scene.add(deck);

  for (let pz = pier.z - pier.l / 2 + 3; pz <= pier.z + pier.l / 2 - 2; pz += 7.5) {
    [-pier.w / 2 + 0.5, pier.w / 2 - 0.5].forEach((px) => {
      const piling = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.28, 4.6, 8), trunkMat);
      piling.position.set(px, -0.45, pz);
      scene.add(piling);
    });
  }

  // Two white coastal boats moored beside the pier
  [[-10.5, 134, 0.15], [10.8, 128, -0.25]].forEach(([bx, bz, rot]) => {
    const boat = new THREE.Group();
    boat.position.set(bx, GAME_CONFIG.WATER_LEVEL + 0.22, bz);
    boat.rotation.y = rot;
    const hull = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 0.9, 6.4),
      new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.3 })
    );
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(2.68, 0.22, 6.42),
      new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.35 })
    );
    stripe.position.y = 0.24;
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 0.95, 2.3),
      new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.35 })
    );
    cabin.position.set(0, 0.88, -0.4);
    boat.add(hull, stripe, cabin);
    scene.add(boat);
    animated.boats.push({ obj: boat, baseY: boat.position.y, phase: Math.random() * 6 });
  });

  // ---------- 15. BILLBOARDS & HILLSIDE RADIO TOWER ----------
  for (const bb of MAP_DATA.billboards) {
    const y = getTerrainHeight(bb.x, bb.z);
    const g = new THREE.Group();
    g.position.set(bb.x, y, bb.z);
    g.rotation.y = bb.rot;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 7.2, 8), poleMat);
    leg.position.y = 3.6;
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(8.8, 4.4, 0.35),
      new THREE.MeshStandardMaterial({ map: tex.billboard(bb.text, bb.sub), roughness: 0.4 })
    );
    board.position.y = 8.4;
    board.castShadow = true;
    g.add(leg, board);
    scene.add(g);
  }

  const rt = MAP_DATA.radioTower;
  const rtY = getTerrainHeight(rt.x, rt.z);
  const tower = new THREE.Mesh(
    new THREE.ConeGeometry(3.2, rt.h, 4),
    new THREE.MeshStandardMaterial({ color: '#dc2626', wireframe: true })
  );
  tower.position.set(rt.x, rtY + rt.h / 2 - 0.5, rt.z);
  scene.add(tower);
  const rtBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), new THREE.MeshBasicMaterial({ color: '#ef4444' }));
  rtBeacon.position.set(rt.x, rtY + rt.h, rt.z);
  scene.add(rtBeacon);
  animated.blinkLights.push(rtBeacon);

  // ---------- 16. SAFE ZONE STORM WALL ----------
  const stormGeo = new THREE.CylinderGeometry(1, 1, 95, 64, 1, true);
  const stormMat = new THREE.MeshBasicMaterial({
    color: '#ef4444',
    transparent: true,
    opacity: 0.24,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const stormWall = new THREE.Mesh(stormGeo, stormMat);
  stormWall.position.y = 40;
  stormWall.visible = false;
  scene.add(stormWall);

  // Glowing ground ring showing next safe zone
  const nextRingGeo = new THREE.RingGeometry(0.985, 1.0, 64);
  nextRingGeo.rotateX(-Math.PI / 2);
  const nextRing = new THREE.Mesh(
    nextRingGeo,
    new THREE.MeshBasicMaterial({ color: '#fde047', transparent: true, opacity: 0.65, side: THREE.DoubleSide })
  );
  nextRing.position.y = 0.65;
  nextRing.visible = false;
  scene.add(nextRing);

  // ---------- 17. AIRDROP PLANE & SUPPLY CRATE ----------
  const planeGroup = new THREE.Group();
  const fus = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 0.9, 11, 10), new THREE.MeshStandardMaterial({ color: '#475569', metalness: 0.5 }));
  fus.rotation.z = Math.PI / 2;
  const wing = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.25, 15), new THREE.MeshStandardMaterial({ color: '#64748b', metalness: 0.45 }));
  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.8, 2.4, 0.25), new THREE.MeshStandardMaterial({ color: '#d97706' }));
  tail.position.set(-4.6, 1.4, 0);
  planeGroup.add(fus, wing, tail);
  planeGroup.visible = false;
  scene.add(planeGroup);

  const crateGroup = new THREE.Group();
  const crateBox = new THREE.Mesh(
    new THREE.BoxGeometry(1.6, 1.4, 1.6),
    new THREE.MeshStandardMaterial({ color: '#d97706', roughness: 0.45, metalness: 0.25 })
  );
  crateBox.position.y = 0.7;
  crateBox.castShadow = true;
  const flare = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.75, 42, 10, 1, true),
    new THREE.MeshBasicMaterial({ color: '#ef4444', transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false })
  );
  flare.position.y = 21;
  crateGroup.add(crateBox, flare);
  crateGroup.visible = false;
  scene.add(crateGroup);

  return {
    update(timeSec, zone, airdrop) {
      skyUniforms.uTime.value = timeSec;
      oceanUniforms.uTime.value = timeSec;

      // Gentle breeze sway on palm crowns
      for (let i = 0; i < animated.swayTrees.length; i++) {
        const s = animated.swayTrees[i];
        s.obj.rotation.z = Math.sin(timeSec * 0.9 + s.phase) * 0.045;
      }
      // Bobbing boats
      for (let i = 0; i < animated.boats.length; i++) {
        const b = animated.boats[i];
        b.obj.position.y = b.baseY + Math.sin(timeSec * 1.4 + b.phase) * 0.12;
        b.obj.rotation.z = Math.sin(timeSec * 1.1 + b.phase) * 0.04;
      }
      // Blinking aircraft beacons
      const blinkOn = Math.sin(timeSec * 4.2) > 0.2;
      for (let i = 0; i < animated.blinkLights.length; i++) {
        animated.blinkLights[i].visible = blinkOn;
      }

      // Safe zone wall
      if (zone && zone.r > 0) {
        stormWall.visible = true;
        stormWall.position.set(zone.cx, 40, zone.cz);
        stormWall.scale.set(zone.r, 1, zone.r);
        stormMat.opacity = 0.2 + Math.sin(timeSec * 3.0) * 0.04;

        nextRing.visible = zone.tr > 1;
        nextRing.position.set(zone.tcx, 0.75, zone.tcz);
        nextRing.scale.set(zone.tr, zone.tr, 1);
      } else {
        stormWall.visible = false;
        nextRing.visible = false;
      }

      // Airdrop plane & crate
      if (airdrop && !airdrop.lo) {
        planeGroup.visible = airdrop.px < 230;
        planeGroup.position.set(airdrop.px, 76, airdrop.pz);
        crateGroup.visible = true;
        crateGroup.position.set(airdrop.x, airdrop.y, airdrop.z);
        flare.visible = true;
        flare.material.opacity = 0.16 + Math.sin(timeSec * 5) * 0.05;
      } else {
        planeGroup.visible = false;
        crateGroup.visible = false;
      }
    },
  };
}
