export function renderFrame(ctx) {
  const { ctx2d: pen, width, height, progress, motion, theme, props } = ctx;
  const size = Math.min(width, height);
  const dark = parseInt(theme.background.slice(1, 3), 16) < 120;
  const wallTop = dark ? '#2a221c' : '#e6cfb2';
  const wallBot = dark ? '#1f1813' : '#d2b28b';
  const cork = dark ? '#4d3928' : '#c69e70';
  const wood = dark ? '#38271b' : '#7b5333';
  const desk = dark ? '#3b2b1e' : '#c2925e';
  const ink = '#3b2b1d';

  const bgGrad = pen.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, wallTop);
  bgGrad.addColorStop(0.76, wallBot);
  bgGrad.addColorStop(0.76, desk);
  bgGrad.addColorStop(1, dark ? '#261b12' : '#a87a49');
  pen.fillStyle = bgGrad;
  pen.fillRect(0, 0, width, height);

  // 软木板木框与内板（带轻微颗粒感与顶射灯光晕）。
  const bx = width * 0.06, by = height * 0.05, bw = width * 0.88, bh = height * 0.67;
  pen.save();
  pen.fillStyle = 'rgba(0,0,0,0.22)';
  pen.fillRect(bx + 6, by + 10, bw, bh);
  pen.fillStyle = wood;
  pen.fillRect(bx, by, bw, bh);
  const pad = size * 0.018;
  pen.fillStyle = cork;
  pen.fillRect(bx + pad, by + pad, bw - pad * 2, bh - pad * 2);

  // 顶部三盏柔和射灯光束。
  for (const fx of [0.22, 0.5, 0.78]) {
    const lx = bx + bw * fx;
    const cone = pen.createRadialGradient(lx, by + pad, size * 0.01, lx, by + bh * 0.36, bw * 0.24);
    cone.addColorStop(0, 'rgba(255,244,214,0.24)');
    cone.addColorStop(1, 'rgba(255,244,214,0)');
    pen.fillStyle = cone;
    pen.fillRect(bx + pad, by + pad, bw - pad * 2, bh - pad * 2);
    pen.fillStyle = '#3f2e22';
    pen.fillRect(lx - size * 0.032, by - size * 0.008, size * 0.064, size * 0.016);
  }

  // 左侧笔筒贴纸装饰。
  const cupX = width * 0.075, cupY = height * 0.66, cupW = size * 0.068, cupH = size * 0.11;
  pen.lineWidth = size * 0.006;
  pen.strokeStyle = '#ffffff';
  pen.fillStyle = '#e8dfd2';
  pen.beginPath();
  pen.roundRect(cupX, cupY, cupW, cupH, size * 0.012);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.003;
  pen.stroke();
  for (const [dx, col, hMul] of [[0.2, '#e05a47', 0.48], [0.5, '#3b82f6', 0.58], [0.76, '#f59e0b', 0.42]]) {
    pen.fillStyle = col;
    pen.fillRect(cupX + cupW * dx - size * 0.006, cupY - cupH * hMul, size * 0.012, cupH * hMul);
  }

  // 顶栏标题贴纸。
  const title = String(props.title ?? '');
  if (title) {
    pen.font = '700 ' + size * 0.042 + 'px ' + theme.fontFamily;
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    const tw = Math.min(bw * 0.72, pen.measureText(title).width + size * 0.08);
    const th = size * 0.076;
    const tx = width / 2 - tw / 2, ty = by + size * 0.045;
    pen.fillStyle = '#fffdf8';
    pen.strokeStyle = '#ffffff';
    pen.lineWidth = size * 0.01;
    pen.beginPath();
    pen.roundRect(tx, ty, tw, th, size * 0.018);
    pen.stroke();
    pen.fill();
    pen.strokeStyle = ink;
    pen.lineWidth = size * 0.003;
    pen.stroke();
    pen.fillStyle = ink;
    pen.fillText(title, width / 2, ty + th / 2, tw - size * 0.04);
  }

  // 物理阻尼木质天平跷跷板（依据 props.tilt 确定性摆动收敛）。
  const targetTilt = Math.max(-0.28, Math.min(0.28, Number(props.tilt ?? -0.18)));
  const settle = motion.spring(progress * 1500, { stiffness: 140, damping: 11 });
  const angle = targetTilt * settle + Math.sin(progress * Math.PI * 4) * 0.012;
  const cx = width * 0.5;
  const pivotY = height * 0.48;
  const baseY = height * 0.78;
  const arm = Math.min(width * 0.2, size * 0.3);

  // 底座与立柱（贴纸白边）。
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  pen.fillStyle = '#8b5e34';
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.012;
  pen.beginPath();
  pen.roundRect(cx - size * 0.09, baseY - size * 0.032, size * 0.18, size * 0.032, size * 0.01);
  pen.stroke();
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();

  pen.fillStyle = '#a47141';
  pen.fillRect(cx - size * 0.014, pivotY, size * 0.028, baseY - pivotY - size * 0.028);
  pen.strokeRect(cx - size * 0.014, pivotY, size * 0.028, baseY - pivotY - size * 0.028);

  // 横梁与左右吊盘卡片。
  const lx = cx - Math.cos(angle) * arm, ly = pivotY - Math.sin(angle) * arm;
  const rx = cx + Math.cos(angle) * arm, ry = pivotY + Math.sin(angle) * arm;
  pen.strokeStyle = '#ffffff';
  pen.lineWidth = size * 0.024;
  pen.beginPath();
  pen.moveTo(lx, ly);
  pen.lineTo(rx, ry);
  pen.stroke();
  pen.strokeStyle = '#7b5333';
  pen.lineWidth = size * 0.015;
  pen.stroke();

  const drawPan = (px, py, label, highlightColor) => {
    const panY = py + size * 0.13;
    const panW = size * 0.18;
    pen.strokeStyle = '#6b4c32';
    pen.lineWidth = size * 0.003;
    pen.beginPath();
    pen.moveTo(px, py);
    pen.lineTo(px - panW * 0.42, panY);
    pen.moveTo(px, py);
    pen.lineTo(px + panW * 0.42, panY);
    pen.stroke();
    pen.fillStyle = '#c89b68';
    pen.beginPath();
    pen.roundRect(px - panW * 0.5, panY, panW, size * 0.02, size * 0.01);
    pen.fill();
    pen.strokeStyle = ink;
    pen.stroke();

    if (label) {
      const cw = size * 0.24, ch = size * 0.11;
      const cx0 = px - cw / 2, cy0 = panY - ch - size * 0.01;
      pen.fillStyle = '#fffdf8';
      pen.strokeStyle = '#ffffff';
      pen.lineWidth = size * 0.01;
      pen.beginPath();
      pen.roundRect(cx0, cy0, cw, ch, size * 0.016);
      pen.stroke();
      pen.fill();
      pen.strokeStyle = highlightColor;
      pen.lineWidth = size * 0.004;
      pen.stroke();
      pen.fillStyle = ink;
      pen.font = '700 ' + size * 0.028 + 'px ' + theme.fontFamily;
      pen.textAlign = 'center';
      pen.textBaseline = 'middle';
      pen.fillText(label, px, cy0 + ch / 2, cw - size * 0.03);
    }
  };
  drawPan(lx, ly, String(props.leftLabel ?? '核心需求'), '#d9534f');
  drawPan(rx, ry, String(props.rightLabel ?? '锦上添花'), '#2b78b8');

  // 支点铆钉。
  pen.fillStyle = '#f5b82e';
  pen.beginPath();
  pen.arc(cx, pivotY, size * 0.018, 0, Math.PI * 2);
  pen.fill();
  pen.strokeStyle = ink;
  pen.lineWidth = size * 0.0035;
  pen.stroke();
  pen.restore();
}
