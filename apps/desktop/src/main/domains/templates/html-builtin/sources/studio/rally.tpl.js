function court(ctx) {
  const { variant, t, key, mid, bg } = phase(ctx);
  if (variant === 'basketball') return `<image width="1080" height="1440" href="${plate}"/>`;
  const ball =
    dot(0, 0, 351, '#d8fc43') +
    stroke('M-327 -128C-54 -230 -70 135 -250 245M236 -258C76 -82 79 102 225 270', '#fcfce5', 25);
  return (
    block(0, 0, 1080, 1440, mid) +
    stroke('M0 436H1080M266 0V1440M0 1170H1080', key, 19) +
    group(`translate(620 ${490 + 77 * cos(t)}) rotate(${t * 57})`, dot(32, 75, 372, bg) + ball)
  );
}
function layout(ctx, g) {
  const { key, bg, fg, t, p, open } = phase(ctx);
  const { tall, w, h } = g;
  // 同一底片切成斜向条幅，先错位扑入，中段做一次反向的错版冲击。
  const impact = ctx.motion.smoothstep(0.36, 0.43, p) - ctx.motion.smoothstep(0.43, 0.54, p);
  const field = `<defs><g id="shot">${court(ctx)}</g></defs>`;
  const strips = repeat(7, (i) => {
    const enter = ctx.motion.smoothstep(i * 0.019, 0.14 + i * 0.02, p);
    const x = (i % 2 ? -1 : 1) * ((1 - enter) * 930 + impact * (90 + i * 15));
    return `<clipPath id="lane${i}">${path(`M0 ${i * 224}l1080 -140v226L0 ${i * 224 + 226}Z`, 'white')}</clipPath><g clip-path="url(#lane${i})"><use href="#shot" x="${x}"/></g>`;
  });
  const pos = tall ? 'translate(0 0)' : 'translate(840 0)';
  const line = tall ? 'M-100 1000L1280 808V2200H-100Z' : 'M-40 0H1010L723 1080H-40Z';
  const tape =
    path(line, bg) +
    group(
      `translate(${tall ? 0 : 795} ${tall ? 1015 : 1090}) rotate(${tall ? -8 : -75})`,
      repeat(3, (i) => block(-60 + 230 * (1 - open), -70 + i * 19, 1440, i === 0 ? 26 : 7, key)),
    );
  const strike = group(
    `translate(${tall ? 450 : 216} ${tall ? 1535 : 877}) skewX(-23)`,
    repeat(14, (i) => block(i * 42, 0, 23, 89, i < 13 + sin(2 * t) * 2 ? key : fg)),
  );
  const press = `<g style="mix-blend-mode:multiply">${dot(125 + 540 * (1 - open), 430, 258, key)}</g>`;
  const art = block(0, 0, w, h, key) + field + group(pos, strips + press) + tape + strike;
  return poster(ctx, g, art, {
    rect: tall ? [88, 998, 842, 332] : [134, 264, 707, 426],
    align: 'left',
    style: 'transform:skewX(-10deg);letter-spacing:-.05em;-webkit-text-stroke:.024em',
    small: 'font-style:italic;color:var(--key);font-weight:900;letter-spacing:.18em',
    reveal: 0.12 + 0.88 * open,
  });
}
