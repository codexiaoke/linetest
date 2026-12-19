function skyline(w, y, offset, fill, light) {
  return repeat(Math.ceil(w / 60) + 2, (i) => {
    const x = 60 * i - offset,
      h = 54 + ((181 * i + Math.floor(y)) % 203);
    return (
      path(`M${x} ${y}v-${h}h11v-19h30v19h19V${y}Z`, fill) +
      stroke(
        `M${x + 27} ${y - h}v-54M${x + 8} ${y - h + 13}h26m-26 15h12m9 0h16m-28 46h15m0 20h20`,
        light,
        5,
        0.68,
      )
    );
  });
}
function layout(ctx, g) {
  const { bg, mid, fg, key, p, t, variant, open } = phase(ctx);
  const { w, h, tall } = g,
    cx = w / 2,
    y = tall ? 1210 : 674;
  const sky = `<defs>${ramp('dusk', [bg, mid, key], 'x2="0" y2="1"')}${ramp('disc', [fg, key, key], 'x2="0" y2="1"')}</defs>
 <rect width="${w}" height="${y}" fill="url(#dusk)"/>`;
  const sun = group(
    `translate(${cx} ${y - 286 + 48 * p})`,
    dot(0, 0, 335, 'url(#disc)') +
      repeat(12, (i) => stroke(`M-337 ${-47 + 29 * i}h674`, mid, 3 + i)),
  );
  const city = skyline(w, y - 54, 43, mid, fg) + skyline(w, y, 18, bg, key);
  const gridlines =
    path(`M0 ${y}h${w}V${h}H0Z`, bg) +
    repeat(27, (i) =>
      stroke(`M${cx + (i - 13) * 28} ${y}L${cx + (i - 13) * 351} ${h}`, key, 3, 0.54),
    ) +
    repeat(11, (i) =>
      stroke(`M0 ${round(y + ((i + ((p * 6) % 1)) / 11) ** 2 * (h - y))}h${w}`, key, 3, 0.75),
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
    `translate(${round(cx + 58 * sin(t))} ${round(y + 102 + (h - y) * 0.31 * open + 4 * sin(7 * t))}) scale(${0.32 + 0.62 * open})`,
    variant === 'car' ? car : bike,
  );
  const stars = repeat(22, (i) =>
    spark((i * 347) % w, (i * 127) % (y - 291), 7 + 4 * sin(t + i), fg),
  );
  return poster(ctx, g, sky + stars + sun + city + gridlines + ride, {
    rect: tall ? [94, 245, 846, 270] : [440, 97, 1040, 264],
    tracking: 0.04,
    style:
      'font-style:italic;text-shadow:6px 7px var(--key),12px 14px var(--base);-webkit-text-stroke:3px var(--base)',
    small: 'background:var(--base);align-self:center;padding:0 .48em;letter-spacing:.18em',
  });
}
