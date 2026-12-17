function unpackStep(step) {
  if (step && typeof step === 'object') {
    return { title: String(step.title || ''), detail: String(step.detail || '').trim() };
  }
  return { title: String(step), detail: '' };
}

function arrowSvg(vertical, length, t) {
  const fillPct = (100 * t).toFixed(1);
  if (vertical) {
    const lineH = Math.max(12, length - 12);
    const pulse =
      t > 0.03 && t < 0.97
        ? `<circle cx="14" cy="${(6 + (lineH - 8) * t).toFixed(1)}" r="6" fill="var(--hot)"/>`
        : '';
    return (
      `<svg width="28" height="${length}" viewBox="0 0 28 ${length}" style="display:block;overflow:visible">` +
      `<line x1="14" y1="0" x2="14" y2="${lineH}" stroke="var(--line)" stroke-width="4" stroke-linecap="round"/>` +
      `<line x1="14" y1="0" x2="14" y2="${(lineH * t).toFixed(1)}" stroke="var(--key)" stroke-width="4" stroke-linecap="round"/>` +
      `<path d="M7 ${lineH - 4} L14 ${length} L21 ${lineH - 4} Z" fill="${t > 0.82 ? 'var(--key)' : 'var(--line)'}"/>` +
      pulse +
      '</svg>'
    );
  }
  const lineW = Math.max(12, length - 12);
  const pulse =
    t > 0.03 && t < 0.97
      ? `<circle cx="${(6 + (lineW - 8) * t).toFixed(1)}" cy="14" r="6" fill="var(--hot)"/>`
      : '';
  return (
    `<svg width="${length}" height="28" viewBox="0 0 ${length} 28" style="display:block;overflow:visible">` +
    `<line x1="0" y1="14" x2="${lineW}" y2="14" stroke="var(--line)" stroke-width="4" stroke-linecap="round"/>` +
    `<line x1="0" y1="14" x2="${(lineW * t).toFixed(1)}" y2="14" stroke="var(--key)" stroke-width="4" stroke-linecap="round"/>` +
    `<path d="M${lineW - 4} 7 L${length} 14 L${lineW - 4} 21 Z" fill="${t > 0.82 ? 'var(--key)' : 'var(--line)'}"/>` +
    pulse +
    '</svg>'
  );
}

function layout(ctx, g) {
  const { title, steps, subtitle = '' } = ctx.props;
  const fade = exitFade(ctx);
  const n = steps.length;
  const hasSub = String(subtitle).trim().length > 0;
  const twoRows = !g.tall && n >= 5;
  const cols = twoRows ? Math.ceil(n / 2) : n;
  const topY = g.y + 150;
  const areaBottom = g.bottom - (hasSub ? 148 : 20);
  const areaH = areaBottom - topY;
  const gapX = g.tall ? 0 : twoRows ? 64 : 74;
  const gapY = g.tall ? Math.max(30, Math.min(48, Math.floor(areaH * 0.055))) : 48;
  const w = g.tall ? g.span : (g.span - gapX * (cols - 1)) / cols;
  const h = g.tall
    ? (areaH - gapY * (n - 1)) / n
    : twoRows
      ? (areaH - gapY) / 2
      : Math.min(312, areaH);
  const singleRowY = g.tall || twoRows ? topY : topY + Math.max(0, (areaH - h) / 2);
  const nodes = [];

  steps.forEach((raw, i) => {
    const { title: stepTitle, detail } = unpackStep(raw);
    const row = twoRows ? Math.floor(i / cols) : 0;
    const col = twoRows ? i % cols : i;
    const x = g.tall ? g.x : g.x + col * (w + gapX);
    const y = g.tall ? topY + i * (h + gapY) : singleRowY + row * (h + gapY);
    const segStart = 0.04 + (i * 0.64) / n;
    const a = ctx.motion.smoothstep(segStart, segStart + 0.14, ctx.progress);
    const isActive = a > 0.5;
    const borderColor = isActive ? 'var(--key)' : 'var(--border)';
    const numStyle = `font-size:${g.tall ? 34 : 38}px;font-weight:800;color:${isActive ? 'var(--key)' : 'var(--soft)'}`;
    const num = `<div class="mono" style="${numStyle}">0${i + 1}</div>`;
    const bodyWidth = w - (g.tall ? 156 : 52);
    const titleNode = text(stepTitle, bodyWidth, g.tall ? 44 : 46, 'font-weight:800');
    const detailNode = detail
      ? text(detail, bodyWidth, g.tall ? 26 : 28, 'color:var(--soft);margin-top:8px')
      : '';
    const inner = g.tall
      ? `<div class="hstack" style="gap:24px">${num}<div>${titleNode}${detailNode}</div></div>`
      : num + `<div style="margin-top:12px">${titleNode}${detailNode}</div>`;
    nodes.push(
      tile(
        'node-' + i,
        [x, y, w, h],
        `border:2.5px solid ${borderColor};border-radius:22px;padding:${g.tall ? '18px 26px' : '24px 26px'};justify-content:center;background:var(--surface);box-shadow:var(--shadow);opacity:${((0.52 + 0.48 * a) * fade).toFixed(3)}`,
        inner,
      ),
    );
    const nextSameRow = !g.tall && (!twoRows || col < cols - 1) && i < n - 1;
    const nextBelow = g.tall && i < n - 1;
    if (!nextSameRow && !nextBelow) return;
    const t = ctx.motion.segment(
      ctx.progress,
      segStart + 0.08,
      0.04 + ((i + 1) * 0.64) / n + 0.04,
    );
    const pos = nextBelow ? [x + w / 2 - 14, y + h, 28, gapY] : [x + w, y + h / 2 - 14, gapX, 28];
    nodes.push(
      tile(
        'bus-' + i,
        pos,
        `align-items:center;opacity:${fade.toFixed(3)}`,
        arrowSvg(nextBelow, nextBelow ? gapY : gapX, t),
      ),
    );
  });

  const result = [
    tile(
      'topic',
      [g.x, g.y, g.span, 126],
      `font-weight:900;letter-spacing:-.02em;opacity:${fade.toFixed(3)}`,
      text(title, g.span, 80),
    ),
    ...nodes,
  ];
  if (hasSub) {
    const end = ctx.motion.smoothstep(0.68, 0.86, ctx.progress);
    result.push(
      tile(
        'conclusion',
        [g.x, g.bottom - 118, g.span, 118],
        `border-left:10px solid var(--key);border-radius:0 20px 20px 0;padding:0 32px;background:var(--surface);border-top:1.5px solid var(--border);border-right:1.5px solid var(--border);border-bottom:1.5px solid var(--border);box-shadow:var(--shadow);opacity:${((0.46 + 0.54 * end) * fade).toFixed(3)}`,
        text(subtitle, g.span - 84, 42, 'font-weight:700'),
      ),
    );
  }
  return result;
}
