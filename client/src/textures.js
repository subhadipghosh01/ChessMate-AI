import * as THREE from 'three';

function makeCanvas(w = 512, h = 512) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function finalizeTexture(canvas, repeatX = 1, repeatY = 1, isColor = true) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function addNoise(ctx, w, h, alpha = 0.08, dark = true) {
  for (let i = 0; i < (w * h) / 14; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const s = 1 + Math.random() * 2.5;
    const v = dark ? Math.floor(Math.random() * 45) : 180 + Math.floor(Math.random() * 75);
    ctx.fillStyle = `rgba(${v},${v},${v},${Math.random() * alpha})`;
    ctx.fillRect(x, y, s, s);
  }
}

export function createTextureLibrary() {
  const cache = {};

  // ---- ASPHALT ROAD (4-lane boulevard or 2-lane) ----
  cache.road = (axis = 'z', lanes = 4, repeatAlong = 8) => {
    const key = `road_${axis}_${lanes}_${repeatAlong}`;
    if (cache[key]) return cache[key];
    const c = makeCanvas(512, 512);
    const ctx = c.getContext('2d');

    ctx.fillStyle = '#36393e';
    ctx.fillRect(0, 0, 512, 512);
    addNoise(ctx, 512, 512, 0.14, true);
    addNoise(ctx, 512, 512, 0.09, false);

    // Subtle dark tire tracks
    ctx.fillStyle = 'rgba(20,22,25,0.22)';
    const tracks = lanes === 4 ? [82, 132, 186, 222, 290, 326, 380, 430] : [115, 195, 315, 395];
    for (const tx of tracks) {
      ctx.fillRect(tx - 10, 0, 20, 512);
    }

    // Crisp outer white shoulder lines
    ctx.fillStyle = 'rgba(235,232,222,0.82)';
    ctx.fillRect(22, 0, 7, 512);
    ctx.fillRect(483, 0, 7, 512);

    // Center double yellow lines
    ctx.fillStyle = '#eab308';
    ctx.fillRect(245, 0, 7, 512);
    ctx.fillRect(260, 0, 7, 512);

    // Dashed lane dividers for 4-lane boulevard
    if (lanes === 4) {
      ctx.fillStyle = 'rgba(240,238,230,0.78)';
      for (let y = 16; y < 512; y += 96) {
        ctx.fillRect(132, y, 6, 48);
        ctx.fillRect(374, y, 6, 48);
      }
    }

    const tex = finalizeTexture(c, 1, repeatAlong, true);
    if (axis === 'x') {
      tex.center.set(0.5, 0.5);
      tex.rotation = Math.PI / 2;
      tex.repeat.set(repeatAlong, 1);
    }
    cache[key] = tex;
    return tex;
  };

  // ---- INTERSECTION ASPHALT ----
  cache.intersection = (() => {
    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#36393e';
    ctx.fillRect(0, 0, 256, 256);
    addNoise(ctx, 256, 256, 0.14, true);
    addNoise(ctx, 256, 256, 0.07, false);
    // Subtle zebra crosswalk edges
    ctx.fillStyle = 'rgba(242,240,235,0.72)';
    for (let i = 28; i < 228; i += 24) {
      ctx.fillRect(i, 8, 12, 26);
      ctx.fillRect(i, 222, 12, 26);
      ctx.fillRect(8, i, 26, 12);
      ctx.fillRect(222, i, 26, 12);
    }
    return finalizeTexture(c, 1, 1, true);
  })();

  // ---- SIDEWALK CONCRETE ----
  cache.sidewalk = (() => {
    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#b9b2a4';
    ctx.fillRect(0, 0, 256, 256);
    addNoise(ctx, 256, 256, 0.09, true);
    ctx.strokeStyle = 'rgba(72,68,60,0.35)';
    ctx.lineWidth = 3;
    for (let i = 0; i <= 256; i += 64) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 256); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(256, i); ctx.stroke();
    }
    return finalizeTexture(c, 2, 2, true);
  })();

  // ---- GLASS OFFICE TOWER FACADE (GTA Downtown sky reflections!) ----
  cache.towerFacade = (baseColor = '#7d95ab', trimColor = '#e2e8f0') => {
    const key = `tower_${baseColor}_${trimColor}`;
    if (cache[key]) return cache[key];
    const c = makeCanvas(512, 512);
    const ctx = c.getContext('2d');

    ctx.fillStyle = trimColor;
    ctx.fillRect(0, 0, 512, 512);

    const cols = 8;
    const rows = 10;
    const cw = 512 / cols;
    const rh = 512 / rows;

    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const px = col * cw + 5;
        const py = r * rh + 6;
        const w = cw - 10;
        const h = rh - 13;

        // Golden hour glass reflection gradient!
        const g = ctx.createLinearGradient(px, py, px + w, py + h);
        const lit = Math.random();
        if (lit > 0.78) {
          g.addColorStop(0, '#f5d08a');
          g.addColorStop(0.55, '#d49a57');
          g.addColorStop(1, '#584c45');
        } else if (lit > 0.45) {
          g.addColorStop(0, '#9fc4dc');
          g.addColorStop(0.5, baseColor);
          g.addColorStop(1, '#314459');
        } else {
          g.addColorStop(0, '#5a738a');
          g.addColorStop(0.5, '#3b5066');
          g.addColorStop(1, '#1e2c3a');
        }
        ctx.fillStyle = g;
        ctx.fillRect(px, py, w, h);

        // Diagonal sunset specular streak on window
        ctx.fillStyle = 'rgba(255,235,200,0.16)';
        ctx.beginPath();
        ctx.moveTo(px, py + h * 0.4);
        ctx.lineTo(px + w * 0.65, py);
        ctx.lineTo(px + w, py);
        ctx.lineTo(px + w * 0.3, py + h);
        ctx.lineTo(px, py + h);
        ctx.closePath();
        ctx.fill();

        // Dark frame edge
        ctx.strokeStyle = 'rgba(20,28,38,0.55)';
        ctx.lineWidth = 2;
        ctx.strokeRect(px, py, w, h);
      }
      // Subtle floor spandrel line
      ctx.fillStyle = 'rgba(40,48,58,0.28)';
      ctx.fillRect(0, r * rh, 512, 4);
    }

    const tex = finalizeTexture(c, 1, 1, true);
    cache[key] = tex;
    return tex;
  };

  // ---- STUCCO COMMERCIAL / VINEWOOD FACADE ----
  cache.stuccoFacade = (baseColor = '#eadbc8', trimColor = '#c27b56') => {
    const key = `stucco_${baseColor}_${trimColor}`;
    if (cache[key]) return cache[key];
    const c = makeCanvas(512, 512);
    const ctx = c.getContext('2d');

    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, 512, 512);
    addNoise(ctx, 512, 512, 0.06, true);

    // Cornice band near top & mid trim
    ctx.fillStyle = trimColor;
    ctx.fillRect(0, 0, 512, 22);
    ctx.fillRect(0, 326, 512, 16);

    // Upper floor windows
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        const x = 28 + col * 124;
        const y = 52 + row * 128;
        ctx.fillStyle = 'rgba(30,26,22,0.18)';
        ctx.fillRect(x - 4, y - 4, 78, 92);
        const g = ctx.createLinearGradient(x, y, x, y + 84);
        g.addColorStop(0, Math.random() > 0.6 ? '#eab87d' : '#6c8ea8');
        g.addColorStop(1, '#263340');
        ctx.fillStyle = g;
        ctx.fillRect(x, y, 70, 84);
        // Window crossbars
        ctx.fillStyle = '#f8f4ec';
        ctx.fillRect(x + 33, y, 4, 84);
        ctx.fillRect(x, y + 40, 70, 4);
        // Sill
        ctx.fillStyle = trimColor;
        ctx.fillRect(x - 6, y + 82, 82, 9);
      }
    }

    // Ground floor retail glass & awning strip
    ctx.fillStyle = '#2d3540';
    ctx.fillRect(24, 376, 198, 136);
    ctx.fillRect(290, 376, 198, 136);
    // Warm shop interior glow
    ctx.fillStyle = 'rgba(255,205,130,0.22)';
    ctx.fillRect(32, 386, 182, 120);
    ctx.fillRect(298, 386, 182, 120);
    // Entrance door
    ctx.fillStyle = '#3f2e22';
    ctx.fillRect(234, 396, 44, 116);
    // Striped storefront awning
    ctx.fillStyle = trimColor;
    ctx.fillRect(14, 344, 484, 34);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    for (let x = 14; x < 498; x += 34) {
      ctx.fillRect(x, 344, 14, 34);
    }

    const tex = finalizeTexture(c, 1, 1, true);
    cache[key] = tex;
    return tex;
  };

  // ---- INDUSTRIAL CORRUGATED WAREHOUSE ----
  cache.warehouseFacade = (baseColor = '#8b959e', trimColor = '#b45309') => {
    const key = `wh_${baseColor}_${trimColor}`;
    if (cache[key]) return cache[key];
    const c = makeCanvas(512, 512);
    const ctx = c.getContext('2d');
    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, 512, 512);

    // Corrugated vertical ribs
    for (let x = 0; x < 512; x += 16) {
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(x, 0, 6, 512);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x + 8, 0, 4, 512);
    }
    addNoise(ctx, 512, 512, 0.08, true);

    // Accent safety stripe
    ctx.fillStyle = trimColor;
    ctx.fillRect(0, 148, 512, 22);

    // High clerestory windows
    ctx.fillStyle = '#334155';
    for (let x = 28; x < 480; x += 92) {
      ctx.fillRect(x, 56, 68, 48);
    }
    // Roll-up steel cargo door
    ctx.fillStyle = '#475569';
    ctx.fillRect(156, 250, 200, 262);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    for (let y = 264; y < 512; y += 22) {
      ctx.fillRect(156, y, 200, 4);
    }

    const tex = finalizeTexture(c, 1, 1, true);
    cache[key] = tex;
    return tex;
  };

  // ---- MODERN HILLSIDE VILLA ----
  cache.villaFacade = (baseColor = '#f5f0e8', trimColor = '#334155') => {
    const key = `villa_${baseColor}_${trimColor}`;
    if (cache[key]) return cache[key];
    const c = makeCanvas(512, 512);
    const ctx = c.getContext('2d');
    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, 512, 512);
    addNoise(ctx, 512, 512, 0.035, true);

    // Floor slab band
    ctx.fillStyle = trimColor;
    ctx.fillRect(0, 240, 512, 18);
    // Warm cedar accent siding
    ctx.fillStyle = '#9a6b44';
    ctx.fillRect(0, 258, 128, 254);

    // Large panoramic sliding glass walls
    const drawGlass = (x, y, w, h) => {
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      g.addColorStop(0, '#9ac0d8');
      g.addColorStop(0.5, '#466178');
      g.addColorStop(1, '#263442');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = 6;
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,215,150,0.18)';
      ctx.fillRect(x + 8, y + h - 42, w - 16, 36);
    };
    drawGlass(44, 52, 210, 165);
    drawGlass(290, 52, 178, 165);
    drawGlass(164, 290, 300, 200);

    const tex = finalizeTexture(c, 1, 1, true);
    cache[key] = tex;
    return tex;
  };

  // ---- WOOD PIER PLANKS ----
  cache.woodPier = (() => {
    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#8b6f50';
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 32) {
      const shade = (Math.random() - 0.5) * 20;
      ctx.fillStyle = `rgb(${135 + shade},${106 + shade},${76 + shade})`;
      ctx.fillRect(0, y + 2, 256, 28);
      ctx.fillStyle = 'rgba(42,30,18,0.45)';
      ctx.fillRect(0, y, 256, 3);
    }
    addNoise(ctx, 256, 256, 0.08, true);
    return finalizeTexture(c, 2, 10, true);
  })();

  // ---- BILLBOARD SIGN ----
  cache.billboard = (title, subtitle) => {
    const c = makeCanvas(512, 256);
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 512, 256);
    g.addColorStop(0, '#1e293b');
    g.addColorStop(0.55, '#c2410c');
    g.addColorStop(1, '#f59e0b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 6;
    ctx.strokeRect(14, 14, 484, 228);

    ctx.fillStyle = '#fffaf0';
    ctx.font = '900 66px "Barlow Condensed", Impact, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(title, 256, 128);
    ctx.fillStyle = '#fef08a';
    ctx.font = '700 26px Inter, sans-serif';
    ctx.fillText(subtitle, 256, 178);
    return finalizeTexture(c, 1, 1, true);
  };

  // ---- SHIPPING CONTAINER ----
  cache.container = (hex) => {
    const key = `cnt_${hex}`;
    if (cache[key]) return cache[key];
    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d');
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, 256, 256);
    for (let x = 0; x < 256; x += 16) {
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(x, 0, 5, 256);
      ctx.fillStyle = 'rgba(255,255,255,0.09)';
      ctx.fillRect(x + 6, 0, 4, 256);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 246, 246);
    addNoise(ctx, 256, 256, 0.08, true);
    const tex = finalizeTexture(c, 1, 1, true);
    cache[key] = tex;
    return tex;
  };

  // ---- TERRAIN DETAIL GRAIN ----
  cache.terrainGrain = (() => {
    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 256, 256);
    addNoise(ctx, 256, 256, 0.14, true);
    addNoise(ctx, 256, 256, 0.08, false);
    return finalizeTexture(c, 34, 34, true);
  })();

  return cache;
}
