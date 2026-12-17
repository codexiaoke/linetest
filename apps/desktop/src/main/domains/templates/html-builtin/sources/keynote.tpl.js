// 仅对同单位且非负的数值做比例尺编码，异单位或文本展示等长揭示条。
function shares(a, b) {
  const left = parseMetricValue(a);
  const right = parseMetricValue(b);
  if (left && right && left.prefix === right.prefix && left.unit === right.unit) {
    const max = Math.max(Math.abs(left.value), Math.abs(right.value));
    if (max > 0) return [Math.abs(left.value) / max, Math.abs(right.value) / max];
  }
  return [1, 1];
}

function layout(ctx, g) {
  const {
    eyebrow = '',
    beforeLabel,
    beforeValue,
    afterLabel,
    afterValue,
    deltaTag = '',
    caption = '',
  } = ctx.props;
  const fade = exitFade(ctx);
  const ratios = shares(beforeValue, afterValue);
  const hasEyebrow = String(eyebrow).trim().length > 0;
  const hasDelta = String(deltaTag).trim().length > 0;
  const hasCaption = String(caption).trim().length > 0;
  const topY = g.y + (hasEyebrow ? 148 : 28);
  const w = g.tall ? g.span : 792;
  const cardH = g.tall ? 336 : 410;
  const afterBeat = enter(ctx, 0.46, 0.56);
  const beforeBeat = enter(ctx, 0.04, 0.44);
  const items = [];

  if (hasEyebrow) {
    items.push(
      tile(
        'deck',
        [g.x, g.y, g.span, 116],
        `font-weight:850;letter-spacing:-.02em;opacity:${fade.toFixed(3)}`,
        text(eyebrow, g.span, 64),
      ),
    );
  }

  [beforeValue, afterValue].forEach((value, i) => {
    const x = g.x + (g.tall ? 0 : i * (g.span - w));
    const y = topY + (g.tall ? i * (cardH + 26) : 0);
    const p = i ? afterBeat : beforeBeat;
    const spotlight = i ? 1 : 1 - 0.24 * afterBeat;
    const shown = formatCountUp(value, p);
    const barColor = i ? 'var(--key)' : 'var(--soft)';
    const bar = `<div style="height:16px;border-radius:999px;background:linear-gradient(90deg,${barColor} ${(100 * ratios[i] * p).toFixed(1)}%,var(--line) 0)"></div>`;
    const cardStyle = i
      ? `justify-content:space-between;padding:34px 40px;border-radius:34px;background:var(--surface);border:2px solid var(--key-ring);box-shadow:var(--shadow);opacity:${Math.max(0.15, (0.3 + 0.7 * p) * fade).toFixed(3)}`
      : `justify-content:space-between;padding:34px 40px;border-radius:34px;background:var(--wash);border:1.5px solid var(--border);opacity:${Math.max(0.15, spotlight * fade).toFixed(3)}`;
    items.push(
      tile(
        'value-' + i,
        [x, y, w, cardH],
        cardStyle,
        text(i ? afterLabel : beforeLabel, w - 80, 36, `color:${i ? 'var(--key)' : 'var(--soft)'};font-weight:750`) +
          text(
            shown,
            w - 80,
            i ? (g.tall ? 140 : 180) : 132,
            `font-weight:${i ? 900 : 500};letter-spacing:-.035em;color:${i ? 'var(--ink)' : 'var(--soft)'}`,
          ) +
          bar,
      ),
    );
  });

  if (hasDelta) {
    const deltaTile = tile(
      'delta',
      [g.x, g.bottom - (hasCaption ? 152 : 96), g.span, 82],
      '',
      `<span class="pill" style="font-size:${fit(deltaTag, g.span - 110, 40)}px;box-shadow:var(--shadow)">${esc(deltaTag)}</span>`,
    );
    const popped = pop(ctx, deltaTile, 0.72, 16);
    if (popped) items.push(popped);
  }

  if (hasCaption) {
    items.push(
      tile(
        'caption',
        [g.x, g.bottom - 52, g.span, 52],
        `color:var(--soft);opacity:${fade.toFixed(3)}`,
        text(caption, g.span, 32),
      ),
    );
  }

  return items;
}
