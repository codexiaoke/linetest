export function renderFrame(ctx) {
  const { ctx2d: pen, width, height, progress, motion, theme, props } = ctx;
  ctx.clear(theme.background);
  const size = Math.min(width, height);
  const step = size / 28;
  const line = (ax, ay, bx, by) => {
    pen.beginPath();
    pen.moveTo(ax, ay);
    pen.lineTo(bx, by);
    pen.stroke();
  };
  pen.save();
  pen.lineWidth = size / 1000;
  for (let i = 0; i * step < Math.max(width, height); i++) {
    pen.strokeStyle = motion.withAlpha(theme.accent, i % 4 === 0 ? 0.28 : 0.11);
    if (i * step < width) line(i * step, 0, i * step, height);
    if (i * step < height) line(0, i * step, width, i * step);
  }
  pen.strokeStyle = theme.accent;
  for (const x of [width * 0.06, width * 0.94]) {
    for (const y of [height * 0.06, height * 0.94]) {
      line(x - step / 3, y, x + step / 3, y);
      line(x, y - step / 3, x, y + step / 3);
    }
  }

  const angle = progress * Math.PI * 2;
  const projection = { fov: size * 0.88, distance: 4.6, cx: width / 2, cy: height * 0.41,
    rotY: angle * 0.6, rotX: 0.33, rotZ: -0.16 };
  const project = (x, y, z) => motion.project3D(x, y, z, projection);
  const top = project(0, 1.25, 0);
  const bottom = project(0, -1.25, 0);
  const equator = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, z]) => project(x, 0, z));
  pen.lineWidth = size / 420;
  for (let i = 0; i < 4; i++) {
    const point = equator[i];
    const next = equator[(i + 1) % 4];
    pen.strokeStyle = motion.withAlpha(theme.accent, point.depth > projection.distance ? 0.55 : 1);
    for (const end of [top, bottom, next]) line(point.x, point.y, end.x, end.y);
  }
  for (let i = 0; i < 64; i++) {
    const phase = angle + i * Math.PI / 32;
    const p = project(1.65 * Math.cos(phase), 0.3 * Math.sin(phase), 1.65 * Math.sin(phase));
    pen.fillStyle = motion.withAlpha(theme.foreground, 0.3 + (i % 16) / 24);
    pen.beginPath();
    pen.arc(p.x, p.y, p.scale * (i % 16 === 0 ? 0.028 : 0.009), 0, Math.PI * 2);
    pen.fill();
  }
  pen.textAlign = 'left';
  pen.fillStyle = theme.accent;
  pen.font = '600 ' + size * 0.024 + 'px monospace';
  pen.fillText('FIG. 01 · STAGE', width * 0.09, height * 0.12);
  pen.textAlign = 'center';
  pen.fillStyle = theme.foreground;
  pen.font = '700 ' + size * 0.066 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.title ?? ''), width / 2, height * 0.83, width * 0.82);
  pen.font = size * 0.029 + 'px ' + theme.fontFamily;
  pen.fillText(String(props.subtitle ?? ''), width / 2, height * 0.9, width * 0.82);
  pen.restore();
}
