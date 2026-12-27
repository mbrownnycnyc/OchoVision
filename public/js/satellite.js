// "Acquiring signal": a satellite beams waves down to a house with a rooftop dish. Drawn small and scaled up,
// so it comes out in chunky pixels like everything else on this set.
const INK = { sky: '#070b33', star: '#7f8ccf', body: '#c9ccd6', shade: '#6d7486', panel: '#3b57d6', line: '#9fb0ff', gold: '#f3c621', hill: '#123c2c', wall: '#c9a06b', roof: '#8c1d2f', door: '#4a2c1a', lit: '#ffe27a' };
const STARS = Array.from({ length: 46 }, (_, i) => [((i * 97.3) % 100) / 100, ((i * 53.9) % 62) / 100, i % 5 === 0]);

/** `phase` counts waves sent, `ready` is 0 to 1. */
export function satellite(g, w, h, phase, ready, time) {
  const box = (c, x, y, a, b) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), a, b); };
  g.fillStyle = INK.sky; g.fillRect(0, 0, w, h);
  STARS.forEach(([x, y, twinkles], i) => { if (!twinkles || Math.sin(time * 3 + i) > -0.3) box(INK.star, x * w, y * h, 1, 1); });

  // ground and house
  g.fillStyle = INK.hill; g.beginPath(); g.ellipse(w * 0.62, h * 1.12, w * 0.75, h * 0.34, 0, 0, 7); g.fill();
  const hx = Math.round(w * 0.7), hy = Math.round(h * 0.67);
  box(INK.wall, hx, hy + 18, 46, 26);
  g.fillStyle = INK.roof; g.beginPath(); g.moveTo(hx - 6, hy + 19); g.lineTo(hx + 23, hy); g.lineTo(hx + 52, hy + 19); g.fill();
  box(INK.door, hx + 28, hy + 28, 9, 16);
  // the window lights up as the picture arrives
  g.globalAlpha = 0.25 + 0.75 * ready; box(INK.lit, hx + 7, hy + 25, 13, 10); g.globalAlpha = 1;
  box(INK.door, hx + 13, hy + 25, 1, 10); box(INK.door, hx + 7, hy + 30, 13, 1);
  const dx = hx + 6, dy = hy + 3;                                 // dish, facing the satellite
  box(INK.shade, dx - 1, dy, 2, 10);
  g.strokeStyle = INK.body; g.lineWidth = 3; g.beginPath(); g.arc(dx - 3, dy - 4, 8, -0.35, 1.95); g.stroke();
  box(INK.gold, dx - 5, dy - 6, 3, 3);

  // satellite, bobbing a little
  const sx = Math.round(w * 0.2), sy = Math.round(h * 0.2 + Math.sin(time * 1.4) * 2);
  for (const side of [-1, 1]) {
    const px = side < 0 ? sx - 38 : sx + 12;
    box(INK.panel, px, sy - 7, 26, 14);
    for (let i = 0; i <= 26; i += 6) box(INK.line, px + i, sy - 7, 1, 14);
    box(INK.line, px, sy, 26, 1);
    box(INK.shade, side < 0 ? sx - 12 : sx + 8, sy - 1, 4, 2);
  }
  box(INK.body, sx - 8, sy - 9, 16, 18); box(INK.shade, sx + 4, sy - 9, 4, 18); box(INK.gold, sx - 5, sy - 5, 6, 4);
  box(Math.sin(time * 6) > 0 ? '#ff3b1f' : INK.shade, sx - 1, sy - 12, 2, 3);

  // waves run from the satellite to the dish, widening as they go
  const ax = sx + 7, ay = sy + 11, tx = dx - 6, ty = dy - 8;
  const far = Math.hypot(tx - ax, ty - ay), aim = Math.atan2(ty - ay, tx - ax), waves = 7;
  g.lineWidth = 2;
  for (let i = 0; i < waves; i++) {
    const t = ((phase + i) / waves) % 1, r = 8 + t * (far - 12);
    g.strokeStyle = i % 2 ? INK.gold : INK.line;
    g.globalAlpha = Math.min(1, t * 6, (1 - t) * 5) * (0.45 + 0.55 * ready);
    g.beginPath(); g.arc(ax, ay, r, aim - 0.24, aim + 0.24); g.stroke();
  }
  g.globalAlpha = 1;

  g.font = '16px VT'; g.textBaseline = 'top'; g.textAlign = 'left'; g.fillStyle = INK.gold;
  const tx0 = Math.round(w * 0.06), ty0 = Math.round(h * 0.84);
  g.fillText('ACQUIRING SIGNAL', tx0, ty0);
  for (let i = 0; i < 12; i++) box(i < Math.round(ready * 12) ? INK.gold : '#26306e', tx0 + i * 8, ty0 + 17, 6, 5);
}
