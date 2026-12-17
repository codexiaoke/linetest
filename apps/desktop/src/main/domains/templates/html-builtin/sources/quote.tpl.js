function layout(ctx, g) {
  const { quote, author, source = '', highlight = '' } = ctx.props;
  const fade = exitFade(ctx);
  const width = g.tall ? g.span : 1460;
  const x = g.x + (g.span - width) / 2;
  const glyphP = enter(ctx, 0, 0.35);
  const quoteP = enter(ctx, 0.1, 0.42);
  const sweepP = enter(ctx, 0.42, 0.65);
  const sigP = enter(ctx, 0.28, 0.42);
  const size = Math.min(g.tall ? 92 : 94, fit(quote, width * (g.tall ? 4.4 : 2.7), 108));
  const quoteStyle = `font-size:${size}px;line-height:1.48;font-weight:800;word-break:break-all;white-space:normal;text-wrap:balance;letter-spacing:-.015em`;
  const hasSource = String(source).trim().length > 0;
  const credit = `<div class="row">${text(author, width * 0.42, 42, 'font-weight:800')}${
    hasSource ? text(source, width * 0.5, 30, 'color:var(--soft)') : ''
  }</div>`;
  const rule = `<div style="height:3px;border-radius:999px;background:linear-gradient(90deg,var(--key) ${(100 * glyphP).toFixed(1)}%,var(--line) 0);flex:1;margin-left:40px"></div>`;

  return [
    tile(
      'glyph',
      [x, g.y, width, 136],
      `color:var(--key);opacity:${Math.max(0.15, (0.35 + 0.65 * glyphP) * fade).toFixed(3)}`,
      `<div class="row"><svg width="144" height="100" viewBox="0 0 178 124"><path fill="currentColor" d="M79 1 Q4 18 4 84 A36 36 0 1 0 38 48 Q45 26 79 16 Z M173 1 Q98 18 98 84 A36 36 0 1 0 132 48 Q139 26 173 16 Z"/></svg>${rule}</div>`,
    ),
    tile(
      'quotation',
      [x, g.y + 152 + 16 * (1 - quoteP), width, g.bottom - g.y - 284],
      `opacity:${Math.max(0.15, (0.25 + 0.75 * quoteP) * fade).toFixed(3)}`,
      `<div style="${quoteStyle}">${accent(quote, highlight, sweepP)}</div>`,
    ),
    tile(
      'signature',
      [x, g.bottom - 110, width, 110],
      `border-top:2px solid var(--border);opacity:${Math.max(0.15, (0.25 + 0.75 * sigP) * fade).toFixed(3)}`,
      credit,
    ),
  ];
}
