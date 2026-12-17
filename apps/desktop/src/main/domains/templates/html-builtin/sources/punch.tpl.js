function layout(ctx, g) {
  const { badge = '', headline, subtext = '', placement = 'top' } = ctx.props;
  const hasBadge = String(badge).trim().length > 0;
  const hasSub = String(subtext).trim().length > 0;
  const hasTopRow = hasBadge || hasSub;
  const w = g.tall ? 836 : 1140;
  const h = hasTopRow ? 214 : 152;
  const y = placement === 'top' ? g.y + 8 : g.tall ? 430 : 228;
  const headlineSize = fit(headline, w - 128, g.tall ? 88 : 96);
  const p = enter(ctx, 0, 0.28);
  const flag = hasTopRow
    ? `<div class="row" style="padding:0 36px;height:56px">${
        hasBadge
          ? `<span class="pill" style="font-size:${fit(badge, w * 0.28, 25)}px">${esc(badge)}</span>`
          : '<span></span>'
      }${hasSub ? text(subtext, w * 0.56, 28, 'font-weight:700;color:var(--ink)') : ''}</div>`
    : '';
  const titleH = hasTopRow ? 138 : 132;
  const title =
    `<div style="height:${titleH}px;display:flex;align-items:center;justify-content:center;background:var(--key);border-radius:20px;margin:0 14px 12px;font-size:${headlineSize}px;font-weight:950;letter-spacing:-.02em;color:var(--base)">${esc(headline)}</div>`;
  const item = tile(
    'punch',
    [g.x + (g.span - w) / 2, y, w, h],
    `justify-content:space-between;background:var(--glass);border:1.5px solid var(--border);border-radius:28px;padding-top:${hasTopRow ? 10 : 10}px;border-top:${Math.max(2, Math.round(7 * p))}px solid var(--hot);box-shadow:var(--shadow)`,
    flag + title,
  );
  return [pop(ctx, item, 0, -34)];
}
