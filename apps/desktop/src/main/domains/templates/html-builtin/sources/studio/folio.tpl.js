function layout(ctx, g) {
  const { p, bg, fg, key, t, variant, open } = phase(ctx);
  const { w, h, tall } = g;
  const progress = ctx.motion.smoothstep(0.37, 0.62, p);
  const size = tall ? 1004 : 1060;
  const photo = `<image x="0" y="0" width="${size}" height="${size}" href="${plate}"/>`;
  const disc = dot(287, 251, 102 + 120 * open, key);
  const waves = repeat(10, (i) =>
    stroke(
      `M-28 ${i * 22 + 674}q132 ${round(67 + 33 * sin(t) + i)} 283 0t292 0t302 0t300 0`,
      key,
      10,
    ),
  );
  const bars = repeat(5, (i) => {
    const cut = ctx.motion.smoothstep(0.028 * i, 0.19 + 0.035 * i, p);
    return block((i * size) / 5, -1, size / 5 + 1, (1 - cut) * size, i % 2 ? key : bg);
  });
  const crop = `<clipPath id="leaf">${block(0, 0, size, size, 'white')}</clipPath><g clip-path="url(#leaf)">${photo}<g style="mix-blend-mode:multiply">${variant === 'waves' ? waves : disc}</g>${bars}</g>`;
  const sheet = group(tall ? 'translate(76 804)' : 'translate(860 10)', crop);
  const ribbon = block(0, 0, 45, h, key) + stroke(`M69 0V${h}`, fg, 2);
  const foil = group(
    tall ? 'translate(143 626)' : 'translate(153 752)',
    block(0, 0, 630, 3, fg) + repeat(5, (i) => dot(22 + i * 36, 43, 14, i % 2 ? fg : key)),
  );
  const fold = group(
    `translate(${w * (1 - progress)} 0)`,
    block(0, 0, 225 * sin(PI * progress), h, key) + block(0, 0, 89 * sin(PI * progress), h, fg),
  );
  return poster(ctx, g, block(0, 0, w, h, bg) + sheet + ribbon + foil + fold, {
    rect: tall ? [132, 175, 791, 402] : [143, 212, 685, 473],
    align: 'left',
    before: true,
    style: 'font-family:Songti SC,Georgia,serif;font-weight:900;letter-spacing:-.04em',
    small: 'letter-spacing:.26em;font-weight:500',
    reveal: 0.08 + 0.92 * open,
  });
}
