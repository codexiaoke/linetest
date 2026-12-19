// 单批 FIFO 示意，剩余数量由实际入队数减去已出队数，容量大于任务数时不会出现负数。
function layout(ctx, g) {
  const { bg, fg, mid, key, p } = phase(ctx);
  const { task, batch, capacity } = ctx.props;
  // 作品变量解析发生在物化之后，绘制前再次限制票据数。
  if (![batch, capacity].every((n) => Number.isInteger(n) && n >= 1 && n <= 10)) {
    throw new Error('入队数与出队上限须为 1 到 10 的整数');
  }
  const released = Math.min(batch, capacity);
  const take = ctx.motion.smoothstep(0.35, 0.93, p) * released;
  const sent = Math.floor(take);
  const incoming = ctx.motion.smoothstep(0, 0.33, p) * batch;
  const received = Math.min(batch, Math.floor(incoming));
  const tickets = repeat(batch, (i) => {
    const a = Math.max(0, Math.min(1, incoming - i));
    const b = Math.max(0, Math.min(1, take - i));
    const x = 6 + (i - take) * 82;
    const paper =
      shape([0, 0, 73, 212], 12, key) +
      dot(0, 150, 8, bg) +
      dot(73, 150, 8, bg) +
      repeat(7, (j) => block(5 + j * 10, 149, 5, 2, bg)) +
      glyph(i + 1, [37, 61, 64, 39], bg, { anchor: 'middle', mono: true }) +
      repeat(9, (j) => block(11 + j * 6, 173, 2 + (j % 3), 22, bg));
    return fadeIn(a * (1 - b), at(x, 382 + 90 * b - 72 * (1 - a), paper));
  });
  const track =
    stroke('M0 348H830M0 630H830', fg, 4, 0.8) +
    repeat(32, (i) => stroke(`M${i * 26} 659l12 -15`, fg, 4, 0.5));
  const count = glyph(received - sent, [0, 155, 326, 276], key, { anchor: 'start', mono: true });
  const label =
    glyph(task + '待处理', [827, 101, 450, 59], fg, { anchor: 'end' }) +
    glyph('入队 ' + received + '   /   出队 ' + sent, [827, 223, 472, 40], fg, { anchor: 'end' });
  const art = repeat(13, (i) =>
    stroke(
      `M-20 ${g.h - 115 - i * 24} L${g.w * 0.53} ${g.h - 115 - i * 24} l110 -110 H${g.w + 10}`,
      mid,
      12,
      0.56,
    ),
  );
  const emblem = repeat(3, (i) => stroke(`M${i * 32 + 24} 5 l-19 21 19 21`, key, 9));
  return lesson(ctx, g, track + tickets + count + label, { background: art, emblem: emblem });
}
