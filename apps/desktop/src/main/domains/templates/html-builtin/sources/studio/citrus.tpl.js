// 用同一张银罐底片做产品特写和整版。口味只控制印花与打光，不虚构包装文案。
function layout(ctx, g) {
  const { fg, bg, key, variant, p, t, open } = phase(ctx);
  const { w, h, tall } = g;
  const hue = variant === 'lime' ? 0 : variant === 'orange' ? -36 : -71;
  const juice = variant === 'lime' ? '#e2fa02' : variant === 'orange' ? '#ff9616' : '#ff5c5b';
  const spot = isDarkHex(fg) ? fg : bg;
  const flash = ctx.motion.smoothstep(0.39, 0.46, p) - ctx.motion.smoothstep(0.48, 0.57, p);
  const x = tall ? 0 : 950,
    y = tall ? 480 : -102,
    size = tall ? 1080 : 970;
  const panel = block(0, 0, w, h, juice);
  const image = `<image x="${x}" y="${y}" width="${size}" height="${(size * 4) / 3}" href="${plate}" style="filter:hue-rotate(${hue}deg)"/>`;
  const feather =
    `<defs><linearGradient id="edge" ${tall ? 'x2="0" y2="1"' : ''}><stop stop-color="${juice}"/><stop offset="1" stop-color="${juice}" stop-opacity="0"/></linearGradient></defs>` +
    block(x, tall ? y - 1 : 0, tall ? w : 168, tall ? 70 : h, 'url(#edge)');
  const brand = group(
    `translate(${x + size * 0.5} ${y + size * 0.638}) rotate(${12 + 360 * (1 - open)}) scale(${0.68 + 0.32 * open})`,
    dot(0, 0, 140, spot) +
      repeat(13, (i) =>
        group(`rotate(${(i * 360) / 13})`, path('M-4 -19L-26 -108Q0 -121 26 -108L4 -19Z', juice)),
      ) +
      dot(0, 0, 10, juice),
  );
  const shimmer = repeat(9, (i) =>
    spark(
      x + size * (0.1 + ((i * 53) % 81) / 100),
      y + size * (0.17 + ((i * 31) % 99) / 100),
      8 + 43 * Math.pow((1 + cos(3 * t + i * 4)) / 2, 7),
      '#ffffff',
    ),
  );
  const tape = group(
    `translate(${tall ? 54 : 785} ${tall ? 725 : 135}) rotate(-12)`,
    repeat(8, (i) => block(i * 14, 0, 6, 75 - i * 4, spot)),
  );
  const flare = group(
    `translate(${tall ? 900 : 830} ${tall ? 422 : 760}) rotate(${p * 145})`,
    repeat(8, (i) => group(`rotate(${i * 22.5})`, block(-8, -96, 16, 192, spot))),
  );
  const shutters = repeat(6, (i) => {
    const u = ctx.motion.smoothstep(i * 0.022, 0.19 + i * 0.022, p);
    return block(0, (i * h) / 6 + 1, w * (1 - u), h / 6 + 1, i % 2 ? key : spot);
  });
  const cut = group(
    `translate(${w * 0.5} ${h * 0.5}) rotate(${t * 55})`,
    repeat(16, (i) =>
      group(`rotate(${i * 22.5})`, block(-21 * flash, -1390, 42 * flash, 2780, spot)),
    ),
  );
  return poster(ctx, g, panel + image + feather + brand + shimmer + tape + flare + shutters + cut, {
    rect: tall ? [81, 140, 852, 377] : [130, 242, 794, 516],
    align: 'left',
    style: `font-weight:950;letter-spacing:-.052em;color:${spot};-webkit-text-stroke:.034em`,
    small: `color:${spot};letter-spacing:.28em;font-weight:800`,
    reveal: 0.05 + 0.95 * open,
  });
}
