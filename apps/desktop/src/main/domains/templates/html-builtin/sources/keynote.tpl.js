// 仅对同单位、非负的数值做长度编码，其他文案只画等长的揭示线。
function shares(a, b) {
  const parse = (v) =>
    String(v)
      .trim()
      .match(/^(\d+(?:\.\d+)?)\s*([^\d]*)$/);
  const left = parse(a),
    right = parse(b);
  if (left && right && left[2] === right[2]) {
    const max = Math.max(Number(left[1]), Number(right[1]));
    if (max > 0) return [Number(left[1]) / max, Number(right[1]) / max];
  }
  return [1, 1];
}

function layout(ctx, g) {
  const { eyebrow, beforeLabel, beforeValue, afterLabel, afterValue, deltaTag, caption } =
    ctx.props;
  const ratios = shares(beforeValue, afterValue);
  const w = g.tall ? g.span : 766;
  const values = [beforeValue, afterValue].map((value, i) => {
    const x = g.x + (g.tall ? 0 : i * 906);
    const y = g.y + (g.tall ? 188 + i * 354 : 170);
    const p = ctx.motion.beat(ctx.progress, 0.14 * i, 0.36);
    const color = i ? 'var(--key)' : 'var(--soft)';
    const bar = `<div style="height:18px;border-radius:9px;background:linear-gradient(90deg,${color} ${100 * ratios[i] * p}%,var(--line) 0)"></div>`;
    return tile(
      'value-' + i,
      [x, y, w, g.tall ? 322 : 380],
      'justify-content:space-between;padding-top:10px',
      text(i ? afterLabel : beforeLabel, w, 42, 'color:var(--soft)') +
        text(
          value,
          w,
          i ? (g.tall ? 150 : 192) : 140,
          `font-weight:${i ? 850 : 450};color:${i ? 'var(--ink)' : color};transform:translateY(${12 * (1 - p)}px)`,
        ) +
        bar,
    );
  });
  return [
    tile('deck', [g.x, g.y, g.span, 120], 'font-weight:750', text(eyebrow, g.span, 68)),
    ...values,
    tile(
      'delta',
      [g.x, g.bottom - 156, g.span, 82],
      '',
      `<span class="pill" style="font-size:${fit(deltaTag, g.span - 110, 42)}px">${esc(deltaTag)}</span>`,
    ),
    tile(
      'caption',
      [g.x, g.bottom - 52, g.span, 52],
      'color:var(--soft)',
      text(caption, g.span, 33),
    ),
  ];
}
