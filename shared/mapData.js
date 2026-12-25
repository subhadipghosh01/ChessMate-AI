import { GAME_CONFIG } from './constants.js';

/**
 * Deterministic seeded PRNG so client and server generate identical world layouts.
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Smooth coastal island height function used identically by server physics and client terrain mesh.
 * - Flat urban plateau in the center (-95..95) so roads and buildings sit perfectly flush
 * - Gentle golden hillside rise along the north (-z) edge
 * - Sandy beach slope down to ocean on the south (+z) edge and circular outer coastline
 */
export function getTerrainHeight(x, z) {
  // Subtle organic coastline warp
  const angle = Math.atan2(z, x);
  const coastWarp =
    Math.sin(angle * 3.0 + 0.6) * 8 +
    Math.cos(angle * 5.0 - 0.8) * 4.5;
  const dist = Math.hypot(x, z);
  const shoreStart = 128 + coastWarp;
  const shoreEnd = 166 + coastWarp;

  // Flat downtown urban core around center
  const coreDist = Math.max(Math.abs(x) - 86, Math.abs(z) - 82, 0);
  const hillsAllowed = smoothstep(4, 28, coreDist);

  // North hillside (Vinewood Hills feel)
  const northBias = smoothstep(-76, -132, z);
  const ridgeWave =
    Math.sin(x * 0.032 + 0.4) * 3.6 +
    Math.cos(x * 0.068 - z * 0.025) * 1.9 +
    Math.sin((x + z) * 0.045) * 1.2;
  const northHill = northBias * (7.5 + Math.max(0, ridgeWave)) * hillsAllowed;

  // Minor rolling coast mounds outside roads
  const gentleRoll =
    (Math.sin(x * 0.04) * Math.cos(z * 0.04) * 1.1) * hillsAllowed * (1 - northBias * 0.4);

  // Smooth beach slope on south (+z)
  const southBeach = smoothstep(78, 128, z);

  let h = 0.0 + northHill + gentleRoll - southBeach * 1.35;

  // Outer island shoreline drop into ocean
  if (dist > shoreStart) {
    const drop = smoothstep(shoreStart, shoreEnd, dist);
    h = h * (1 - drop) + (-4.8) * drop;
  }

  return h;
}

export function isWater(x, z) {
  return getTerrainHeight(x, z) < GAME_CONFIG.WATER_LEVEL + 0.12;
}

export function getSurfaceType(x, z, roads) {
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (x >= r.x - r.w / 2 && x <= r.x + r.w / 2 && z >= r.z - r.l / 2 && z <= r.z + r.l / 2) {
      return 'asphalt';
    }
  }
  const h = getTerrainHeight(x, z);
  if (z > 82 || h < 0.15) return 'sand';
  return 'grass';
}

/**
 * Generates the entire Solaris Bay coastal island deterministically.
 */
