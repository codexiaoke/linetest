// 问题、命中段落与回答均为作者提供的示例；画件本身不联网，不模拟相似度分数。
function layout(ctx, g) {
  const { bg, fg, key, mid, p } = phase(ctx);
  const { question, evidence, answer } = ctx.props;
  const scan = ctx.motion.smoothstep(0, 0.53, p);
  const found = ctx.motion.smoothstep(0.37, 0.59, p);
  const show = ctx.motion.smoothstep(0.64, 0.87, p);
  const pages = repeat(7, (i) => {
    const angle = (i - 3) * 11 * (1 - 0.4 * found);
    const x = 415 + (i - 3) * 94;
    const y = 335 + Math.abs(i - 3) * 14;
    const paper =
      shape([-105, -118, 210, 240], 16, mid, { line: key }) +
      repeat(6, (j) => block(-73, -71 + 24 * j, j % 3 === 0 ? 83 : 145, 9, fg));
    return at(x, y, group(`rotate(${round(angle)})`, fadeIn(0.8 - 0.48 * found, paper)));
  });
  const beam = fadeIn(
    1 - found,
    at(55 + 735 * scan, 175, block(0, 0, 6, 330, key) + fadeIn(0.19, block(-19, 0, 45, 330, key))),
  );
  const excerpt = at(
    420,
    381 - 47 * found,
    fadeIn(
      found,
      shape([-363, -108, 726, 216], 24, key) +
        glyph('命中原文', [-313, -48, 420, 31], bg, { anchor: 'start' }) +
        glyph(evidence, [-313, 30, 632, 54], bg, { anchor: 'start' }),
    ),
  );
  const title = glyph(question, [420, 68, 805, 57], fg);
  const response = fadeIn(
    show,
    at(0, 24 * (1 - show), glyph(answer, [420, 608, 810, 62], fg) + stroke('M309 676H531', key, 7)),
  );
  const art = repeat(36, (i) =>
    group(
      `rotate(${i * 4} ${g.w - 98} ${g.h - 103})`,
      `<ellipse cx="${g.w - 98}" cy="${g.h - 103}" rx="523" ry="146" fill="none" stroke="${key}" stroke-width="2" opacity=".15"/>`,
    ),
  );
  const emblem = repeat(3, (i) =>
    shape([2 + i * 17, 3, 32, 46], 4, i === 2 ? key : bg, { line: key, size: 3 }),
  );
  return lesson(ctx, g, title + pages + beam + excerpt + response, {
    background: art,
    emblem: emblem,
  });
}
