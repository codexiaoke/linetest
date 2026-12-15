export function renderFrame(ctx) {
  const { ctx2d: g, clear, width: w, height: h, progress, motion, theme, props, drawIcon } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const pCard = motion.ease('easeOutCubic', motion.segment(progress, 0.06, 0.34));
  const pBar = motion.ease('easeInOutCubic', motion.segment(progress, 0.2, 0.72));
  const pDelta = motion.ease('easeOutBack', motion.segment(progress, 0.42, 0.72));

  clear(theme.background);
  g.save();
  // 背景强调光
  const bgGlow = g.createRadialGradient(w * 0.65, h * 0.38, 0, w * 0.65, h * 0.38, size * 0.62);
  bgGlow.addColorStop(0, motion.withAlpha(theme.accent, 0.16));
  bgGlow.addColorStop(1, motion.withAlpha(theme.accent, 0));
  g.fillStyle = bgGlow;
  g.fillRect(0, 0, w, h);

  // 顶栏标题 + 图标
  const headerY = h * (portrait ? 0.12 : 0.15);
  const leftPad = w * 0.08;
  const iconName = typeof props.icon === 'string' && props.icon.trim() ? props.icon.trim() : 'trending';
  drawIcon(iconName, leftPad + size * 0.028, headerY, size * 0.052, {
    color: theme.accent,
    strokeWidth: 2,
    center: true,
  });
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillStyle = theme.foreground;
  g.font = '800 ' + Math.round(size * (portrait ? 0.052 : 0.054)) + 'px ' + theme.fontFamily;
  g.fillText(String(props.title ?? '核心指标反差对比'), leftPad + size * 0.075, headerY, w * 0.76);

  // 两张同尺度对比卡（横屏左右并排，竖屏上下排布；底部严守 20% 净空）
  const gap = size * 0.04;
  const areaTop = h * (portrait ? 0.21 : 0.26);
  const areaH = h * (portrait ? 0.54 : 0.46);
  const areaW = w - leftPad * 2;
  const cards = portrait
    ? [
        { x: leftPad, y: areaTop, w: areaW, h: (areaH - gap) / 2, accent: false },
        { x: leftPad, y: areaTop + (areaH + gap) / 2, w: areaW, h: (areaH - gap) / 2, accent: true },
      ]
    : [
        { x: leftPad, y: areaTop, w: (areaW - gap) / 2, h: areaH, accent: false },
        { x: leftPad + (areaW + gap) / 2, y: areaTop, w: (areaW - gap) / 2, h: areaH, accent: true },
      ];

  const items = [
    {
      label: String(props.beforeLabel ?? '优化前'),
      value: String(props.beforeValue ?? '6.87 ms'),
      ratio: Number(props.beforeRatio ?? 0.92),
    },
    {
      label: String(props.afterLabel ?? '优化后'),
      value: String(props.afterValue ?? '0.045 ms'),
      ratio: Number(props.afterRatio ?? 0.14),
    },
  ];

  cards.forEach((box, idx) => {
    const item = items[idx];
    const slideY = motion.lerp(24, 0, pCard);
    const y = box.y + slideY;
    g.save();
    g.globalAlpha = pCard;
    g.fillStyle = box.accent
      ? motion.withAlpha(theme.accent, 0.12)
      : motion.withAlpha(theme.foreground, 0.05);
    g.strokeStyle = box.accent
      ? motion.withAlpha(theme.accent, 0.72)
      : motion.withAlpha(theme.foreground, 0.18);
    g.lineWidth = size * (box.accent ? 0.0034 : 0.0022);
    g.beginPath();
    g.roundRect(box.x, y, box.w, box.h, size * 0.026);
    g.fill();
    g.stroke();

    const padX = size * 0.042;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillStyle = box.accent ? theme.accent : motion.withAlpha(theme.foreground, 0.72);
    g.font = '700 ' + Math.round(size * 0.032) + 'px ' + theme.fontFamily;
    g.fillText(item.label, box.x + padX, y + box.h * 0.22, box.w - padX * 2);

    g.fillStyle = theme.foreground;
    g.font = '800 ' + Math.round(size * (portrait ? 0.088 : 0.095)) + 'px ' + theme.fontFamily;
    g.fillText(item.value, box.x + padX, y + box.h * 0.52, box.w - padX * 2);

    const trackW = box.w - padX * 2;
    const trackH = size * 0.018;
    const trackY = y + box.h * 0.78;
    g.fillStyle = motion.withAlpha(theme.foreground, 0.12);
    g.beginPath();
    g.roundRect(box.x + padX, trackY, trackW, trackH, trackH / 2);
    g.fill();

    const fillW = Math.max(trackH, trackW * motion.clamp(item.ratio, 0.05, 1) * pBar);
    g.fillStyle = box.accent ? theme.accent : motion.withAlpha(theme.foreground, 0.45);
    g.beginPath();
    g.roundRect(box.x + padX, trackY, fillW, trackH, trackH / 2);
    g.fill();
    g.restore();
  });

  // 结论反差徽章
  const deltaText = String(props.deltaBadge ?? '差距 150×');
  if (deltaText.trim()) {
    const pillW = Math.min(w * 0.48, size * 0.34);
    const pillH = size * 0.064;
    const pillX = w - leftPad - pillW;
    const pillY = headerY - pillH / 2;
    g.save();
    g.globalAlpha = motion.clamp(pDelta, 0, 1);
    g.fillStyle = theme.accent;
    g.beginPath();
    g.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
    g.fill();
    g.fillStyle = theme.background;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '800 ' + Math.round(size * 0.03) + 'px ' + theme.fontFamily;
    g.fillText(deltaText, pillX + pillW / 2, pillY + pillH / 2, pillW - 18);
    g.restore();
  }
  g.restore();
}
