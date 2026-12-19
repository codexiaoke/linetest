// 每一瓣共用一块透光玻璃，沿折边成对反射。光源从中心向外扫过。
function layout(ctx, g) {
  const { w, h, tall } = g;
  const { p, t, key, bg, variant, open } = phase(ctx);
  const count = variant === 'eight' ? 8 : 12;
  const r = 1390;
  const x = tall ? 540 : 1392,
    y = tall ? 1200 : 540;
  const angle = PI / count;
  const edge = round(r * Math.tan(angle));
  const shutter = ctx.motion.smoothstep(0.45, 0.86, p);
  const mask = path(`M0 0V-${r}H${edge + 3}Z`, 'white');
  const texture = `<defs><image id="tile" href="${plate}" x="-1390" y="-1390" width="2780" height="2780"/>
 <clipPath id="mirror">${mask}</clipPath>
 <g id="pair"><g clip-path="url(#mirror)"><use href="#tile" transform="rotate(${round(16 * cos(t) + 24 * p)}) translate(${round(380 * (1 - open))} ${round(431 * sin(t))})"/></g></g>
 <g id="facet"><use href="#pair"/><use href="#pair" transform="scale(-1 1)"/>${stroke('M0 0V-1390', key, 2, 0.75)}</g></defs>`;
  const pattern = repeat(
    count,
    (i) => `<use href="#facet" transform="rotate(${(i * 360) / count})"/>`,
  );
  const jewel = group(
    `translate(${x} ${y}) rotate(${round(72 * (1 - open) + 28 * p)})`,
    pattern + dot(0, 0, 18, key) + spark(0, 0, 29 + 95 * (1 - shutter), 'white'),
  );
  const shade = tall ? 'x2="0" y2="1"' : '';
  const wash = `<defs>${ramp('shade', [bg, bg, hexAlpha(bg, 0.58), hexAlpha(bg, 0), hexAlpha(bg, 0)], shade)}</defs>`;
  return poster(ctx, g, texture + jewel + wash + block(0, 0, w, h, 'url(#shade)'), {
    rect: tall ? [93, 202, 832, 295] : [133, 332, 823, 331],
    align: 'left',
    tracking: 0.06,
    style: 'font-family:Songti SC,serif;font-weight:600',
    small: 'font-family:Georgia,serif;color:var(--key);letter-spacing:.19em;font-weight:400',
    reveal: 0.05 + 0.95 * ctx.motion.smoothstep(0.14, 0.47, p),
  });
}
