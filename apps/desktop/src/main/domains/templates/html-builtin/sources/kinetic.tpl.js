function layout(ctx, g) {
  const { eyebrow, lines, accentWord, footnote } = ctx.props;
  const rows = lines.map(String);
  const step = (g.bottom - g.y - 192) / rows.length;
  const size = Math.min((step - 18) * 0.68, ...rows.map((s) => fit(s, g.span * 0.87, 244)));
  const matched = accentWord && rows.some((s) => s.includes(accentWord));
  const items = rows.map((s, i) => {
    const last = i === rows.length - 1;
    const word = matched ? accentWord : last ? s : '';
    const sweep = ctx.motion.smoothstep(0.09 * i, 0.24 + 0.09 * i, ctx.progress);
    const row = tile(
      'word-' + i,
      [g.x, g.y + 94 + i * step, g.span, step - 14],
      `--emphasis:var(--key);font-weight:950;font-size:${size}px;letter-spacing:-.04em;text-align:${i % 2 ? 'right' : 'left'}`,
      `<div>${accent(s, word, sweep)}</div>`,
    );
    return pop(ctx, row, 0.085 * i - 0.02, 18);
  });
  const rule = `<div style="height:8px;flex:1;margin:0 32px;background:linear-gradient(90deg,var(--key) ${100 * ctx.progress}%,var(--line) 0)"></div>`;
  return [
    tile(
      'deck',
      [g.x, g.y, g.span, 70],
      'font-weight:700',
      `<div class="row">${text(eyebrow, g.span * 0.65, 38)}${rule}<span class="mono" style="font-size:32px">0${rows.length}</span></div>`,
    ),
    ...items,
    tile('foot', [g.x, g.bottom - 66, g.span, 66], 'color:var(--soft)', text(footnote, g.span, 36)),
  ];
}
