function layout(ctx, g) {
  const { dateText, note, filmStock } = ctx.props;
  const place = ctx.props['location'];
  const p = ctx.motion.smoothstep(0, 0.18, ctx.progress);
  if (p === 0) return [];
  const ink = `background:var(--stock);opacity:${p}`;
  const w = g.tall ? 388 : 494;
  const holes = `<div style="width:24px;height:132px;background:repeating-linear-gradient(var(--ink) 0 14px,transparent 14px 24px)"></div>`;
  const details = `<div>${text(place, w - 120, 54, 'font-weight:800')}${text(dateText, w - 120, 30, 'color:var(--soft);margin-top:12px')}</div>`;
  const stock = `<div style="border:3px dashed var(--key);border-radius:50%;width:100%;height:100%;display:grid;place-content:center;text-align:center;font-size:${fit(filmStock, 174, 27)}px">${esc(filmStock)}</div>`;
  const width = g.tall ? 472 : 658;
  return [
    tile(
      'negative',
      [g.x, g.y, w, 168],
      ink + ';padding:0 24px',
      `<div class="row">${holes}${details}</div>`,
    ),
    tile(
      'stamp',
      [g.x + g.span - 222, g.y, 222, 126],
      ink + ';padding:9px;border-radius:50%;font-weight:700',
      stock,
    ),
    tile(
      'memo',
      [g.x + g.span - width, g.bottom - 108, width, 108],
      ink + ';padding:0 26px;border-bottom:7px solid var(--key)',
      text(note, width - 52, 40, 'font-style:italic'),
    ),
  ];
}
