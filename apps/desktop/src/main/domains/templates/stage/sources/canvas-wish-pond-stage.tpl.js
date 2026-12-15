export function renderFrame(ctx) {
  const { ctx2d: pen, width, height, progress, motion, theme, props } = ctx;
  const size = Math.min(width, height);
  const ink = '#3b2b1d';

  // 深紫星月夜空 + 地面平台。
  const sky = pen.createLinearGradient(0, 0, 0, height * 0.58);
  sky.addColorStop(0, '#171730');
  sky.addColorStop(1, '#312b4c');
  pen.fillStyle = sky;
  pen.fillRect(0, 0, width, height * 0.58);
  const ground = pen.createLinearGradient(0, height * 0.58, 0, height);
  ground.addColorStop(0, '#78685c');
  ground.addColorStop(1, '#584a40');
  pen.fillStyle = ground;
  pen.fillRect(0, height * 0.58, width, height * 0.42);

  // 确定性闪烁星辰与弯月。
  const rng = motion.createRng('wish-pond-stars');
  for (let i = 0; i < 36; i++) {
    const sx = rng.range(width * 0.04, width * 0.96);
    const sy = rng.range(height * 0.05, height * 0.48);
    const sr = rng.range(size * 0.002, size * 0.005);
    const twinkle = 0.45 + 0.55 * Math.sin(progress * Math.PI * 6 + i * 1.3);
    pen.fillStyle = motion.withAlpha('#fff4cc', twinkle);
    pen.beginPath();
    pen.arc(sx, sy, sr, 0, Math.PI * 2);
    pen.fill();
  }
  pen.save();
  pen.fillStyle = '#fde68a';
  pen.beginPath();
  pen.arc(width * 0.1, height * 0.14, size * 0.042, 0, Math.PI * 2);
  pen.fill();
  pen.fillStyle = '#1e1d39';
  pen.beginPath();
  pen.arc(width * 0.1 + size * 0.016, height * 0.14 - size * 0.008, size * 0.038, 0, Math.PI * 2);
  pen.fill();

  // 暖光路灯（避开左侧标题文字区）。
  for (const fx of [0.54, 0.95]) {
    const lx = width * fx, ly = height * 0.37;
    const glow = pen.createRadialGradient(lx, ly, size * 0.005, lx, ly, size * 0.11);
    glow.addColorStop(0, 'rgba(254,240,138,0.52)');
    glow.addColorStop(1, 'rgba(254,240,138,0)');
    pen.fillStyle = glow;
    pen.beginPath();
    pen.arc(lx, ly, size * 0.11, 0, Math.PI * 2);
    pen.fill();
    pen.fillStyle = '#332924';
    pen.fillRect(lx - size * 0.004, ly, size * 0.008, height * 0.21);
    pen.fillStyle = '#fef08a';
    pen.beginPath();
    pen.roundRect(lx - size * 0.016, ly - size * 0.022, size * 0.032, size * 0.028, size * 0.006);
    pen.fill();
  }

  // 2.5D 白边贴纸喷泉许愿池（含涟漪波纹与飘升光点）。
  const px = width * 0.36, py = height * 0.67, prx = size * 0.2, pry = size * 0.068;
  pen.fillStyle = 'rgba(0,0,0,0.22)';
  pen.beginPath();
  pen.ellipse(px, py + pry * 0.45, prx * 1.05, pry * 0.9, 0, 0, Math.PI * 2);
  pen.fill();
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.014;
  pen.fillStyle = '#d7cfc4';
  pen.beginPath();
  pen.ellipse(px, py, prx, pry, 0, 0, Math.PI * 2);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();
  pen.fillStyle = '#6ec6f5';
  pen.beginPath();
  pen.ellipse(px, py - pry * 0.06, prx * 0.84, pry * 0.72, 0, 0, Math.PI * 2);
  pen.fill();
  for (let k = 0; k < 3; k++) {
    const rp = (progress * 2.2 + k / 3) % 1;
    pen.strokeStyle = motion.withAlpha('#ffffff', (1 - rp) * 0.65);
    pen.lineWidth = size * 0.003;
    pen.beginPath();
    pen.ellipse(px, py - pry * 0.06, prx * (0.18 + 0.6 * rp), pry * (0.14 + 0.48 * rp), 0, 0, Math.PI * 2);
    pen.stroke();
  }

  // 右侧木质图标陈列架（3×4 卡片按进度弹入）。
  const sx = width * 0.63, sy = height * 0.28, sw = width * 0.3, sh = height * 0.44;
  pen.fillStyle = '#a97445';
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.012;
  pen.beginPath();
  pen.roundRect(sx, sy, sw, sh, size * 0.018);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();
  const cols = 4, rows = 3;
  const cw = (sw - size * 0.045) / cols, ch = (sh - size * 0.05) / rows;
  const palette = ['#38bdf8', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#fb7185'];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const pop = motion.spring(Math.max(0, progress * 1500 - idx * 60), { stiffness: 260, damping: 16 });
      const active = idx < 4;
      const x0 = sx + size * 0.022 + c * cw + cw * 0.1;
      const y0 = sy + size * 0.025 + r * ch + ch * 0.14;
      const w0 = cw * 0.8 * pop, h0 = ch * 0.72 * pop;
      if (w0 <= 1) continue;
      pen.fillStyle = active ? '#fffdf8' : 'rgba(255,253,248,0.28)';
      pen.beginPath();
      pen.roundRect(x0 + (cw * 0.8 - w0) / 2, y0 + (ch * 0.72 - h0) / 2, w0, h0, size * 0.012);
      pen.fill();
      if (active) {
        pen.fillStyle = palette[idx % palette.length];
        pen.beginPath();
        pen.arc(x0 + cw * 0.4, y0 + ch * 0.36, Math.min(w0, h0) * 0.24, 0, Math.PI * 2);
        pen.fill();
      }
    }
  }

  // 左上角叙事标题与徽章（避开底部字幕净空）。
  const badge = String(props.badge ?? '');
  if (badge) {
    pen.fillStyle = motion.withAlpha(theme.accent, 0.22);
    pen.strokeStyle = theme.accent;
    pen.lineWidth = size * 0.003;
    pen.beginPath();
    pen.roundRect(width * 0.07, height * 0.22, size * 0.16, size * 0.048, size * 0.024);
    pen.fill();
    pen.stroke();
    pen.fillStyle = '#f8fafc';
    pen.font = '700 ' + size * 0.022 + 'px ' + theme.fontFamily;
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    pen.fillText(badge, width * 0.07 + size * 0.08, height * 0.22 + size * 0.024);
  }
  pen.textAlign = 'left';
  pen.textBaseline = 'alphabetic';
  pen.fillStyle = '#fffdf8';
  pen.font = '700 ' + size * 0.052 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.title ?? ''), width * 0.07, height * 0.36, width * 0.5);
  pen.fillStyle = 'rgba(248,250,252,0.82)';
  pen.font = size * 0.028 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.subtitle ?? ''), width * 0.07, height * 0.425, width * 0.5);
  pen.restore();
}
