function layout(ctx, g) {
  const { title, steps, subtitle } = ctx.props;
  const n = steps.length;
  const gap = g.tall ? 54 : 84;
  const axis = ((g.tall ? 788 : g.span) - gap * (n - 1)) / n;
  const w = g.tall ? g.span : axis,
    h = g.tall ? axis : 306;
  const nodes = [];
  steps.forEach((value, i) => {
    const x = g.x + (g.tall ? 0 : i * (axis + gap));
    const y = g.y + (g.tall ? 198 + i * (axis + gap) : 210);
    const a = ctx.motion.smoothstep(0.02 + (i * 0.68) / n, 0.14 + (i * 0.68) / n, ctx.progress);
    const color = ctx.motion.mixHex(ctx.theme.foreground, ctx.theme.accent, a);
    const num = `<div class="mono" style="font-size:48px;color:${color}">[0${i + 1}]</div>`;
    const content = text(value, w - (g.tall ? 260 : 58), 52, 'font-weight:750');
    nodes.push(
      tile(
        'node-' + i,
        [x, y, w, h],
        `border:3px solid ${color};border-radius:16px;padding:24px;justify-content:space-evenly;background:var(--base);opacity:${0.6 + 0.4 * a}`,
        g.tall ? `<div class="row">${num}${content}</div>` : num + content,
      ),
    );
    if (i === n - 1) return;
    const t = ctx.motion.segment(ctx.progress, 0.1 + (i * 0.68) / n, 0.1 + ((i + 1) * 0.68) / n);
    const pos = g.tall ? [x + w / 2 - 7, y + h, 14, gap] : [x + w, y + h / 2 - 7, gap, 14];
    const direction = g.tall ? 'bottom' : 'right';
    nodes.push(
      tile(
        'bus-' + i,
        pos,
        `background:linear-gradient(to ${direction},var(--key) ${100 * t}%,var(--line) 0);background-size:${g.tall ? '4px 100%' : '100% 4px'};background-position:center;background-repeat:no-repeat`,
        `<div style="position:absolute;${g.tall ? 'top' : 'left'}:${t * (gap - 14)}px;width:14px;height:14px;background:var(--hot);border-radius:50%"></div>`,
      ),
    );
  });
  const end = ctx.motion.smoothstep(0.72, 0.88, ctx.progress);
  return [
    tile('topic', [g.x, g.y, g.span, 142], 'font-weight:800', text(title, g.span, 86)),
    ...nodes,
    tile(
      'conclusion',
      [g.x, g.bottom - 126, g.span, 126],
      `border-left:12px solid var(--key);padding-left:32px;background:var(--wash);opacity:${0.46 + 0.54 * end}`,
      text(subtitle, g.span - 80, 46, 'font-weight:650'),
    ),
  ];
}
