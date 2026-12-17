function layout(ctx, g) {
  const { eyebrow = '', lines, accentWord = '', strikeLine = '', footnote = '' } = ctx.props;
  const rows = lines.map(String);
  const hasEyebrow = String(eyebrow).trim().length > 0;
  const hasStrike = String(strikeLine).trim().length > 0;
  const hasFoot = String(footnote).trim().length > 0;
  const topOffset = (hasEyebrow ? 84 : 12) + (hasStrike ? 86 : 0);
  const footReserve = hasFoot ? 82 : 12;
  const usable = g.bottom - g.y - topOffset - footReserve;
  const step = usable / rows.length;
  const matched = accentWord && rows.some((s) => s.includes(accentWord));
  const fade = exitFade(ctx);
  const result = [];

  if (hasEyebrow) {
    const rule = `<div style="height:6px;border-radius:999px;flex:1;margin:0 28px;background:linear-gradient(90deg,var(--key) ${(100 * ctx.progress).toFixed(1)}%,var(--line) 0)"></div>`;
    result.push(
      tile(
        'deck',
        [g.x, g.y, g.span, 68],
        `font-weight:750;opacity:${fade.toFixed(3)}`,
        `<div class="row">${text(eyebrow, g.span * 0.64, 34, 'color:var(--soft);letter-spacing:.04em')}${rule}<span class="mono" style="font-size:28px;color:var(--key)">0${rows.length}</span></div>`,
      ),
    );
  }

  if (hasStrike) {
    const strikeP = enter(ctx, 0.14, 0.32);
    const strikeW = Math.min(g.span, Math.max(320, g.span * 0.72));
    const strikeSize = fit(strikeLine, strikeW - 64, g.tall ? 44 : 48);
    const slash = `linear-gradient(var(--danger),var(--danger)) left 54%/${(100 * strikeP).toFixed(1)}% 6px no-repeat`;
    result.push(
      tile(
        'strike',
        [g.x, g.y + (hasEyebrow ? 82 : 8), g.span, 74],
        `opacity:${fade.toFixed(3)}`,
        `<div class="hstack" style="gap:16px"><span style="padding:6px 16px;border-radius:999px;background:var(--danger-soft);color:var(--danger);font-size:24px;font-weight:800">误区</span><span style="font-size:${strikeSize}px;font-weight:750;color:var(--soft);background:${slash};padding:0 6px">${esc(strikeLine)}</span></div>`,
      ),
    );
  }

  rows.forEach((s, i) => {
    const isPunch = matched ? s.includes(accentWord) : i === rows.length - 1;
    const word = matched ? accentWord : isPunch ? s : '';
    const cap = isPunch ? 236 : 190;
    const size = Math.min((step - 16) * (isPunch ? 0.68 : 0.58), fit(s, g.span * 0.88, cap));
    const delay = (hasStrike ? 0.22 : 0) + 0.16 * i;
    const sweep = enter(ctx, delay + 0.14, 0.36);
    const row = tile(
      'word-' + i,
      [g.x, g.y + topOffset + i * step, g.span, step - 12],
      `--emphasis:var(--key);font-weight:${isPunch ? 950 : 800};font-size:${size}px;letter-spacing:-.035em;text-align:${i % 2 ? 'right' : 'left'}`,
      `<div>${accent(s, word, sweep)}</div>`,
    );
    const popped = pop(ctx, row, i === 0 && !hasStrike ? -0.04 : delay, 18);
    if (popped) result.push(popped);
  });

  if (hasFoot) {
    const footOp = Math.max(0.15, enter(ctx, 0.28, 0.35) * fade);
    result.push(
      tile(
        'foot',
        [g.x, g.bottom - 64, g.span, 64],
        `color:var(--soft);border-top:1.5px solid var(--border);padding-top:10px;opacity:${footOp.toFixed(3)}`,
        text(footnote, g.span, 34, 'font-weight:500'),
      ),
    );
  }

  const pushP = enter(ctx, 0.1, dur(ctx) * 0.85);
  return {
    camera: { x: 0.5, y: 0.5 - 0.01 * pushP, zoom: 1 + 0.03 * pushP },
    items: result,
  };
}
