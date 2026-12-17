function unpackPoint(raw) {
  if (raw && typeof raw === 'object') {
    return {
      text: String(raw.text || ''),
      detail: String(raw.detail || '').trim(),
      highlight: Boolean(raw.highlight),
    };
  }
  return { text: String(raw), detail: '', highlight: false };
}

function layout(ctx, g) {
  const { kicker = '', title, points, placement = 'top_right', revealMode = 'stagger' } = ctx.props;
  const p = enter(ctx, 0.02, 0.34);
  if (p <= 0) return [];
  const fade = exitFade(ctx);
  const op = Math.max(0.12, p * fade);
  const hasKicker = String(kicker).trim().length > 0;
  const isBottom = placement === 'bottom_card';

  if (isBottom) {
    const w = g.tall ? g.span : 1080;
    const x = g.x + (g.span - w) / 2;
    const cols = !g.tall && points.length >= 2 ? points.length : g.tall && points.length === 4 ? 2 : 1;
    const rowCount = Math.ceil(points.length / cols);
    const rowH = g.tall ? 72 : 84;
    const headerH = 66;
    const h = headerH + rowCount * rowH + Math.max(0, rowCount - 1) * 12 + 54;
    const y = g.bottom - h - 8 + 20 * (1 - p);
    const cellW = Math.floor((w - 72 - (cols - 1) * 18) / cols);
    const cells = points
      .map((raw, i) => {
        const pt = unpackPoint(raw);
        const a = revealMode === 'all' ? p : enter(ctx, 0.14 + i * 0.16, 0.28);
        if (a <= 0) return `<div style="width:${cellW}px;height:${rowH}px"></div>`;
        const num = `<span class="mono" style="color:var(--key);font-size:24px;font-weight:800;flex-shrink:0">0${i + 1}</span>`;
        const main = text(pt.text, cellW - 76, 30, `font-weight:${pt.highlight ? 850 : 700}`);
        return `<div class="hstack" style="width:${cellW}px;height:${rowH}px;padding:0 18px;border-radius:16px;background:${pt.highlight ? 'var(--key-soft)' : 'var(--wash)'};border:1px solid ${pt.highlight ? 'var(--key-ring)' : 'var(--border)'};gap:14px;opacity:${Math.max(0.12, a).toFixed(3)}">${num}${main}</div>`;
      })
      .join('');
    const head =
      `<div class="hstack" style="justify-content:space-between;margin-bottom:16px">` +
      `${text(title, w - 260, 40, 'font-weight:900')}` +
      `${hasKicker ? `<span class="pill" style="font-size:22px">${esc(kicker)}</span>` : ''}</div>`;
    return [
      tile(
        'margin-note',
        [x, y, w, h],
        `justify-content:flex-start;background:var(--glass);border:1.5px solid var(--border);border-top:7px solid var(--key);border-radius:26px;padding:24px 32px;box-shadow:var(--shadow);opacity:${op.toFixed(3)}`,
        head + `<div style="display:flex;flex-wrap:wrap;gap:12px 18px">${cells}</div>`,
      ),
    ];
  }

  const w = g.tall ? 388 : 520;
  const rowH = g.tall ? 82 : 86;
  const headerH = hasKicker ? 132 : 96;
  const h = headerH + points.length * rowH + 24;
  const x = placement.endsWith('left') ? g.x : g.x + g.span - w;
  const y = placement.startsWith('top') ? g.y : g.tall ? 540 : 244;
  const rows = points
    .map((raw, i) => {
      const pt = unpackPoint(raw);
      const a = revealMode === 'all' ? p : enter(ctx, 0.16 + i * 0.18, 0.28);
      if (a <= 0) return `<div style="height:${rowH}px;border-top:1.5px solid var(--border)"></div>`;
      const num = `<span class="mono" style="color:var(--key);font-size:24px;font-weight:800;flex-shrink:0">0${i + 1}</span>`;
      const label = text(pt.text, w - 122, 34, `font-weight:${pt.highlight ? 850 : 650}`);
      const sub = pt.detail ? text(pt.detail, w - 122, 22, 'color:var(--soft);margin-top:4px') : '';
      return (
        `<div class="hstack" style="height:${rowH}px;border-top:1.5px solid var(--border);gap:16px;padding:0 6px;border-radius:12px;background:${pt.highlight ? 'var(--key-soft)' : 'transparent'};opacity:${Math.max(0.12, a).toFixed(3)}">` +
        `${num}<div>${label}${sub}</div></div>`
      );
    })
    .join('');

  return [
    tile(
      'margin-note',
      [x, y + 22 * (1 - p), w, h],
      `background:var(--glass);border:1.5px solid var(--border);border-top:8px solid var(--key);border-radius:24px;padding:22px 26px 14px;box-shadow:var(--shadow);opacity:${op.toFixed(3)}`,
      (hasKicker ? text(kicker, w - 56, 24, 'color:var(--key);font-weight:750;letter-spacing:.04em') : '') +
        text(title, w - 56, 48, `font-weight:900;margin:${hasKicker ? '8px' : '0'} 0 18px`) +
        rows,
    ),
  ];
}
