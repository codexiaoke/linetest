function layout(ctx, g) {
  const { quote, author, source, highlight } = ctx.props;
  const width = g.tall ? g.span : 1450;
  const x = g.x + (g.span - width) / 2;
  const p = ctx.motion.smoothstep(0.16, 0.54, ctx.progress);
  const size = Math.min(g.tall ? 100 : 98, fit(quote, width * (g.tall ? 4.6 : 2.75), 112));
  const quoteStyle = `font-size:${size}px;line-height:1.46;font-weight:750;word-break:break-all;white-space:normal;text-wrap:balance`;
  const credit = `<div class="row">${text(author, width * 0.36, 44, 'font-weight:700')}${text(source, width * 0.5, 33, 'color:var(--soft)')}</div>`;
  return [
    tile(
      'glyph',
      [x, g.y, width, 148],
      'color:var(--key)',
      `<div class="row"><svg width="178" height="124" viewBox="0 0 178 124"><path fill="currentColor" d="M79 1 Q4 18 4 84 A36 36 0 1 0 38 48 Q45 26 79 16 Z M173 1 Q98 18 98 84 A36 36 0 1 0 132 48 Q139 26 173 16 Z"/></svg>
      <div style="height:3px;background:var(--line);flex:1;margin-left:48px"></div></div>`,
    ),
    tile(
      'quotation',
      [x, g.y + 164, width, g.bottom - g.y - 306],
      '',
      `<div style="${quoteStyle}">${accent(quote, highlight, p)}</div>`,
    ),
    tile('signature', [x, g.bottom - 114, width, 114], 'border-top:3px solid var(--line)', credit),
  ];
}
