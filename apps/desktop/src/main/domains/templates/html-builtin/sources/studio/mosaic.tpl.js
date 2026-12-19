function layout(ctx, g) {
  const { key, bg, mid, fg, variant, t, open } = phase(ctx);
  const n = variant === 'eight' ? 8 : 12;
  const jewel = ctx.motion.mixHex(mid, '#2ccdd7', 0.7);
  const petal =
    path('M0 -64Q-205 -265 0 -480Q205 -265 0 -64Z', mid, `stroke="${key}" stroke-width="5"`) +
    path('M0 -139L-78 -290L0 -425L78 -290Z', jewel) +
    path('M0 -139V-426L78 -290Z', bg) +
    path('M0 -216L-36 -290L0 -374L36 -290Z', fg) +
    dot(0, -290, 28, key) +
    stroke('M0 -137L-78 -290L0 -429L78 -290Z', key, 5) +
    spark(0, -453, 16, fg);
  const flower = (size, angle) =>
    group(
      `rotate(${round(angle)}) scale(${size})`,
      repeat(n, (i) => group(`rotate(${(360 * i) / n}) scale(${n === 12 ? 0.7 : 1} 1)`, petal)),
    );
  const dial = group(
    g.tall ? 'translate(541 1079)' : 'translate(1358 540) scale(.86)',
    flower(1.41, 7 * t) +
      flower(0.83 + open * 0.25, -10 * t) +
      flower(0.54, 16 * t) +
      dot(0, 0, 84, key) +
      dot(0, 0, 72, mid) +
      spark(0, 0, 70, fg),
  );
  const border = repeat(
    2,
    (i) =>
      `<rect x="${36 + i * 11}" y="${36 + i * 11}" width="${g.w - 72 - i * 22}" height="${g.h - 72 - i * 22}" stroke="${key}" stroke-width="2" fill="none"/>`,
  );
  return poster(ctx, g, dial + border, {
    rect: g.tall ? [90, 159, 849, 235] : [127, 329, 742, 291],
    tracking: 0.04,
    style: 'font-family:serif;font-weight:650',
    small: 'color:var(--key)',
  });
}
