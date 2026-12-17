function unpackMetrics(rawList) {
  const items = rawList.map((entry) => {
    if (entry && typeof entry === 'object') {
      return {
        name: String(entry.name || ''),
        value: String(entry.value || ''),
        ratio: typeof entry.ratio === 'number' ? entry.ratio : null,
      };
    }
    const [name, value] = String(entry).split('|');
    if (!name || !value) throw new Error('技术参数须填写指标与读数');
    return { name: name.trim(), value: value.trim(), ratio: null };
  });
  const parsed = items.map((item) => parseMetricValue(item.value));
  const numericValues = parsed.filter((p) => p && p.value > 0).map((p) => p.value);
  const sameUnit =
    parsed.length > 1 &&
    parsed.every((p) => p && p.unit === parsed[0].unit && p.prefix === parsed[0].prefix);
  const maxVal = sameUnit && numericValues.length ? Math.max(...numericValues) : 0;

  return items.map((item, i) => {
    if (item.ratio !== null) return { ...item, amount: Math.max(0.08, Math.min(1, item.ratio)) };
    const p = parsed[i];
    if (p && p.unit === '%') return { ...item, amount: Math.max(0.08, Math.min(1, p.value / 100)) };
    if (sameUnit && maxVal > 0 && p) return { ...item, amount: Math.max(0.14, p.value / maxVal) };
    return { ...item, amount: 0.78 };
  });
}

function layout(ctx, g) {
  const { placement = 'right', moduleName, metrics, codeTag = '', countUp = true } = ctx.props;
  const p = enter(ctx, 0.02, 0.32);
  if (p <= 0) return [];
  const fade = exitFade(ctx);
  const op = Math.max(0.12, p * fade);
  const items = unpackMetrics(metrics);
  const hasCode = String(codeTag).trim().length > 0;

  if (placement === 'bottom_card') {
    const w = g.tall ? g.span : 1120;
    const x = g.x + (g.span - w) / 2;
    const cols = g.tall ? Math.min(2, items.length) : items.length;
    const rowCount = Math.ceil(items.length / cols);
    const cellH = g.tall ? 90 : 96;
    const h = 62 + rowCount * cellH + Math.max(0, rowCount - 1) * 12 + 44;
    const y = g.bottom - h - 8 + 18 * (1 - p);
    const cellW = Math.floor((w - 64 - (cols - 1) * 18) / cols);
    const cells = items
      .map((item, i) => {
        const t = enter(ctx, 0.1 + i * 0.12, 0.56);
        const shown = countUp ? formatCountUp(item.value, t) : item.value;
        return (
          `<div style="width:${cellW}px;padding:12px 14px;border-radius:16px;background:var(--wash);border:1px solid var(--border)">` +
          `<div class="row">${text(item.name, cellW * 0.44, 24, 'color:var(--soft);font-weight:650')}<span class="mono" style="font-size:${fit(shown, cellW * 0.46, 30)}px;color:var(--key);font-weight:800">${esc(shown)}</span></div>` +
          `<div style="height:6px;border-radius:999px;margin-top:12px;background:linear-gradient(90deg,var(--key) ${(100 * t * item.amount).toFixed(1)}%,var(--line) 0)"></div></div>`
        );
      })
      .join('');
    const head =
      `<div class="row" style="margin-bottom:14px">${text(moduleName, w - 260, 34, 'font-weight:850')}` +
      `${hasCode ? `<span class="mono" style="font-size:22px;color:var(--soft)">${esc(codeTag)}</span>` : '<span style="color:var(--hot);font-size:30px">⌁</span>'}</div>`;
    return [
      tile(
        'readout',
        [x, y, w, h],
        `justify-content:flex-start;background:var(--glass);border:1.5px solid var(--key-ring);border-radius:24px;padding:20px 28px;box-shadow:var(--shadow);opacity:${op.toFixed(3)}`,
        head + `<div style="display:flex;flex-wrap:wrap;gap:12px 18px">${cells}</div>`,
      ),
    ];
  }

  const w = g.tall ? 386 : 482;
  const rowH = 96;
  const h = 112 + items.length * rowH + (hasCode ? 46 : 14);
  const x = placement === 'left' ? g.x : g.x + g.span - w;
  const y = g.tall ? 430 : 168 + 20 * (1 - p);
  const rows = items
    .map((item, i) => {
      const t = enter(ctx, 0.1 + i * 0.14, 0.56);
      const shown = countUp ? formatCountUp(item.value, t) : item.value;
      return (
        `<div style="height:${rowH}px;padding-top:18px;border-top:1.5px solid var(--border)">` +
        `<div class="row">${text(item.name, w * 0.42, 28, 'color:var(--soft);font-weight:650')}<span class="mono" style="font-size:${fit(shown, w * 0.44, 34)}px;color:var(--key);font-weight:800">${esc(shown)}</span></div>` +
        `<div style="height:7px;border-radius:999px;margin-top:14px;background:linear-gradient(90deg,var(--key) ${(100 * t * item.amount).toFixed(1)}%,var(--line) 0)"></div></div>`
      );
    })
    .join('');
  const header = `<div class="row" style="margin-bottom:14px">${text(moduleName, w - 120, 38, 'font-weight:850')}<span style="color:var(--hot);font-size:34px">⌁</span></div>`;
  const footer = hasCode
    ? `<div class="mono" style="margin-top:8px;font-size:${fit(codeTag, w - 56, 24)}px;color:var(--soft)">${esc(codeTag)}</div>`
    : '';
  return [
    tile(
      'readout',
      [x, y, w, h],
      `background:var(--glass);padding:22px 26px;border:1.5px solid var(--key-ring);border-radius:24px;box-shadow:var(--shadow);opacity:${op.toFixed(3)}`,
      header + rows + footer,
    ),
  ];
}
