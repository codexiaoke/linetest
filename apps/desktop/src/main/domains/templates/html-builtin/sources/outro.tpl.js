function layout(ctx, g) {
  const { eyebrow = '', title, takeaways, ctaLabel = '' } = ctx.props;
  const fade = exitFade(ctx);
  const hasEyebrow = String(eyebrow).trim().length > 0;
  const hasCta = String(ctaLabel).trim().length > 0;
  const w = g.tall ? g.span : 792;
  const x = g.tall ? g.x : g.x + g.span - w;
  const listTop = g.y + (g.tall ? 378 : 88);
  const listAvail = g.bottom - listTop - (g.tall && hasCta ? 156 : 16);
  const rowStep = Math.floor(listAvail / takeaways.length);
  const rowH = Math.min(152, rowStep - 14);

  const rows = takeaways.map((s, i) => {
    const a = enter(ctx, 0.16 + i * 0.16, 0.3);
    if (a <= 0) return null;
    const y = listTop + i * rowStep;
    return tile(
      'point-' + i,
      [x, y + 14 * (1 - a), w, rowH],
      `background:var(--surface);border:1.5px solid var(--border);border-radius:22px;padding:0 28px;box-shadow:var(--shadow);opacity:${Math.max(0.12, a * fade).toFixed(3)}`,
      `<div class="hstack" style="gap:24px"><span class="mono" style="font-size:36px;font-weight:850;color:var(--key);flex-shrink:0">0${i + 1}</span>${text(s, w - 148, 44, 'font-weight:750')}</div>`,
    );
  });

  const items = [];
  if (hasEyebrow) {
    items.push(
      tile(
        'deck',
        [g.x, g.y, w, 66],
        `color:var(--key);font-weight:750;letter-spacing:.04em;opacity:${fade.toFixed(3)}`,
        text(eyebrow, w, 34),
      ),
    );
  }
  items.push(
    tile(
      'headline',
      [g.x, g.y + (hasEyebrow ? 82 : 12), w, 276],
      `font-weight:950;white-space:normal;word-break:break-all;text-wrap:balance;line-height:1.42;letter-spacing:-.025em;font-size:${fit(title, w * 1.78, 86)}px;opacity:${fade.toFixed(3)}`,
      `<div>${esc(title)}</div>`,
    ),
    ...rows,
  );

  if (hasCta) {
    const ctaW = Math.min(w, Math.max(360, Math.round(String(ctaLabel).length * 52 + 190)));
    const action = tile(
      'action',
      [g.x, g.tall ? g.bottom - 124 : g.bottom - 204, ctaW, 112],
      'background:var(--key);border-radius:999px;padding:0 42px;color:var(--base);font-weight:900;box-shadow:var(--shadow)',
      `<div class="row">${text(ctaLabel, ctaW - 144, 44)}<span style="font-size:48px">↗</span></div>`,
    );
    const popped = pop(ctx, action, 0.42, 18);
    if (popped) items.push(popped);
  }

  return items;
}
