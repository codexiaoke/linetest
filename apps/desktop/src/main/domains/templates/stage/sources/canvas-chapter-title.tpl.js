export function renderFrame(ctx) {
  const { ctx2d: g, clear, width: w, height: h, progress, motion, theme, props, drawIcon } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const cx = w / 2;
  const cy = h * (portrait ? 0.42 : 0.43);
  const enter = motion.ease('easeOutCubic', motion.segment(progress, 0.04, 0.32));
  const subEnter = motion.ease('easeOutCubic', motion.segment(progress, 0.16, 0.45));
  const sweep = motion.ease('easeInOutCubic', motion.segment(progress, 0.1, 0.72));

  clear(theme.background);
  g.save();
  // 背景柔和星点与中心径向氛围光
  const glow = g.createRadialGradient(cx, cy, size * 0.02, cx, cy, size * 0.56);
  glow.addColorStop(0, motion.withAlpha(theme.accent, 0.22));
  glow.addColorStop(0.55, motion.withAlpha(theme.accent, 0.06));
  glow.addColorStop(1, motion.withAlpha(theme.accent, 0));
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);

  // 轻微网格纹理增强高级感
  const step = size * 0.075;
  g.strokeStyle = motion.withAlpha(theme.foreground, 0.05);
  g.lineWidth = 1;
  for (let x = step; x < w; x += step) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  for (let y = step; y < h; y += step) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }

  // 顶部图标发光圆徽章
  const badgeY = cy - size * (portrait ? 0.2 : 0.19) + motion.lerp(18, 0, enter);
  const badgeR = size * 0.062;
  g.globalAlpha = enter;
  g.fillStyle = motion.withAlpha(theme.accent, 0.14);
  g.strokeStyle = motion.withAlpha(theme.accent, 0.65);
  g.lineWidth = size * 0.0028;
  g.beginPath();
  g.arc(cx, badgeY, badgeR, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  const iconName = typeof props.icon === 'string' && props.icon.trim() ? props.icon.trim() : 'spark';
  drawIcon(iconName, cx, badgeY, badgeR * 1.15, { color: theme.accent, strokeWidth: 2, center: true });

  // 章节小标签
  const eyebrow = String(props.eyebrow ?? 'CHAPTER 01');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = theme.accent;
  g.font = '700 ' + Math.round(size * 0.028) + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
  g.fillText(eyebrow, cx, badgeY + badgeR + size * 0.055, w * 0.82);

  // 主标题弹性入场 + 底部光条扫过
  const titleY = cy + size * 0.02 + motion.lerp(24, 0, enter);
  g.fillStyle = theme.foreground;
  g.font = '800 ' + Math.round(size * (portrait ? 0.072 : 0.076)) + 'px ' + theme.fontFamily;
  g.fillText(String(props.title ?? '核心原理解析'), cx, titleY, w * 0.84);

  const barW = w * (portrait ? 0.42 : 0.28) * sweep;
  const barY = titleY + size * 0.066;
  const grad = g.createLinearGradient(cx - barW / 2, barY, cx + barW / 2, barY);
  grad.addColorStop(0, motion.withAlpha(theme.accent, 0.1));
  grad.addColorStop(0.5, theme.accent);
  grad.addColorStop(1, motion.withAlpha(theme.accent, 0.1));
  g.fillStyle = grad;
  g.beginPath();
  g.roundRect(cx - barW / 2, barY, Math.max(2, barW), size * 0.006, size * 0.003);
  g.fill();

  // 副标题（严格位于底部 18% 净空区上方）
  g.globalAlpha = subEnter * 0.82;
  g.fillStyle = theme.foreground;
  g.font = '500 ' + Math.round(size * 0.034) + 'px ' + theme.fontFamily;
  g.fillText(String(props.subtitle ?? ''), cx, barY + size * 0.068, w * 0.8);
  g.restore();
}
