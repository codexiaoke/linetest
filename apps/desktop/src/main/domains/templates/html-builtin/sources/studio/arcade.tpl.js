function layout(ctx, g) {
  const { bg, mid, fg, key, p, t, variant, open } = phase(ctx);
  const { w, h, tall } = g,
    cx = w / 2,
    y = tall ? 1240 : 728;
  // 固定远景与透视道路共用地平线。竖屏收窄视野，保留远山和两旁楼群。
  const sky = `<image href="${plate}" width="${w}" height="${y}" preserveAspectRatio="xMidYMax slice"/>`;
  const lamps = repeat(10, (i) => {
    const d = ((i + ((p * 11) % 1)) / 10) ** 2;
    const x = 51 + w * 0.91 * d;
    const post =
      stroke('M0 0v-234l-60 -39h-91', bg, 11) +
      stroke('M-151 -273h79', fg, 10) +
      spark(-100, -274, 29, fg);
    return (
      group(`translate(${cx + x} ${y + d * (h - y)}) scale(${d * 2 + 0.07})`, post) +
      group(`translate(${cx - x} ${y + d * (h - y)}) scale(${-d * 2 - 0.07} ${d * 2 + 0.07})`, post)
    );
  });
  const gridlines =
    path(`M0 ${y}h${w}V${h}H0Z`, bg) +
    repeat(15, (i) =>
      stroke(`M${cx + (i - 7) * 28} ${y}L${cx + (i - 7) * 351} ${h}`, mid, 4, 0.86),
    ) +
    repeat(11, (i) =>
      stroke(`M0 ${round(y + ((i + ((p * 6) % 1)) / 11) ** 2 * (h - y))}h${w}`, key, 2, 0.42),
    );
  const car =
    path(
      'M-248 87V-2h40v-33h43l42 -75h246l42 75h43v33h40v89h-22v24h-68V92h-316v19h-68V87Z',
      bg,
      `stroke="${key}" stroke-width="8"`,
    ) +
    path('M-154 -30l43 -68h222l43 68ZM-200 65h400v10h-400Z', mid) +
    stroke('M-228 14h144m168 0h144', key, 32) +
    stroke('M-218 14h124m188 0h124M-23 34h46', fg, 11) +
    repeat(4, (i) => stroke(`M${-122 - i * 6} ${-89 + 16 * i}h${244 + i * 12}`, key, 4, 0.65));
  const bike =
    path(
      'M-45 120V25l-68 -65h48l9 -59 28 -27v-50h56v50l28 27 9 59h48L45 25v95Z',
      bg,
      `stroke="${key}" stroke-width="9"`,
    ) +
    stroke('M-45 -6h90', key, 23) +
    stroke('M-30 -149h60M-27 -6h54', fg, 8);
  const ride = group(
    `translate(${round(cx + 58 * sin(t))} ${round(y + 102 + (h - y) * 0.31 * open + 4 * sin(7 * t))}) scale(${0.3 + 0.61 * open})`,
    variant === 'car' ? car : bike,
  );
  const stars = repeat(22, (i) =>
    spark((i * 347) % w, (i * 127) % (y - 291), 7 + 4 * sin(t + i), fg),
  );
  return poster(ctx, g, sky + stars + gridlines + lamps + ride, {
    rect: tall ? [94, 245, 846, 270] : [423, 111, 1074, 312],
    tracking: 0.015,
    style:
      'font-style:italic;text-shadow:6px 7px var(--key),12px 14px var(--base);-webkit-text-stroke:3px var(--base)',
    small: 'background:var(--base);align-self:center;padding:0 .48em;letter-spacing:.18em',
  });
}
