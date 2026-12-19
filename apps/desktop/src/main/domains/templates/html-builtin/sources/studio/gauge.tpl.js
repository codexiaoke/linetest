// 百分比用百格图，最后一格也按小数比例填充。没有分母时只画等距装饰条。
function layout(ctx, g) {
  const { bg, fg, key, mid, p, variant } = phase(ctx);
  const { w, h, tall } = g;
  const number = parseMetricValue(ctx.props.title);
  const fill = ctx.motion.smoothstep(0, 0.72, p);
  const ratio =
    number && number.unit === '%' && ['', '+'].includes(number.prefix) && number.value <= 100;
  const amount = ratio ? number.value * fill : 0;
  const line = variant === 'line';
  const marks = ratio
    ? repeat(100, (i) => {
        const x = (i % 10) * 82,
          y = Math.floor(i / 10) * 82;
        const progress = Math.min(1, Math.max(0, amount - i));
        const height = line ? 20 : 76;
        return block(x, y, 76, height, mid) + block(x, y, 76 * progress, height, key);
      })
    : repeat(14, (i) => block(i * 58, 0, line ? 13 : 42, 820 * fill, i % 2 ? key : fg));
  const grid = group(tall ? 'translate(127 800)' : 'translate(979 130)', marks);
  const bar = group(
    tall ? 'translate(125 96)' : 'translate(131 111)',
    block(0, 0, 814, 5, fg) +
      dot(24, 52, 23, key) +
      repeat(3, (i) => block(730 + 31 * i, 33, 11, 42, fg)),
  );
  const label = formatCountUp(ctx.props.title, fill).replace(/ (?=%)/, '');
  const rule = block(tall ? 126 : 131, tall ? 690 : 780, 814, 3, fg);
  return poster(ctx, g, block(0, 0, w, h, bg) + grid + bar + rule, {
    rect: tall ? [116, 193, 821, 464] : [124, 189, 820, 514],
    align: 'left',
    label,
    style: 'font-family:Helvetica Neue,Arial,sans-serif;letter-spacing:.003em;font-weight:700',
    small: 'letter-spacing:.04em;font-weight:600',
  });
}
