function layout(ctx, g) {
  const { kicker, title, points, placement } = ctx.props;
  const w = g.tall ? 356 : 506;
  const h = 188 + points.length * 88;
  const x = placement.endsWith('left') ? g.x : g.x + g.span - w;
  const y = placement.startsWith('top') ? g.y : g.tall ? 620 : 292;
  const p = ctx.motion.smoothstep(0, 0.12, ctx.progress);
  if (p === 0) return [];
  const rows = points
    .map((point, i) => {
      const a = ctx.motion.smoothstep(0.08 + i * 0.1, 0.19 + i * 0.1, ctx.progress);
      return `<div class="row" style="height:88px;border-top:2px solid var(--line)">${
        a > 0
          ? `<span class="mono" style="color:var(--key);font-size:26px;opacity:${a}">0${i + 1}</span>${text(point, w - 124, 36, 'opacity:' + a)}`
          : ''
      }</div>`;
    })
    .join('');
  return [
    tile(
      'margin-note',
      [x, y + 28 * (1 - p), w, h],
      `background:var(--stock);padding:0 28px;border-top:9px solid var(--key);opacity:${p}`,
      text(kicker, w - 60, 26, 'color:var(--soft);font-weight:600') +
        text(title, w - 60, 54, 'font-weight:850;margin:14px 0 26px') +
        rows,
    ),
  ];
}
