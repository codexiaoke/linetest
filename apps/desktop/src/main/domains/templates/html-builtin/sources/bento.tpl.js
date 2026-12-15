function layout(ctx, g) {
  const { title, heroLabel, heroValue, heroSub, cards } = ctx.props;
  const heroW = g.tall ? g.span : 906;
  const split = !g.tall && cards.length === 3;
  const heroH = g.tall ? 420 : split ? 390 : 618;
  const y = g.y + 142;
  const sideW = g.tall ? g.span : g.span - heroW - 24;
  const x = g.tall ? g.x : g.x + heroW + 24;
  const start = g.tall ? y + heroH + 24 : y;
  const h = (g.bottom - start + 22) / (g.tall ? cards.length : 2) - 22;
  const orbit = ctx.motion.beat(ctx.progress, 0, 0.42) * 140;
  const hero = tile(
    'hero',
    [g.x, y, heroW, heroH],
    `border-radius:44px;padding:36px 48px;justify-content:space-between;background:radial-gradient(circle at 97% 4%,transparent ${orbit}px,var(--key) ${orbit + 2}px ${orbit + 12}px,transparent ${orbit + 14}px),var(--ink);color:var(--base)`,
    text(heroLabel, heroW - 252, 42) +
      text(
        heroValue,
        heroW - 96,
        g.tall || split ? 142 : 200,
        'font-weight:800;letter-spacing:-.035em;color:var(--base)',
      ) +
      text(heroSub, heroW - 96, 34),
  );
  const small = cards.map((item, i) => {
    const [label, value, detail] = String(item).split('|');
    if (!label || !value || !detail) throw new Error('指标卡须填写标签、数值与说明');
    const below = split && i === 2;
    const w = below ? heroW : sideW;
    const rect = below
      ? [g.x, y + heroH + 24, w, g.bottom - y - heroH - 24]
      : [x, start + i * (h + 22), w, h];
    const card = tile(
      'card-' + i,
      rect,
      'background:var(--wash);border:2px solid var(--line);border-radius:32px;padding:32px',
      `<div class="row"><div>${text(label, w * 0.4, 34, 'font-weight:750')}${text(detail, w * 0.4, 27, 'color:var(--soft);margin-top:14px')}</div>${text(value, w * 0.45, 76, 'color:var(--ink);font-weight:800')}</div>`,
    );
    return pop(ctx, card, 0.06 * (i + 1), 18);
  });
  return [
    tile('title', [g.x, g.y, g.span, 124], 'font-weight:850', text(title, g.span, 84)),
    pop(ctx, hero, -0.03),
    ...small,
  ];
}
