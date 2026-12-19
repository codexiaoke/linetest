// 沿地平线排三层景深，光束绕灯室转动，海面倒影随海浪分段。
function layout(ctx, g) {
  const { bg, mid, fg, key, p, t, variant } = phase(ctx);
  const { w, h, tall } = g;
  const shore = tall ? 1270 : 732;
  const x = tall ? 757 : 1470;
  const mix = ctx.motion.mixHex;
  const sky = `<defs><linearGradient id="beam"><stop stop-color="${fg}" stop-opacity="0"/><stop offset="1" stop-color="${fg}"/></linearGradient>${ramp('sky', [bg, mid, mix(mid, key, 0.64), key], 'x2="0" y2="1"')}${ramp('sea', [mid, bg, bg], 'x2="0" y2="1"')}</defs>
 <rect width="${w}" height="${shore}" fill="url(#sky)"/>
 <rect y="${shore}" width="${w}" height="${h - shore}" fill="url(#sea)"/>`;
  const stars = repeat(65, (i) =>
    dot((i * 427) % w, (i * 239) % (shore - 245), 1.6 + sin(t + i * 7), fg),
  );
  const moons = group(
    `translate(${x - 377} ${shore - 363 - 58 * p})`,
    variant === 'stars'
      ? spark(0, 0, 37, key)
      : variant === 'crescent'
        ? path('M33 -100A105 105 0 1 1 -100 33A95 95 0 0 0 33 -100Z', fg)
        : dot(0, 0, 105, fg),
  );
  const rock = group(
    `translate(${x} ${shore})`,
    path(
      'M-2000 0v-53l130 -32 132 20 80 -25 93 40 216 50M-823 0l133 -34 100 -8 74 13 121 -33 45 8 82 -7 118 61',
      mid,
    ) +
      path(
        'M-2000 0l50 -144 260 77 79 -20 83 61 157 26M-353 38l94 -109 61 -19 37 -46 73 -11 53 -39 94 6 22 -12 93 45 66 -68 58 -16 67 -76 88 45 90 -3 181 -81L890 920H-10l-164 -633 36 -136 -87 -61Z',
        bg,
      ) +
      path(
        'M-354 38l95 -110 59 -19 39 -46 73 -11 52 -39 -24 32 -69 27 -50 57 -44 12 -85 107M-248 54l106 -104 -23 46 -39 24 -8 49M-75 -73l61 -75 -10 46',
        mid,
      ),
  );
  const waves = repeat(93, (i) => {
    const y = (i * 71) % (h - shore);
    const xx = ((i * 137) % (x - 260)) + 28 * sin(i + t);
    return stroke(`M${round(xx)} ${y + shore}h${22 + (i % 7) * 16}`, i % 4 ? fg : key, 2, 0.28);
  });
  const reflection = repeat(29, (i) =>
    stroke(
      `M${round(x - 410 + sin(t * 2 + i * 11) * 56)} ${shore + 3 + i * 7}h${18 + (i % 6) * 9}`,
      key,
      3,
      1 - i / 30,
    ),
  );
  const tower = group(
    `translate(${x} ${shore - 481})`,
    path('M-31 32h62l25 283H-56Z', fg) +
      path('M0 32h31l25 283H0Z', mix(mid, bg, 0.35)) +
      path('M-34 70h68l5 59h-78ZM-45 195h90l6 64h-102Z', mix(key, '#ad2119', 0.62)) +
      path(
        'M-11 -14L-1210 -170V129L-11 16Z',
        'url(#beam)',
        `opacity=".53" transform="rotate(${round(-5 + sin(t) * 16)})"`,
      ) +
      path('M-54 35v-14H-33v-48h-13L0 -62L46 -27h-13v48h21v14M-16 284h20v31h-20', bg) +
      path('M-25 -21h50v36h-50', key) +
      stroke('M0 -60v-26M-54 23V3H54v20', bg, 4) +
      spark(-4, -4, 38 + 14 * cos(t), fg) +
      repeat(3, (i) => path(`M-16 ${58 + i * 81}h9v18h-9Z`, bg)),
  );
  const birds = repeat(4, (i) =>
    group(
      `translate(${x - 480 + i * 76 + 95 * p} ${shore - 209 - (i % 2) * 28 - i * 13}) scale(${1 - i * 0.13})`,
      stroke(`M-25 -8Q-8 ${round(8 * sin(t * 3 + i))} 0 7Q9 -11 27 -10`, bg, 4),
    ),
  );
  return poster(ctx, g, sky + stars + moons + waves + reflection + rock + tower + birds, {
    rect: tall ? [84, 206, 854, 260] : [140, 195, 740, 265],
    tracking: 0.045,
    style: 'font-family:serif;font-weight:700',
    small: 'font-weight:500',
  });
}
