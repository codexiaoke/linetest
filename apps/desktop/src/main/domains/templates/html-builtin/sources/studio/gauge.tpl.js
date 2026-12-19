// 只有百分比才有一整圈的分母。其他单位用对称的装饰刻度，避免暗示完成率。
function layout(ctx, g) {
  const { key, mid, fg, variant, p } = phase(ctx);
  const metric = parseMetricValue(ctx.props.title);
  const fill = ctx.motion.smoothstep(0, 0.69, p);
  const numeric =
    metric &&
    metric.unit === '%' &&
    metric.value >= 0 &&
    metric.value <= 100 &&
    metric.prefix !== '-';
  const ring = repeat(101, (i) => {
    const on = numeric
      ? i <= Math.round(metric.value * fill) && metric.value > 0 && fill > 0
      : Math.abs(i - 50) < fill * 51;
    const heavy = i % 10 === 0;
    return group(
      `rotate(${round(-136 + i * 2.72)})`,
      stroke(`M0 -409v${heavy ? 95 : 67}`, on ? key : mid, variant === 'line' ? 20 : 11) +
        (heavy ? stroke('M0 -449v22', fg, 5) : ''),
    );
  });
  const grid = repeat(32, (i) => stroke(`M${60 * i} 0v${g.h}M0 ${60 * i}h${g.w}`, mid, 1, 0.52));
  const meter = group(
    g.tall ? 'translate(536 912)' : 'translate(960 555)',
    ring + `<circle r="475" stroke="${key}" stroke-width="2" stroke-dasharray="2 12" fill="none"/>`,
  );
  const label = formatCountUp(ctx.props.title, fill).replace(/ (?=%)/, '');
  return poster(ctx, g, grid + meter, {
    rect: g.tall ? [212, 752, 648, 330] : [636, 389, 648, 330],
    label,
    style: 'letter-spacing:-.055em;font-weight:700',
    small: 'color:var(--key);font-weight:600;letter-spacing:.03em',
  });
}
