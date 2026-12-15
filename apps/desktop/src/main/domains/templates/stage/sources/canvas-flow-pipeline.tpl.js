export function renderFrame(ctx) {
  const { ctx2d: g, clear, width: w, height: h, progress, motion, theme, props, drawIcon } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const enter = motion.ease('easeOutCubic', motion.segment(progress, 0.04, 0.3));
  const flow = motion.segment(progress, 0.08, 0.94);

  clear(theme.background);
  g.save();
  const glow = g.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.45, size * 0.65);
  glow.addColorStop(0, motion.withAlpha(theme.accent, 0.14));
  glow.addColorStop(1, motion.withAlpha(theme.accent, 0));
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);

  // 顶部标题栏
  const leftPad = w * 0.08;
  const titleY = h * (portrait ? 0.12 : 0.17);
  g.fillStyle = theme.accent;
  g.fillRect(leftPad, titleY - size * 0.028, size * 0.008, size * 0.056);
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillStyle = theme.foreground;
  g.font = '800 ' + Math.round(size * (portrait ? 0.052 : 0.054)) + 'px ' + theme.fontFamily;
  g.fillText(String(props.title ?? '系统数据流转架构'), leftPad + size * 0.026, titleY, w * 0.8);

  const fallbackNodes = [
    { label: '输入请求', icon: 'globe' },
    { label: '缓存层', icon: 'memory' },
    { label: '计算核心', icon: 'cpu' },
    { label: '持久存储', icon: 'database' },
  ];
  const rawNodes = Array.isArray(props.nodes) && props.nodes.length >= 2 ? props.nodes.slice(0, 4) : fallbackNodes;
  const nodes = rawNodes.map((n, i) => ({
    label: typeof n?.label === 'string' && n.label.trim() ? n.label.trim() : fallbackNodes[i % 4].label,
    icon: typeof n?.icon === 'string' && n.icon.trim() ? n.icon.trim() : fallbackNodes[i % 4].icon,
  }));

  const count = nodes.length;
  const boxes = nodes.map((_, i) => {
    if (portrait) {
      const cols = 2;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const gapX = w * 0.08;
      const gapY = h * 0.06;
      const cardW = (w - leftPad * 2 - gapX) / 2;
      const cardH = h * 0.19;
      return {
        x: leftPad + col * (cardW + gapX),
        y: h * 0.24 + row * (cardH + gapY),
        w: cardW,
        h: cardH,
      };
    }
    const gap = w * 0.045;
    const cardW = (w - leftPad * 2 - gap * (count - 1)) / count;
    const cardH = h * 0.34;
    return {
      x: leftPad + i * (cardW + gap),
      y: h * 0.31,
      w: cardW,
      h: cardH,
    };
  });

  // 连接线与动态流动光脉冲
  for (let i = 0; i < count - 1; i++) {
    const a = boxes[i];
    const b = boxes[i + 1];
    const ax = a.x + a.w;
    const ay = a.y + a.h / 2;
    const bx = b.x;
    const by = b.y + b.h / 2;
    g.strokeStyle = motion.withAlpha(theme.accent, 0.3);
    g.lineWidth = size * 0.004;
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
    g.stroke();

    const segPhase = (flow * 2.2 - i * 0.24) % 1;
    const p = segPhase < 0 ? segPhase + 1 : segPhase;
    const px = motion.lerp(ax, bx, p);
    const py = motion.lerp(ay, by, p);
    g.save();
    g.shadowColor = theme.accent;
    g.shadowBlur = size * 0.025;
    g.fillStyle = theme.foreground;
    g.beginPath();
    g.arc(px, py, size * 0.008, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  // 节点卡片与矢量图标
  boxes.forEach((box, i) => {
    const activeWave = 1 - motion.clamp(Math.abs(flow * (count - 1) - i), 0, 1);
    const y = box.y + motion.lerp(20, 0, enter);
    g.save();
    g.globalAlpha = enter;
    g.fillStyle = motion.withAlpha(theme.accent, 0.06 + activeWave * 0.1);
    g.strokeStyle = motion.withAlpha(theme.accent, 0.35 + activeWave * 0.55);
    g.lineWidth = size * (0.0024 + activeWave * 0.0018);
    g.beginPath();
    g.roundRect(box.x, y, box.w, box.h, size * 0.024);
    g.fill();
    g.stroke();

    const iconSize = Math.min(box.w, box.h) * 0.34;
    drawIcon(nodes[i].icon, box.x + box.w / 2, y + box.h * 0.38, iconSize, {
      color: theme.accent,
      strokeWidth: 2,
      center: true,
    });

    g.fillStyle = theme.foreground;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '700 ' + Math.round(size * (portrait ? 0.034 : 0.03)) + 'px ' + theme.fontFamily;
    g.fillText(nodes[i].label, box.x + box.w / 2, y + box.h * 0.74, box.w - 24);
    g.restore();
  });

  g.restore();
}
