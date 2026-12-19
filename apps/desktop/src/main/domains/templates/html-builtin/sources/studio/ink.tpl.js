function inkBranch(plum, fg, key) {
  const limb = stroke(
    'M473 -614Q369 -253 254 -135T51 249M296 -196Q118 -148 -21 -269M161 67Q274 -47 443 3',
    fg,
    9,
  );
  const flower =
    repeat(5, (i) => group(`rotate(${i * 72})`, dot(0, -18, 15, key))) + dot(0, 0, 6, fg);
  const leaves = repeat(4, (i) =>
    group(`rotate(${i * 31})`, path('M0 0Q-84 15 -142 106Q-116 16 0 0', fg)),
  );
  return (
    limb +
    [
      [279, -175],
      [73, -218],
      [141, 86],
      [353, -8],
      [83, 182],
      [364, -358],
    ]
      .map(([x, y], i) =>
        group(
          `translate(${x} ${y}) rotate(${i * 63}) scale(${0.7 + (i % 3) * 0.23})`,
          plum ? flower : leaves,
        ),
      )
      .join('')
  );
}
function layout(ctx, g) {
  const { key, bg, fg, t, variant, open, p } = phase(ctx);
  const feather =
    path('M0 0Q-102 -216 -322 -148Q-266 -127 -174 -50L-185 -35L-109 -9Z', fg) +
    path('M-8 0Q-165 -105 -214 -127Q-82 -148 0 -37Z', bg);
  const wing = group(`scale(1 ${round(0.52 + 0.45 * sin(3 * t))})`, feather);
  const bird = group(
    `translate(${round(-201 + 276 * p)} ${round(18 + 18 * cos(t))}) rotate(-12)`,
    stroke('M-30 0l-221 35M-35 -7l-192 15', fg, 5) +
      group('scale(.72 -.89) rotate(-25)', wing) +
      path(
        'M-149 10Q-66 -47 34 -12L125 -29L135 -18Q71 -6 45 10Q-19 39 -149 10',
        bg,
        `stroke="${fg}" stroke-width="3"`,
      ) +
      wing +
      path('M80 -18L121 -33L209 -34L130 -21Z', fg) +
      dot(121, -33, 8, key),
  );
  // 纸面由右向左揭开，边缘以多层不规则笔触扩散。远山固定，近枝与白鹤各自运动。
  const { w, h, tall } = g;
  const wash = ctx.motion.smoothstep(0, 0.56, p);
  const edge = w * (0.83 - 1.04 * wash);
  const fibres = repeat(12, (i) =>
    path(
      `M-320 0H${edge + i * 11}q${-145 + 9 * i} 296 0 555t0 552t0 600v250H-320Z`,
      bg,
      'opacity=".25"',
    ),
  );
  const paper = `<image href="${plate}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>`;
  const sun = dot(
    tall ? 580 : 1026,
    (tall ? 910 : 327) + 106 * (1 - open),
    tall ? 125 : 99,
    hexAlpha(key, 0.87),
  );
  const cranes = group(
    tall ? 'translate(492 990) scale(.64)' : 'translate(980 471) scale(.69)',
    bird + group('translate(210 176) scale(.57)', bird),
  );
  const leaves = group(
    `translate(${w - 281} 211) rotate(${-5 + sin(t) * 3}) scale(.74)`,
    inkBranch(variant === 'plum', fg, key),
  );
  const seal = group(
    tall ? 'translate(501 602)' : 'translate(419 686)',
    block(0, 0, 43, 48, key) + stroke('M6 6h31v36H6ZM7 20h21m-11 -14v28m9 -7h11', bg, 2),
  );
  return poster(ctx, g, paper + fibres + sun + cranes + leaves + seal, {
    rect: tall ? [95, 172, 826, 375] : [122, 231, 643, 420],
    tracking: 0.11,
    style: 'font-family:STKaiti,Kaiti SC,Songti SC,serif;font-weight:700',
    small: 'font-family:Songti SC,serif;letter-spacing:.43em;font-weight:500',
    reveal: 0.1 + 0.9 * ctx.motion.smoothstep(0.14, 0.58, p),
  });
}
