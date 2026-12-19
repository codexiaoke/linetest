function layout(ctx, g) {
  const { key, bg, mid, fg, variant, p, t, open } = phase(ctx);
  const tennis = variant === 'tennis';
  const colors = tennis ? ['#fffdd1', key, '#619735'] : ['#ffb840', '#ff5e19', '#84220c'];
  const paint = `<defs><radialGradient id="rubber" cx=".32" cy=".21" r=".78">${repeat(3, (i) => `<stop offset="${i * 0.5}" stop-color="${colors[i]}"/>`)}</radialGradient>
 <pattern id="grip" width="10" height="10" patternUnits="userSpaceOnUse">${dot(3, 3, 2.7, bg)}</pattern></defs>`;
  const ball =
    dot(0, 0, 304, 'url(#rubber)') +
    `<circle r="303" opacity=".25" fill="url(#grip)"/>` +
    (tennis
      ? stroke('M-236 -189C40 -86 40 86 -236 189M236 -189C-40 -86 -40 86 236 189', fg, 19)
      : stroke(
          'M-304 0H304M0 -304V304M-191 -236C-34 -119 -34 119 -191 236M191 -236C34 -119 34 119 191 236',
          bg,
          14,
        ));
  const slash =
    path('M-1200 481L1200 -680L-322 335L998 -255L-933 829L280 2Z', key) +
    repeat(23, (i) =>
      stroke(
        `M${-710 + i * 37} ${657 - i * 13}l${178 + (i % 5) * 131} ${-(89 + (i % 5) * 66)}`,
        i % 2 ? fg : key,
        3 + (i % 6),
      ),
    );
  const speed = repeat(12, (i) =>
    stroke(
      `M${round(-245 - 77 * sin(t + i))} ${-220 + i * 44}l-568 215`,
      i % 3 ? fg : key,
      5 + (i % 4) * 6,
    ),
  );
  const court = group(
    g.tall ? 'translate(535 986) scale(1.17)' : 'translate(1400 554) scale(1.2)',
    `<circle r="416" fill="${mid}" stroke="${fg}" stroke-width="6" stroke-dasharray="2 9"/>` +
      slash +
      group(
        `translate(${round(-620 * (1 - open))} ${round(140 * (1 - open) + 34 * sin(t))})`,
        speed + group(`rotate(${round(225 * p - 76)})`, ball),
      ),
  );
  return poster(ctx, g, paint + court, {
    rect: g.tall ? [86, 155, 850, 323] : [135, 293, 813, 313],
    style:
      'font-weight:1000;font-style:italic;-webkit-text-stroke:3px var(--ink);letter-spacing:-.05em',
    small: 'color:var(--key);font-style:italic;text-align:right;font-weight:900',
  });
}
