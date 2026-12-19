// 选雏菊时全版改成植物版画，避免玫瑰底片透出。
function daisies(ctx, g) {
  const { t, open, bg, fg, key } = phase(ctx);
  const petals = repeat(21, (i) =>
    group(
      `rotate(${(360 * i) / 21})`,
      path('M0 3C-62 -188 -11 -357 17 -301Q50 -227 0 3', fg) +
        stroke('M2 -68Q9 -129 1 -262', bg, 2, 0.27),
    ),
  );
  const seeds = repeat(116, (i) =>
    dot(Math.sqrt(i) * 7 * cos(2.4 * i), Math.sqrt(i) * 7 * sin(2.4 * i), 5, i % 3 ? key : bg),
  );
  const flower = petals + dot(0, 0, 81, key) + seeds;
  return (
    block(0, 0, g.w, g.h, bg) +
    repeat(3, (i) =>
      group(
        `translate(${[0.06, 0.87, 0.61][i] * g.w} ${[0.22, 0.81, 0.01][i] * g.h}) rotate(${round(24 * sin(t + i) + i * 80)}) scale(${[1.44, 1.29, 0.48][i] * (0.4 + 0.6 * open)})`,
        flower,
      ),
    )
  );
}
function layout(ctx, g) {
  const { w, h, tall } = g;
  const { bg, key, p, t, variant } = phase(ctx);
  const rose = variant === 'rose';
  const sheet = rose
    ? `<image width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="${plate}"/>`
    : daisies(ctx, g);
  const blinds = repeat(9, (i) => {
    const u = ctx.motion.smoothstep(i * 0.028, 0.26 + i * 0.028, p);
    return block((w * i) / 9, i % 2 ? 0 : h * u, w / 9 + 1, h * (1 - u), i % 3 ? bg : key);
  });
  const dew = rose
    ? repeat(16, (i) =>
        dot(
          (i * 479 + 80) % w,
          ((i * 347 + 35) % h) - 69 * p,
          1 + (i % 3),
          hexAlpha('#ffecd2', 0.43 + 0.35 * sin(t + i)),
        ),
      )
    : '';
  const angle = tall ? 60 : 25;
  const arc = group(
    `translate(${w / 2} ${h / 2}) rotate(${angle + 9 * sin(t)})`,
    repeat(
      2,
      (i) =>
        `<ellipse rx="${715 + i * 13}" ry="${328 + i * 14}" fill="none" stroke="${key}" stroke-opacity=".68" stroke-width="${1 + i}" stroke-dasharray="${3340 * ctx.motion.smoothstep(0.15, 0.8, p)} 3700"/>`,
    ) + spark(715 * cos(t + 0.5), 328 * sin(t + 0.5), 17, key),
  );
  const shade = rose ? block(0, 0, w, h, hexAlpha(bg, 0.21)) : '';
  return poster(ctx, g, sheet + shade + dew + arc + blinds, {
    rect: tall ? [91, 764, 844, 337] : [300, 372, 1320, 336],
    tracking: 0.1,
    style: 'font-family:Songti SC,Georgia,serif;font-weight:400;text-shadow:0 2px 25px #21070888',
    small: 'letter-spacing:.45em;font-weight:400',
    reveal: 0.06 + 0.94 * ctx.motion.smoothstep(0.29, 0.58, p),
  });
}
