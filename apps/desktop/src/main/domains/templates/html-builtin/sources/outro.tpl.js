function layout(ctx, g) {
  const { eyebrow, title, takeaways, ctaLabel } = ctx.props;
  const w = g.tall ? g.span : 774;
  const x = g.tall ? g.x : g.x + g.span - w;
  const rows = takeaways.map((s, i) => {
    const a = ctx.motion.beat(ctx.progress, 0.09 + i * 0.105, 0.18);
    if (a === 0) return null;
    const y = g.y + (g.tall ? 398 : 106) + i * 174;
    return tile(
      'point-' + i,
      [x, y, w, 160],
      `border-top:3px solid var(--line);opacity:${a}`,
      `<div class="row"><span class="mono" style="font-size:42px;color:var(--key)">0${i + 1}</span>${text(s, w - 118, 54, 'font-weight:700')}</div>`,
    );
  });
  const action = tile(
    'action',
    [g.x, g.tall ? g.bottom - 132 : g.bottom - 214, 658, 126],
    'background:var(--key);border-radius:80px;padding:0 50px;color:var(--base);font-weight:850',
    `<div class="row">${text(ctaLabel, 456, 54)}<span style="font-size:60px">↗</span></div>`,
  );
  return [
    tile('deck', [g.x, g.y, w, 70], 'color:var(--soft)', text(eyebrow, w, 36)),
    tile(
      'headline',
      [g.x, g.y + 90, w, 288],
      `font-weight:900;white-space:normal;word-break:break-all;text-wrap:balance;font-size:${fit(title, w * 1.8, 96)}px`,
      `<div>${esc(title)}</div>`,
    ),
    ...rows,
    pop(ctx, action, 0.52),
  ];
}
