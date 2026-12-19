// 先从共同提交分叉，再分别提交。只有 merge 模式才补第二条父线及合并节点。
function layout(ctx, g) {
  const { bg, mid, fg, key, p } = phase(ctx);
  const { base, branch, outcome } = ctx.props;
  const merged = outcome === 'merge';
  const rise = (a, b) => ctx.motion.smoothstep(a, b, p);
  const fork = 'M175 201C315 201 224 470 382 470H560';
  const join = 'M560 470C715 470 630 201 767 201';
  const track =
    stroke(merged ? 'M68 201H767' : 'M68 201H560', mid, 20) +
    sweep('M68 201H560', 18, fg, rise(0, 0.57)) +
    sweep(fork, 18, key, rise(0.09, 0.59)) +
    (merged
      ? sweep(join, 18, key, rise(0.61, 0.9)) + sweep('M560 201H767', 18, fg, rise(0.61, 0.9))
      : '');
  const node = (x, y, c, a) =>
    at(x, y, group(`scale(${a})`, dot(0, 0, 45, c) + dot(0, 0, 27, bg) + dot(0, 0, 15, c)));
  const points =
    node(175, 201, fg, rise(0, 0.14)) +
    node(382, 470, key, rise(0.31, 0.43)) +
    node(560, 201, fg, rise(0.46, 0.58)) +
    node(560, 470, key, rise(0.49, 0.61)) +
    (merged ? node(767, 201, key, rise(0.84, 0.95)) : '');
  const labels =
    glyph(base, [43, 76, 490, 57], fg, { anchor: 'start', mono: true }) +
    glyph(branch, [200, 596, 580, 56], key, { anchor: 'start', mono: true });
  const badge =
    merged && p > 0.84
      ? shape([573, 31, 246, 88], 44, key) + glyph('合并提交', [696, 74, 203, 38], bg)
      : '';
  const art = repeat(21, (i) =>
    stroke(
      `M-15 ${g.h - 415 + i * 14}C${g.w * 0.6} ${g.h - 440 + i * 15} ${g.w * 0.4} ${g.h + 160 - i * 15} ${g.w + 100} ${g.h - 290 + i * 14}`,
      key,
      3,
      0.13,
    ),
  );
  const emblem =
    stroke('M10 10V46M10 37Q48 37 48 10', key, 6) +
    dot(10, 10, 9, key) +
    dot(48, 10, 9, key) +
    dot(10, 44, 9, key);
  return lesson(ctx, g, track + points + labels + badge, { background: art, emblem: emblem });
}