function buildMap() {
  const rand = mulberry32(20261225);

  // District labels for minimap & callouts
  const districts = [
    { name: 'DOWNTOWN PLAZA', x: 0, z: -12 },
    { name: 'VINEWOOD STRIP', x: -64, z: -10 },
    { name: 'INDUSTRIAL YARD', x: 64, z: -6 },
    { name: 'SOLARIS MARINA', x: 0, z: 96 },
    { name: 'HILLSIDE ESTATES', x: 0, z: -86 },
  ];

  // Main road network (wide boulevards + sidewalks, crisp grid with coastal avenue)
  // Axis-aligned segments: w = width along X, l = length along Z
  const roads = [
    // Main North-South Central Avenue
    { id: 'r_ns_c', x: 0, z: 0, w: 14, l: 176, axis: 'z', lanes: 4, hasMedian: true },
    // West Strip Avenue
    { id: 'r_ns_w', x: -56, z: -6, w: 11, l: 158, axis: 'z', lanes: 2 },
    // East Industrial Avenue
    { id: 'r_ns_e', x: 56, z: -6, w: 11, l: 158, axis: 'z', lanes: 2 },
    // North Hillside Boulevard
    { id: 'r_ew_n', x: 0, z: -56, w: 162, l: 11, axis: 'x', lanes: 2 },
    // Central Sunset Boulevard (4-lane hero road!)
    { id: 'r_ew_c', x: 0, z: 12, w: 174, l: 14, axis: 'x', lanes: 4, hasMedian: true },
    // South Beachfront Drive
    { id: 'r_ew_s', x: 0, z: 72, w: 164, l: 12, axis: 'x', lanes: 2 },
  ];

  // Crosswalk locations at intersections
  const crosswalks = [
    { x: 0, z: 12 },
    { x: 0, z: -56 },
    { x: 0, z: 72 },
    { x: -56, z: 12 },
    { x: 56, z: 12 },
    { x: -56, z: -56 },
    { x: 56, z: -56 },
    { x: -56, z: 72 },
    { x: 56, z: 72 },
  ];

  // Buildings carefully positioned inside city blocks (never touching roads!)
  // Every building supports crisp visual architecture AND exact AABB collision
  const buildings = [
    // --- DOWNTOWN PLAZA (NW block: x in [-47,-10], z in [-47, 2]) ---
    { id: 'b_dt_1', x: -24, z: -26, w: 16, d: 18, h: 30, style: 'tower', color: '#8fa4b8', trim: '#e2e8f0', roof: '#475569' },
    { id: 'b_dt_2', x: -40, z: -12, w: 12, d: 14, h: 16, style: 'tower', color: '#a8b5c2', trim: '#d6d3d1', roof: '#52525b' },
    { id: 'b_dt_3', x: -38, z: -36, w: 13, d: 12, h: 12, style: 'stucco', color: '#eadbc8', trim: '#c27b56', roof: '#6b7280' },

    // --- DOWNTOWN PLAZA (NE block: x in [10,47], z in [-47, 2]) ---
    { id: 'b_dt_4', x: 26, z: -28, w: 18, d: 16, h: 38, style: 'tower', color: '#7b93ab', trim: '#f8fafc', roof: '#334155' },
    { id: 'b_dt_5', x: 40, z: -10, w: 12, d: 16, h: 20, style: 'tower', color: '#9ca9b8', trim: '#e5e7eb', roof: '#4b5563' },
    { id: 'b_dt_6', x: 18, z: -9, w: 10, d: 10, h: 8.5, style: 'stucco', color: '#f3e5d0', trim: '#b45309', roof: '#78716c' },

    // --- DOWNTOWN SOUTH-WEST (x in [-47,-10], z in [23, 62]) ---
    { id: 'b_sw_1', x: -24, z: 36, w: 16, d: 14, h: 11, style: 'stucco', color: '#e6cfc0', trim: '#0f766e', roof: '#71717a' },
    { id: 'b_sw_2', x: -41, z: 48, w: 12, d: 16, h: 15, style: 'stucco', color: '#f0dfcc', trim: '#c2410c', roof: '#57534e' },
    // Gas station shop & canopy!
    { id: 'b_gas_shop', x: -20, z: 55, w: 10, d: 6.5, h: 4.5, style: 'stucco', color: '#f4f4f5', trim: '#dc2626', roof: '#3f3f46' },

    // --- DOWNTOWN SOUTH-EAST (x in [10,47], z in [23, 62]) ---
    { id: 'b_se_1', x: 26, z: 35, w: 18, d: 13, h: 14, style: 'stucco', color: '#dfd6c7', trim: '#1d4ed8', roof: '#52525b' },
    { id: 'b_se_2', x: 41, z: 52, w: 12, d: 12, h: 10, style: 'stucco', color: '#e7d5c2', trim: '#b91c1c', roof: '#57534e' },
    { id: 'b_se_3', x: 19, z: 54, w: 11, d: 9, h: 22, style: 'tower', color: '#94a3b8', trim: '#f1f5f9', roof: '#334155' },

    // --- VINEWOOD STRIP (west of x=-62) ---
    { id: 'b_vw_1', x: -78, z: -36, w: 14, d: 16, h: 12, style: 'stucco', color: '#f2c8b4', trim: '#f8fafc', roof: '#9a3412' },
    { id: 'b_vw_2', x: -78, z: -12, w: 15, d: 14, h: 9.5, style: 'stucco', color: '#d6e3dc', trim: '#0f766e', roof: '#64748b' },
    { id: 'b_vw_3', x: -78, z: 34, w: 16, d: 14, h: 11, style: 'stucco', color: '#f5e1c3', trim: '#d97706', roof: '#78716c' },
    { id: 'b_vw_4', x: -79, z: 56, w: 13, d: 12, h: 8, style: 'stucco', color: '#d6d3e8', trim: '#475569', roof: '#52525b' },
    { id: 'b_vw_5', x: -96, z: 2, w: 12, d: 18, h: 14, style: 'stucco', color: '#edd9c0', trim: '#a16207', roof: '#6b7280' },

    // --- INDUSTRIAL YARD (east of x=62) ---
    { id: 'b_ind_1', x: 78, z: -32, w: 18, d: 22, h: 9.5, style: 'warehouse', color: '#8b959e', trim: '#b45309', roof: '#475569' },
    { id: 'b_ind_2', x: 80, z: -2, w: 16, d: 18, h: 8.5, style: 'warehouse', color: '#7c8791', trim: '#1e40af', roof: '#3f3f46' },
    { id: 'b_ind_3', x: 79, z: 38, w: 19, d: 16, h: 9.0, style: 'warehouse', color: '#9ca3af', trim: '#dc2626', roof: '#52525b' },
    { id: 'b_ind_4', x: 96, z: 56, w: 14, d: 13, h: 7.5, style: 'warehouse', color: '#8d9699', trim: '#ca8a04', roof: '#44403c' },

    // --- HILLSIDE ESTATES (north of z=-62) ---
    { id: 'b_hl_1', x: -34, z: -76, w: 16, d: 11, h: 7.5, style: 'villa', color: '#f5f0e8', trim: '#334155', roof: '#292524' },
    { id: 'b_hl_2', x: 24, z: -78, w: 18, d: 12, h: 8.2, style: 'villa', color: '#f8fafc', trim: '#475569', roof: '#334155' },
    { id: 'b_hl_3', x: -64, z: -80, w: 13, d: 10, h: 6.8, style: 'villa', color: '#ede4d8', trim: '#78350f', roof: '#44403c' },
    { id: 'b_hl_4', x: 64, z: -78, w: 14, d: 11, h: 7.2, style: 'villa', color: '#f1ece4', trim: '#1e293b', roof: '#374151' },

    // --- MARINA / BEACHFRONT (south of z=78) ---
    { id: 'b_mr_1', x: -46, z: 92, w: 12, d: 10, h: 6.5, style: 'stucco', color: '#fef3c7', trim: '#0284c7', roof: '#78716c' },
    { id: 'b_mr_2', x: 46, z: 92, w: 13, d: 10, h: 6.8, style: 'stucco', color: '#e0f2fe', trim: '#f97316', roof: '#64748b' },
    { id: 'b_lg_1', x: -19, z: 106, w: 4.4, d: 4.4, h: 6.2, style: 'lifeguard', color: '#f8fafc', trim: '#dc2626', roof: '#0284c7' },
  ];

  // Decorative/tactical structures that have specific colliders (gas canopy, shipping containers, barriers)
  const containers = [
    { id: 'c_1', x: 68, z: 18, w: 2.8, d: 7.2, h: 2.9, rot: 0, color: '#b91c1c' },
    { id: 'c_2', x: 72.5, z: 18, w: 2.8, d: 7.2, h: 2.9, rot: 0, color: '#1d4ed8' },
    { id: 'c_3', x: 84, z: 22, w: 7.2, d: 2.8, h: 2.9, rot: Math.PI / 2, color: '#3f6212' },
    { id: 'c_4', x: 94, z: 16, w: 2.8, d: 7.2, h: 2.9, rot: 0, color: '#c2410c' },
    { id: 'c_5', x: 96, z: -26, w: 2.8, d: 7.2, h: 2.9, rot: 0, color: '#0e7490' },
    { id: 'c_6', x: 99.5, z: -26, w: 2.8, d: 7.2, h: 5.8, rot: 0, color: '#991b1b' }, // stacked container!
    { id: 'c_7', x: 68, z: -50, w: 7.2, d: 2.8, h: 2.9, rot: Math.PI / 2, color: '#b45309' },
    { id: 'c_8', x: 95, z: 38, w: 2.8, d: 7.2, h: 2.9, rot: 0, color: '#1e3a8a' },
    { id: 'c_9', x: -8, z: 98, w: 4.5, d: 2.2, h: 1.6, rot: Math.PI / 2, color: '#92400e' }, // pier cargo crate cluster
    { id: 'c_10', x: 11, z: 96, w: 3.4, d: 2.2, h: 1.5, rot: Math.PI / 2, color: '#1e40af' },
  ];

  // Parked vehicles acting as authentic GTA urban cover
  const vehicles = [
    { id: 'v_1', x: -12, z: 6, rot: 0, type: 'coupe', color: '#dc2626' },
    { id: 'v_2', x: 15, z: 17.5, rot: Math.PI, type: 'suv', color: '#1e293b' },
    { id: 'v_3', x: -4.2, z: -22, rot: Math.PI / 2, type: 'pickup', color: '#f59e0b' },
    { id: 'v_4', x: 4.4, z: -40, rot: -Math.PI / 2, type: 'coupe', color: '#f8fafc' },
    { id: 'v_5', x: -34, z: 17.5, rot: Math.PI, type: 'van', color: '#e2e8f0' },
    { id: 'v_6', x: 36, z: 6.5, rot: 0, type: 'coupe', color: '#0284c7' },
    { id: 'v_7', x: -60.2, z: 26, rot: Math.PI / 2, type: 'suv', color: '#475569' },
    { id: 'v_8', x: -51.8, z: -26, rot: -Math.PI / 2, type: 'coupe', color: '#eab308' },
    { id: 'v_9', x: 52.0, z: -18, rot: Math.PI / 2, type: 'pickup', color: '#166534' },
    { id: 'v_10', x: 60.2, z: 46, rot: -Math.PI / 2, type: 'van', color: '#cbd5e1' },
    { id: 'v_11', x: -24, z: 68, rot: 0, type: 'suv', color: '#7f1d1d' },
    { id: 'v_12', x: 26, z: 76.5, rot: Math.PI, type: 'coupe', color: '#10b981' },
    { id: 'v_13', x: -16, z: -52.2, rot: 0, type: 'pickup', color: '#334155' },
    { id: 'v_14', x: 34, z: -60.2, rot: Math.PI, type: 'suv', color: '#f5f5f4' },
    { id: 'v_15', x: -3, z: 44, rot: Math.PI / 2, type: 'coupe', color: '#f97316' },
    { id: 'v_16', x: 4, z: 60, rot: -Math.PI / 2, type: 'suv', color: '#27272a' },
    { id: 'v_17', x: -20, z: 47, rot: 0, type: 'coupe', color: '#3b82f6' }, // parked at gas station
    { id: 'v_18', x: 74, z: 28, rot: 0, type: 'van', color: '#94a3b8' },
  ];

  // Concrete jersey barriers for street gunfights
  const barriers = [
    { x: -12, z: 12, w: 0.9, d: 3.6, h: 1.1 },
    { x: 12, z: 12, w: 0.9, d: 3.6, h: 1.1 },
    { x: 0, z: 29, w: 3.8, d: 0.9, h: 1.1 },
    { x: 0, z: -12, w: 3.8, d: 0.9, h: 1.1 },
    { x: 0, z: -36, w: 3.8, d: 0.9, h: 1.1 },
    { x: -30, z: 12, w: 0.9, d: 3.6, h: 1.1 },
    { x: 30, z: 12, w: 0.9, d: 3.6, h: 1.1 },
    { x: -56, z: 40, w: 3.6, d: 0.9, h: 1.1 },
    { x: 56, z: 28, w: 3.6, d: 0.9, h: 1.1 },
    { x: -32, z: 72, w: 0.9, d: 3.6, h: 1.1 },
    { x: 32, z: 72, w: 0.9, d: 3.6, h: 1.1 },
    { x: -12, z: 86, w: 4.0, d: 0.9, h: 1.05 },
    { x: 12, z: 86, w: 4.0, d: 0.9, h: 1.05 },
  ];

  // Streetlights along major boulevards
  const streetlights = [];
  for (let z = -70; z <= 68; z += 22) {
    if (Math.abs(z - 12) < 9 || Math.abs(z + 56) < 8) continue;
    streetlights.push({ x: -8.3, z, rot: 0 });
    streetlights.push({ x: 8.3, z, rot: Math.PI });
  }
  for (let x = -72; x <= 72; x += 24) {
    if (Math.abs(x) < 10 || Math.abs(x + 56) < 8 || Math.abs(x - 56) < 8) continue;
    streetlights.push({ x, z: 3.8, rot: -Math.PI / 2 });
    streetlights.push({ x, z: 20.2, rot: Math.PI / 2 });
  }

  // California Palm Trees & Coastal Trees placed around boulevards, beach & hillside
  const trees = [];
  const palmSpots = [
    // Beachfront boulevard palms
    [-68, 82], [-54, 83], [-38, 83], [-24, 83], [-12, 82], [12, 82], [24, 83], [38, 83], [54, 83], [68, 82],
    [-62, 102], [-34, 104], [-8, 102], [22, 103], [38, 104], [62, 98],
    // Central boulevard palms
    [-46, 2], [-32, 2], [-16, 2], [16, 2], [32, 2], [46, 2],
    [-46, 22], [-32, 22], [-16, 22], [16, 22], [32, 22], [46, 22],
    // Downtown plaza corners
    [-11, -24], [11, -24], [-11, 34], [11, 34],
    // Vinewood Strip
    [-65, -48], [-65, -24], [-65, 2], [-65, 26], [-65, 48],
    // Marina pier entrance
    [-8, 92], [8, 92],
  ];
  palmSpots.forEach(([x, z], i) => {
    trees.push({
      x,
      z,
      type: 'palm',
      scale: 0.85 + rand() * 0.42,
      lean: (rand() - 0.5) * 0.16,
      rot: rand() * Math.PI * 2,
      id: `p_${i}`,
    });
  });

  // Hillside cypress & oak groves
  for (let i = 0; i < 65; i++) {
    const angle = rand() * Math.PI * 2;
    const radius = 88 + rand() * 48;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (isWater(x, z)) continue;
    // Skip roads
    if (getSurfaceType(x, z, roads) === 'asphalt') continue;
    // Skip building overlap
    let overlaps = false;
    for (const b of buildings) {
      if (Math.abs(x - b.x) < b.w / 2 + 4 && Math.abs(z - b.z) < b.d / 2 + 4) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;
    if (Math.abs(x) < 12 && z > 82) continue; // keep pier clear

    const isSouth = z > 60;
    trees.push({
      x,
      z,
      type: isSouth ? 'palm' : rand() > 0.4 ? 'oak' : 'cypress',
      scale: 0.8 + rand() * 0.55,
      lean: (rand() - 0.5) * 0.1,
      rot: rand() * Math.PI * 2,
      id: `t_${i}`,
    });
  }

  // Wooden pier extending into the ocean at Marina
  const pier = {
    x: 0,
    z: 120,
    w: 9.5,
    l: 48,
    y: 1.15,
  };

  // Gas station overhead canopy (distinct visual landmark!)
  const gasCanopy = {
    x: -20,
    z: 47,
    w: 15,
    d: 8.5,
    h: 5.2,
  };

  // Billboards (GTA Sunset Blvd feel)
  const billboards = [
    { x: -34, z: 24, rot: 0, text: 'SOLARIS BAY', sub: 'VISIT DOWNTOWN' },
    { x: 34, z: 0, rot: Math.PI, text: 'APEX AUTO', sub: 'VINEWOOD BLVD' },
    { x: 64, z: 68, rot: -Math.PI / 4, text: 'PORT CARGO', sub: 'SECTOR EAST' },
  ];

  // Radio tower landmark on the north hill
  const radioTower = { x: -4, z: -102, h: 36 };

  // Build unified AABB collision list used by BOTH server and client!
  // Each collider: { minX, maxX, minY, maxY, minZ, maxZ, kind, id }
  const colliders = [];

  for (const b of buildings) {
    const baseY = getTerrainHeight(b.x, b.z);
    colliders.push({
      minX: b.x - b.w / 2,
      maxX: b.x + b.w / 2,
      minY: baseY - 2,
      maxY: baseY + b.h,
      minZ: b.z - b.d / 2,
      maxZ: b.z + b.d / 2,
      kind: 'building',
      id: b.id,
    });
  }

  for (const c of containers) {
    const baseY = getTerrainHeight(c.x, c.z);
    const halfX = Math.abs(Math.sin(c.rot)) > 0.5 ? c.d / 2 : c.w / 2;
    const halfZ = Math.abs(Math.sin(c.rot)) > 0.5 ? c.w / 2 : c.d / 2;
    colliders.push({
      minX: c.x - halfX,
      maxX: c.x + halfX,
      minY: baseY - 0.5,
      maxY: baseY + c.h,
      minZ: c.z - halfZ,
      maxZ: c.z + halfZ,
      kind: 'container',
      id: c.id,
    });
  }

  for (const v of vehicles) {
    const baseY = getTerrainHeight(v.x, v.z);
    const isRotated = Math.abs(Math.sin(v.rot)) > 0.5;
    const len = v.type === 'van' ? 5.2 : v.type === 'pickup' ? 4.9 : 4.4;
    const wid = v.type === 'van' ? 2.15 : 1.98;
    const h = v.type === 'van' ? 2.25 : v.type === 'suv' ? 1.85 : v.type === 'pickup' ? 1.78 : 1.42;
    const hx = (isRotated ? wid : len) / 2;
    const hz = (isRotated ? len : wid) / 2;
    colliders.push({
      minX: v.x - hx,
      maxX: v.x + hx,
      minY: baseY - 0.5,
      maxY: baseY + h,
      minZ: v.z - hz,
      maxZ: v.z + hz,
      kind: 'vehicle',
      id: v.id,
    });
  }

  for (let i = 0; i < barriers.length; i++) {
    const br = barriers[i];
    const baseY = getTerrainHeight(br.x, br.z);
    colliders.push({
      minX: br.x - br.w / 2,
      maxX: br.x + br.w / 2,
      minY: baseY - 0.5,
      maxY: baseY + br.h,
      minZ: br.z - br.d / 2,
      maxZ: br.z + br.d / 2,
      kind: 'barrier',
      id: `br_${i}`,
    });
  }

  // Player spawn zones distributed cleanly around the island
  const spawnPoints = [
    { x: -30, z: 22 },
    { x: 30, z: 22 },
    { x: -12, z: -42 },
    { x: 14, z: -42 },
    { x: -64, z: -26 },
    { x: -64, z: 42 },
    { x: 64, z: -22 },
    { x: 64, z: 48 },
    { x: -36, z: 86 },
    { x: 36, z: 86 },
    { x: -42, z: -68 },
    { x: 42, z: -68 },
    { x: 0, z: 88 },
    { x: -12, z: 2 },
    { x: 12, z: 28 },
    { x: 86, z: 10 },
  ];

  // Rich loot spawn anchors around buildings, alleys, marina, gas station, industrial yard
  const lootSpawns = [
    // Downtown Central
    { x: -13, z: -22 }, { x: -12, z: -4 }, { x: 13, z: -20 }, { x: 12, z: -4 },
    { x: -30, z: -12 }, { x: 30, z: -14 }, { x: -24, z: 26 }, { x: 24, z: 26 },
    { x: -12, z: 40 }, { x: 12, z: 42 }, { x: -32, z: 50 }, { x: 32, z: 48 },
    // Gas station hotspot
    { x: -20, z: 43 }, { x: -14, z: 50 },
    // Vinewood Strip
    { x: -66, z: -36 }, { x: -66, z: -12 }, { x: -66, z: 34 }, { x: -66, z: 54 },
    { x: -88, z: -8 }, { x: -88, z: 18 }, { x: -48, z: -28 },
    // Industrial Yard hotspot
    { x: 64, z: -32 }, { x: 64, z: -4 }, { x: 76, z: 14 }, { x: 88, z: 18 },
    { x: 66, z: 38 }, { x: 90, z: 34 }, { x: 88, z: -18 }, { x: 92, z: -38 },
    // Hillside Estates
    { x: -34, z: -68 }, { x: 24, z: -68 }, { x: -58, z: -70 }, { x: 58, z: -68 },
    { x: 0, z: -88 }, { x: -18, z: -82 }, { x: 18, z: -82 },
    // Marina & Pier
    { x: -46, z: 83 }, { x: 46, z: 83 }, { x: -24, z: 98 }, { x: 22, z: 96 },
    { x: 0, z: 112 }, { x: 0, z: 132 },
  ];

  return {
    districts,
    roads,
    crosswalks,
    buildings,
    containers,
    vehicles,
    barriers,
    streetlights,
    trees,
    pier,
    gasCanopy,
    billboards,
    radioTower,
    colliders,
    spawnPoints,
    lootSpawns,
  };
}

export const MAP_DATA = buildMap();

/**
 * Resolves horizontal circle-vs-AABB collision + island bounds.
 * Returns adjusted { x, z }.
 */
export function resolvePlayerCollision(x, y, z, radius = GAME_CONFIG.PLAYER_RADIUS) {
  let nx = x;
  let nz = z;
  const maxCoord = GAME_CONFIG.HALF_MAP - 32;
  nx = clamp(nx, -maxCoord, maxCoord);
  nz = clamp(nz, -maxCoord, maxCoord);

  // Keep player on land (or pier!)
  const onPier =
    Math.abs(nx - MAP_DATA.pier.x) < MAP_DATA.pier.w / 2 - 0.3 &&
    nz >= MAP_DATA.pier.z - MAP_DATA.pier.l / 2 &&
    nz <= MAP_DATA.pier.z + MAP_DATA.pier.l / 2;

  if (!onPier && isWater(nx, nz)) {
    const angle = Math.atan2(nz, nx);
    // Push gently back toward shore
    for (let step = 0; step < 8; step++) {
      nx -= Math.cos(angle) * 0.8;
      nz -= Math.sin(angle) * 0.8;
      if (!isWater(nx, nz)) break;
    }
  }

  for (let i = 0; i < MAP_DATA.colliders.length; i++) {
    const c = MAP_DATA.colliders[i];
    if (y + GAME_CONFIG.PLAYER_HEIGHT < c.minY || y > c.maxY - 0.2) continue;
    const closestX = clamp(nx, c.minX, c.maxX);
    const closestZ = clamp(nz, c.minZ, c.maxZ);
    const dx = nx - closestX;
    const dz = nz - closestZ;
    const distSq = dx * dx + dz * dz;
    if (distSq < radius * radius) {
      if (distSq > 0.00001) {
        const dist = Math.sqrt(distSq);
        const push = radius - dist;
        nx += (dx / dist) * push;
        nz += (dz / dist) * push;
      } else {
        // Inside AABB: push out along nearest edge
        const left = Math.abs(nx - c.minX);
        const right = Math.abs(c.maxX - nx);
        const top = Math.abs(nz - c.minZ);
        const bottom = Math.abs(c.maxZ - nz);
        const m = Math.min(left, right, top, bottom);
        if (m === left) nx = c.minX - radius;
        else if (m === right) nx = c.maxX + radius;
        else if (m === top) nz = c.minZ - radius;
        else nz = c.maxZ + radius;
      }
    }
  }

  return { x: nx, z: nz };
}

/**
 * Returns walkable ground height under (x, z), including wooden pier deck.
 */
export function getGroundHeight(x, z) {
  const onPier =
    Math.abs(x - MAP_DATA.pier.x) < MAP_DATA.pier.w / 2 &&
    z >= MAP_DATA.pier.z - MAP_DATA.pier.l / 2 &&
    z <= MAP_DATA.pier.z + MAP_DATA.pier.l / 2;
  const terrainY = getTerrainHeight(x, z);
  if (onPier) {
    return Math.max(terrainY, MAP_DATA.pier.y);
  }
  return terrainY;
}

/**
 * Slab-method ray vs AABB intersection. Returns distance t >= 0 or null.
 */
export function rayIntersectAABB(ox, oy, oz, dx, dy, dz, box, maxDist) {
  let tmin = 0;
  let tmax = maxDist;

  if (Math.abs(dx) < 1e-8) {
    if (ox < box.minX || ox > box.maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (box.minX - ox) * inv;
    let t2 = (box.maxX - ox) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(dy) < 1e-8) {
    if (oy < box.minY || oy > box.maxY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (box.minY - oy) * inv;
    let t2 = (box.maxY - oy) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(dz) < 1e-8) {
    if (oz < box.minZ || oz > box.maxZ) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (box.minZ - oz) * inv;
    let t2 = (box.maxZ - oz) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  return tmin >= 0 && tmin <= maxDist ? tmin : null;
}

/**
 * Casts a ray against world colliders (buildings, containers, vehicles, barriers).
 */
export function raycastWorld(ox, oy, oz, dx, dy, dz, maxDist = 240) {
  let best = maxDist;
  let hitBox = null;
  for (let i = 0; i < MAP_DATA.colliders.length; i++) {
    const box = MAP_DATA.colliders[i];
    const t = rayIntersectAABB(ox, oy, oz, dx, dy, dz, box, best);
    if (t !== null && t < best) {
      best = t;
      hitBox = box;
    }
  }
  return { dist: best, hit: hitBox !== null, box: hitBox };
}
