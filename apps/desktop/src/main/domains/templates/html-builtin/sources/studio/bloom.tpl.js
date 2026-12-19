function blossom(phaseAngle, colors, daisy) {
  const [a, b, c] = colors;
  const petal = daisy
    ? 'M0 0C-27 -54 -33 -132 0 -142C33 -132 27 -54 0 0'
    : 'M0 14C-73 -6 -106 -100 -57 -123Q-24 -154 3 -134Q74 -144 82 -91Q98 -37 0 14';
  const whorl = (n, color, size) =>
    group(
      `scale(${size})`,
      repeat(n, (i) =>
        group(
          `rotate(${round((i * 360) / n)})`,
          path(petal, color) + stroke('M0 -18Q-8 -49 -2 -103', a, 3, 0.34),
        ),
      ),
    );
  return group(
    `rotate(${phaseAngle})`,
    whorl(10, b, 1) +
      whorl(7, a, 0.72) +
      whorl(6, b, 0.44) +
      dot(0, 0, 28, c) +
      repeat(11, (i) => dot(cos((tau * i) / 11) * 17, sin((tau * i) / 11) * 17, 3, b)),
  );
}
function layout(ctx, g) {
  const { key, bg, fg, mid, t, open, variant } = phase(ctx);
  const { w, h, tall } = g;
  const sprig =
    path('M-36 0Q91 -217 376 -53Q176 61 -36 0', fg) +
    stroke('M-12 -8Q179 -96 316 -55', bg, 4, 0.68) +
    repeat(6, (i) => stroke(`M${35 + i * 39} -53l38 -32`, bg, 2, 0.53));
  const stems =
    group('rotate(-10)', sprig) +
    group('rotate(84)', sprig) +
    group('rotate(39) scale(.73)', sprig);
  const flower = blossom(round(13 * sin(t)), [mid, key, fg], variant === 'daisy');
  const corners = repeat(4, (i) => {
    const x = i % 2 ? w - 122 : 122,
      y = i < 2 ? 137 : h - 137;
    return group(
      `translate(${x} ${y}) scale(${i % 2 ? -1 : 1} ${i < 2 ? 1 : -1})`,
      group('scale(1.32)', stems) +
        group(`translate(326 31) scale(${0.33 + 0.35 * open})`, flower) +
        group(`translate(0 356) scale(${0.23 + 0.26 * open})`, flower) +
        group(`scale(${0.25 + open + 0.04 * cos(t + i)})`, flower),
    );
  });
  const line = repeat(
    2,
    (i) =>
      `<rect x="${55 + i * 18}" y="${55 + i * 18}" width="${w - 110 - 36 * i}" height="${h - 110 - 36 * i}" rx="124" stroke="${key}" stroke-width="${i ? 2 : 5}" fill="none"/>`,
  );
  const ornament = repeat(2, (i) =>
    group(
      `translate(${w / 2} ${h / 2 + (i ? 1 : -1) * (tall ? 326 : 238)}) rotate(${180 * i})`,
      group('translate(0 -52) scale(.4)', stems) +
        group('translate(0 -52) scale(-.4 .4)', stems) +
        group('scale(.46)', flower),
    ),
  );
  return poster(ctx, g, line + corners + ornament, {
    rect: tall ? [112, 820, 822, 272] : [440, 389, 1040, 281],
    tracking: 0.035,
    style: 'font-family:serif;font-weight:600',
    small: 'color:var(--key);font-family:serif;letter-spacing:.19em',
  });
}
