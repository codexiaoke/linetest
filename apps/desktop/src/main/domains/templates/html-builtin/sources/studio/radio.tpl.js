function layout(ctx, g) {
  const { w, h, tall } = g;
  const { t, p, open, bg, key, fg, variant } = phase(ctx);
  const x = tall ? 540 : 1461,
    y = tall ? 1221 : 539;
  const radius = 434 + 294 * (1 - open);
  const cut = ctx.motion.smoothstep(0.38, 0.5, p) - ctx.motion.smoothstep(0.54, 0.68, p);
  // 广播声纹是装饰。波形由帧进度驱动，不声称是原音频频谱。
  const mic = `<clipPath id="disc">${dot(x, y, radius, 'white')}</clipPath><g clip-path="url(#disc)"><image x="${x - 798}" y="${y - 540}" width="1620" height="1080" href="${plate}"/></g>`;
  const pulse = group(
    `translate(${x} ${y})`,
    repeat(
      20,
      (i) =>
        `<circle r="${452 + i * 18 + 8 * sin(t + i * 0.15)}" stroke="${key}" fill="none" stroke-width="${i % 4 === 0 ? 4 : 1}" opacity="${0.9 - i * 0.04}"/>`,
    ),
  );
  const wave = repeat(48, (i) => {
    const height =
      16 + 118 * Math.pow(Math.sin(i * 0.23 + t), 2) * (0.62 + 0.38 * cos(i * 8 + 7 * t));
    return block(17 * i, -height / 2, variant === 'lines' ? 3 : 11, height, i < 14 ? fg : key);
  });
  const strip = group(tall ? 'translate(107 596)' : 'translate(133 775)', wave);
  const side = block(0, 0, tall ? w : 955, tall ? 714 : h, bg);
  const push = dot(x - 241, y - 284, 109 + 85 * cut, key);
  const split = block(tall ? 0 : 955, 0, tall ? w : 10, tall ? 12 : h, key);
  const bands = repeat(9, (i) =>
    block(
      0,
      (i * h) / 9,
      w * (1 - ctx.motion.smoothstep(i * 0.016, 0.21 + i * 0.016, p)),
      1 + h / 9,
      i % 2 ? bg : key,
    ),
  );
  return poster(ctx, g, pulse + mic + side + split + push + strip + bands, {
    rect: tall ? [98, 176, 829, 318] : [128, 211, 790, 437],
    align: 'left',
    before: true,
    style: 'letter-spacing:-.05em;-webkit-text-stroke:.02em',
    small: 'letter-spacing:.16em;color:var(--key);font-weight:800',
    reveal: 0.06 + 0.94 * open,
  });
}
