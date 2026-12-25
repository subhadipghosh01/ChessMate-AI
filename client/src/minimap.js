import { MAP_DATA } from '@shared/mapData.js';
import { GAME_CONFIG } from '@shared/constants.js';

export function renderMinimap(canvas, state, localPlayer, recentShots = [], isFullMap = false) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const half = GAME_CONFIG.HALF_MAP - 32;

  ctx.clearRect(0, 0, w, h);

  // Ocean backdrop
  ctx.fillStyle = '#0e4157';
  ctx.fillRect(0, 0, w, h);

  const scale = isFullMap ? w / (half * 2.15) : w / 160;
  const centerX = isFullMap ? 0 : (localPlayer?.x || 0);
  const centerZ = isFullMap ? 0 : (localPlayer?.z || 0);

  function toPx(wx, wz) {
    return [
      w / 2 + (wx - centerX) * scale,
      h / 2 + (wz - centerZ) * scale,
    ];
  }

  // Island land disc
  ctx.save();
  ctx.fillStyle = '#3d5234';
  ctx.beginPath();
  const [ix, iy] = toPx(0, 0);
  ctx.arc(ix, iy, 134 * scale, 0, Math.PI * 2);
  ctx.fill();

  // Sand beach strip
  ctx.strokeStyle = '#cbb98d';
  ctx.lineWidth = Math.max(4, 14 * scale);
  ctx.stroke();

  // Roads
  ctx.fillStyle = '#2e3338';
  for (const r of MAP_DATA.roads) {
    const [rx, rz] = toPx(r.x - r.w / 2, r.z - r.l / 2);
    ctx.fillRect(rx, rz, r.w * scale, r.l * scale);
  }

  // Wooden pier
  const [px, pz] = toPx(MAP_DATA.pier.x - MAP_DATA.pier.w / 2, MAP_DATA.pier.z - MAP_DATA.pier.l / 2);
  ctx.fillStyle = '#8b6f50';
  ctx.fillRect(px, pz, MAP_DATA.pier.w * scale, MAP_DATA.pier.l * scale);

  // Buildings
  for (const b of MAP_DATA.buildings) {
    const [bx, bz] = toPx(b.x - b.w / 2, b.z - b.d / 2);
    ctx.fillStyle = b.style === 'tower' ? '#cbd5e1' : b.style === 'warehouse' ? '#94a3b8' : '#b8a895';
    ctx.fillRect(bx, bz, b.w * scale, b.d * scale);
  }

  // District names on full map
  if (isFullMap) {
    ctx.fillStyle = 'rgba(255,250,235,0.88)';
    ctx.font = '700 13px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    for (const d of MAP_DATA.districts) {
      const [dx, dz] = toPx(d.x, d.z);
      ctx.fillText(d.name, dx, dz);
    }
  }

  // Safe Zone (red current storm edge + dashed amber next zone)
  if (state?.zn) {
    const [zx, zz] = toPx(state.zn.cx, state.zn.cz);
    ctx.strokeStyle = 'rgba(239,68,68,0.88)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(zx, zz, Math.max(2, state.zn.r * scale), 0, Math.PI * 2);
    ctx.stroke();

    const [tx, tz] = toPx(state.zn.tcx, state.zn.tcz);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(tx, tz, Math.max(2, state.zn.tr * scale), 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Airdrop marker
  if (state?.ad && !state.ad.lo) {
    const [ax, az] = toPx(state.ad.x, state.ad.z);
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(ax, az, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fef3c7';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Gunfire radar pings
  const now = performance.now();
  for (const s of recentShots) {
    if (now - s.time > 1400 || s.shooterId === localPlayer?.id) continue;
    const [sx, sz] = toPx(s.ox, s.oz);
    const a = 1 - (now - s.time) / 1400;
    ctx.fillStyle = `rgba(239,68,68,${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sz, 3.8 + (1 - a) * 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Local player directional arrow
  if (localPlayer) {
    const [lx, ly] = toPx(localPlayer.x, localPlayer.z);
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(-localPlayer.yw);
    ctx.fillStyle = '#fde047';
    ctx.strokeStyle = '#18181b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
