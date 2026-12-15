function layout(ctx, g) {
  const { badge, headline, subtext, placement } = ctx.props;
  const w = g.tall ? 826 : 1140;
  const y = placement === 'top' ? g.y + 6 : g.tall ? 444 : 244;
  const headlineSize = fit(headline, w - 126, g.tall ? 98 : 104);
  const p = ctx.motion.beat(ctx.progress, 0, 0.2);
  const flag = `<div class="row" style="padding:0 50px">
    <span class="pill" style="font-size:${fit(badge, w * 0.28, 27)}px">${esc(badge)}</span>
    ${text(subtext, w * 0.47, 32, 'font-weight:700;color:var(--ink)')}</div>`;
  const title = `<div style="background:var(--key);clip-path:polygon(3% 0,100% 0,97% 100%,0 100%);font-size:${headlineSize}px;font-weight:950;text-align:center;line-height:154px;color:var(--base)">${esc(headline)}</div>`;
  const item = tile(
    'punch',
    [g.x + (g.span - w) / 2, y, w, 232],
    `justify-content:space-between;background:var(--stock);border-radius:34px 0 34px 0;padding-top:12px;border-top:${8 * p}px solid var(--hot)`,
    flag + title,
  );
  return [pop(ctx, item, 0, -46)];
}
