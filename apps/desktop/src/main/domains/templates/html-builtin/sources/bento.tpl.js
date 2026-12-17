function unpackCard(item) {
  if (item && typeof item === 'object') {
    return [String(item.label || ''), String(item.value || ''), String(item.detail || '')];
  }
  const [label, value, detail] = String(item).split('|');
  if (!label || !value || !detail) throw new Error('指标卡须填写标签、数值与说明');
  return [label.trim(), value.trim(), detail.trim()];
}

function layout(ctx, g) {
  const { title, heroLabel, heroValue, heroSub = '', cards } = ctx.props;
  const fade = exitFade(ctx);
  const gap = 22;
  const y = g.y + 132;
  const heroW = g.tall ? g.span : 896;
  const split = !g.tall && cards.length === 3;
  const heroH = g.tall ? 410 : split ? 390 : 624;
  const sideW = g.tall ? g.span : g.span - heroW - gap;
  const sideX = g.tall ? g.x : g.x + heroW + gap;
  const countP = enter(ctx, 0.12, 0.72);
  const orbit = enter(ctx, 0, 0.9) * 140;

  const heroBody =
    text(heroLabel, heroW - 140, 36, 'opacity:0.78;font-weight:650;letter-spacing:.03em') +
    text(
      formatCountUp(heroValue, countP),
      heroW - 96,
      g.tall || split ? 142 : 196,
      'font-weight:900;letter-spacing:-.04em;color:var(--base)',
    ) +
    (String(heroSub).trim() ? text(heroSub, heroW - 96, 32, 'opacity:0.84') : '');

  const hero = tile(
    'hero',
    [g.x, y, heroW, heroH],
    `border-radius:40px;padding:34px 44px;justify-content:space-between;background:radial-gradient(circle at 96% 6%,var(--key-ring) 0%,transparent ${(orbit + 140).toFixed(0)}px),var(--ink);color:var(--base);box-shadow:var(--shadow)`,
    heroBody,
  );

  const small = cards.map((raw, i) => {
    const [label, value, detail] = unpackCard(raw);
    const cardP = enter(ctx, 0.22 + i * 0.14, 0.65);
    const valText = formatCountUp(value, cardP);
    let rect;
    let compact = false;
    if (g.tall) {
      const startY = y + heroH + gap;
      const availH = g.bottom - startY;
      if (cards.length === 2) {
        const colW = Math.floor((g.span - gap) / 2);
        rect = [g.x + i * (colW + gap), startY, colW, Math.min(360, availH)];
        compact = true;
      } else {
        const topH = Math.floor((availH - gap) * 0.48);
        const botH = availH - gap - topH;
        const colW = Math.floor((g.span - gap) / 2);
        if (i === 0) rect = [g.x, startY, g.span, topH];
        else {
          rect = [g.x + (i - 1) * (colW + gap), startY + topH + gap, colW, botH];
          compact = true;
        }
      }
    } else if (split && i === 2) {
      rect = [g.x, y + heroH + gap, heroW, g.bottom - y - heroH - gap];
    } else {
      const cardH = Math.floor((g.bottom - y - gap) / 2);
      rect = [sideX, y + i * (cardH + gap), sideW, cardH];
    }
    const w = rect[2];
    const body = compact
      ? `<div style="display:flex;flex-direction:column;justify-content:space-between;height:100%">` +
        `${text(label, w - 56, 30, 'color:var(--soft);font-weight:700')}` +
        `${text(valText, w - 56, 68, 'color:var(--ink);font-weight:900;letter-spacing:-.03em')}` +
        `${text(detail, w - 56, 26, 'color:var(--soft)')}</div>`
      : `<div class="row"><div>${text(label, w * 0.42, 34, 'font-weight:750')}${text(detail, w * 0.42, 26, 'color:var(--soft);margin-top:12px')}</div>${text(valText, w * 0.44, 74, 'color:var(--key);font-weight:900;letter-spacing:-.03em')}</div>`;
    const card = tile(
      'card-' + i,
      rect,
      'background:var(--surface);border:1.5px solid var(--border);border-radius:30px;padding:28px 32px;box-shadow:var(--shadow)',
      body,
    );
    return pop(ctx, card, 0.14 + 0.12 * i, 18);
  });

  return [
    tile(
      'title',
      [g.x, g.y, g.span, 114],
      `font-weight:900;letter-spacing:-.02em;opacity:${fade.toFixed(3)}`,
      text(title, g.span, 78),
    ),
    pop(ctx, hero, -0.04, 16),
    ...small,
  ];
}
