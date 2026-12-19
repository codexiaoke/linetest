// 同一组椭圆先画远半环，再画球体与近半环。保留行星对星环的遮挡。
function ringSystem(ctx) {
  const { key, fg, bg, mid, t, p } = phase(ctx);
  const bands = repeat(105, (i) => {
    const r = 473 + 3.55 * i;
    const a = round(r * 0.22);
    const gap = (i > 69 && i < 75) || (i > 10 && i < 14);
    return stroke(
      `M${-r} 0A${r} ${a} 0 0 0 ${r} 0`,
      i % 5 ? key : fg,
      3.5,
      gap ? 0.05 : 0.46 + 0.22 * sin(i * 0.32) + 0.14 * cos(i * 19),
    );
  });
  const world = repeat(98, (i) => {
    const y = -410 + 8.5 * i;
    const a = round(25 * sin(t + i * 0.1) + 80);
    return stroke(
      `M-430 ${y}Q0 ${y + a} 430 ${y}`,
      i % 3 ? fg : key,
      7 + (i % 7),
      0.33 + 0.2 * sin(i * 0.44) + 0.12 * cos(i * 17),
    );
  });
  const light = `<defs><clipPath id="orb">${dot(0, 0, 365, 'white')}</clipPath><radialGradient id="night" cx=".92" cy=".66" r=".91"><stop stop-color="${bg}"/><stop offset=".56" stop-color="${bg}" stop-opacity=".95"/><stop offset=".85" stop-color="${mid}" stop-opacity=".34"/><stop offset=".96" stop-color="${key}" stop-opacity=".32"/><stop offset="1" stop-color="${fg}"/></radialGradient></defs>`;
  const globe =
    dot(0, 0, 365, mid) + `<g clip-path="url(#orb)">${world}</g>` + dot(0, 0, 365, 'url(#night)');
  return light + group(`rotate(${-28 + 9 * p})`, group('scale(1 -1)', bands) + globe + bands);
}
function layout(ctx, g) {
  const { bg, mid, fg, key, p, t, variant, open } = phase(ctx);
  const { w, h, tall } = g;
  const stars = repeat(190, (i) =>
    dot((193 * i + 14 * p) % w, (151 * i * i + 31 * i) % h, 0.65 + (i % 6) * 0.21, fg),
  );
  const cover = `<defs><radialGradient id="corona"><stop offset=".41" stop-color="${key}"/><stop offset="1" stop-color="${bg}" stop-opacity="0"/></radialGradient>
 <radialGradient id="satellite" cx=".06" cy=".27" r=".68"><stop stop-color="${fg}"/><stop offset=".22" stop-color="${key}"/><stop offset=".68" stop-color="${mid}"/><stop offset="1" stop-color="${bg}"/></radialGradient></defs>`;
  const sun =
    dot(0, 0, 749, 'url(#corona)') +
    dot(0, 0, 340, fg) +
    dot(218 - 200 * open, 3, 349, bg) +
    spark(-315, 127, 69, key);
  const x = tall ? w / 2 : 1504,
    y = tall ? 1111 : 514;
  const orbit = variant === 'rings' ? ringSystem(ctx) : sun;
  const moon = group(
    `translate(${round(502 * cos(t + 0.39))} ${round(-241 + 128 * sin(t + 0.39))})`,
    dot(0, 0, 41, 'url(#satellite)'),
  );
  const large = group(`translate(${x} ${y}) scale(${0.52 + 0.42 * open})`, orbit + moon);
  return poster(ctx, g, block(0, 0, w, h, bg) + stars + cover + large, {
    rect: tall ? [95, 245, 835, 256] : [127, 419, 799, 281],
    before: true,
    align: tall ? 'center' : 'left',
    small: 'color:var(--key);letter-spacing:.36em;font-weight:500',
    tracking: 0.055,
    style: 'font-weight:500;text-shadow:0 3px 12px var(--base)',
  });
}
