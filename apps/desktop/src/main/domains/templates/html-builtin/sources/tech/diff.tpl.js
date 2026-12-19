// 只排版两组表达式及预先核实的值，不执行用户代码。
function layout(ctx, g) {
  const { bg, fg, mid, key, p } = phase(ctx);
  const { example, before, after, beforeResult, afterResult } = ctx.props;
  const smooth = ctx.motion.smoothstep;
  const red = isDarkHex(bg) ? '#ff818c' : '#be2b40';
  const row = (value, result, plus) => {
    const color = plus ? key : red;
    const a = smooth(plus ? 0.38 : 0.02, plus ? 0.57 : 0.21, p);
    const b = smooth(plus ? 0.62 : 0.22, plus ? 0.81 : 0.36, p);
    const bar =
      shape([0, 0, 832, 204], 24, ctx.motion.mixHex(bg, color, 0.12)) + block(0, 22, 8, 160, color);
    const op = glyph(plus ? '+' : '−', [55, 102, 54, 60], color);
    const code = glyph(value, [104, 101, 493, 64], fg, { anchor: 'start', mono: true });
    const tag =
      shape([616, 22, 194, 160], 16, color) +
      glyph(result, [713, 102, 168, 70], isDarkHex(color) ? '#fff' : '#111', {
        anchor: 'middle',
        mono: true,
      });
    return at(
      4,
      plus ? 410 : 184,
      fadeIn(0.12 + 0.88 * a, bar + op + at(0, 15 * (1 - a), code)) + fadeIn(b, tag),
    );
  };
  const prompt =
    glyph('›', [47, 88, 65, 82], key) +
    glyph(example, [98, 89, 690, 54], fg, { anchor: 'start', mono: true });
  const brackets = stroke('M18 7L1 26L18 45M66 7L83 26L66 45M51 4L32 50', key, 7);
  const art =
    repeat(24, (i) => stroke(`M${-640 + i * 80} ${g.h + 120}l550 -580`, mid, 20, 0.38)) +
    at(
      g.w - 110,
      140,
      repeat(18, (i) => block(-i * 18, 0, 6, 50 + (i % 4) * 13, mid)),
    );
  return lesson(ctx, g, prompt + row(before, beforeResult, false) + row(after, afterResult, true), {
    background: art,
    emblem: brackets,
  });
}
