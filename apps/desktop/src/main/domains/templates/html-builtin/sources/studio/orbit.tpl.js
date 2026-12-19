function layout(ctx, g) {
  const { bg, fg, mid, key, p, t, open, variant } = phase(ctx);
  const stars = repeat(130, (i) =>
    dot((193 * i + 24 * p) % g.w, (151 * i * i + 31 * i) % g.h, 1.1 + (i % 4) * 0.51, fg),
  );
  const light = `<defs><radialGradient id="shade" cx=".68" cy=".64" r=".77">
 <stop stop-color="${bg}"/><stop offset=".56" stop-color="${bg}"/><stop offset=".83" stop-color="${mid}"/><stop offset=".97" stop-color="${key}"/><stop offset="1" stop-color="${fg}"/></radialGradient>
 <radialGradient id="corona"><stop offset=".5" stop-color="${key}"/><stop offset="1" stop-color="${bg}" stop-opacity="0"/></radialGradient></defs>`;
  const orbit = repeat(
    3,
    (i) =>
      `<circle r="${358 + 79 * i}" fill="none" stroke="${fg}" stroke-width="2" opacity=".51" stroke-dasharray="${i === 1 ? '2 9' : '2400 1'}"/>`,
  );
  const moons = repeat(3, (i) =>
    group(
      `rotate(${round(i * 119 + t * (39 - i * 7) - 160)}) translate(${358 + i * 79} 0)`,
      dot(0, 0, 12 + i * 9, i % 2 ? key : 'url(#shade)'),
    ),
  );
  const rings = repeat(16, (i) => {
    const r = 332 + 9 * i;
    return stroke(
      `M${-r} 0A${r} ${round(r * 0.208)} 0 0 0 ${r} 0`,
      i % 3 ? key : fg,
      i % 4 === 0 ? 5 : 2,
      0.82,
    );
  });
  const body =
    variant === 'rings'
      ? group(
          `rotate(${round(-17 + p * 6)})`,
          group('scale(1 -1)', rings) + dot(0, 0, 267, 'url(#shade)') + rings,
        )
      : dot(0, 0, 420, 'url(#corona)') +
        dot(0, 0, 238, fg) +
        dot(139 - 149 * open, 6, 240, bg) +
        spark(-216, 94, 68, key);
  const obj = group(
    g.tall ? 'translate(532 1027)' : 'translate(1371 526)',
    orbit + moons + group(`scale(${0.62 + 0.38 * open})`, body),
  );
  return poster(ctx, g, light + stars + obj, {
    before: true,
    align: g.tall ? 'center' : 'left',
    small: 'color:var(--key);letter-spacing:.2em',
    tracking: 0.015,
    style: 'font-weight:600;text-shadow:0 3px 12px var(--base)',
  });
}
