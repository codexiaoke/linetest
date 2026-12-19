function layout(ctx, g) {
  const { key, bg, fg, mid, t, variant, open } = phase(ctx);
  const book =
    path('M-351 -462H351L405 -415V493H-289L-351 459Z', fg) +
    path('M342 -458L393 -418V479H-296L-343 451H342Z', bg) +
    repeat(7, (i) => stroke(`M${353 + i * 5} ${-438 + i * 4}V${449 + i * 4}H-302`, fg, 2, 0.48)) +
    path('M212 466H291V569L251 539L212 569Z', key) +
    path('M-351 -462H351V444H-351Z', bg, `stroke="${fg}" stroke-width="4"`) +
    path('M-351 -462H-300V444H-351Z', key) +
    stroke('M-288 -461V443M-278 -461V443', mid, 4) +
    stroke('M-229 -112H289', fg, 4);
  const motif =
    variant === 'sun'
      ? dot(39, 114, 191, key) +
        repeat(13, (i) =>
          path(
            `M-230 ${160 + i * 17}l${round(145 + i * 5 + 15 * sin(t))} -54 115 54 110 -52 153 52v9l-153 -52 -110 52 -115 -54 -125 54Z`,
            fg,
          ),
        )
      : repeat(8, (i) =>
          stroke(
            `M-231 ${46 + i * 39}q130 ${round(-188 + 48 * sin(t))} 258 0t258 0`,
            i % 2 ? key : fg,
            20,
          ),
        );
  const pages = repeat(4, (i) =>
    group(
      `rotate(${round((i % 2 ? -1 : 1) * (11 + i * 6 + 19 * (1 - open)))})`,
      path('M-345 -453H345V453H-345Z', i % 2 ? mid : key, `stroke="${fg}" stroke-width="3"`),
    ),
  );
  const art = group(
    g.tall ? 'translate(510 871) scale(1.11)' : 'translate(939 524) scale(.88)',
    pages + book + group(`translate(0 ${round((1 - open) * 66)})`, motif),
  );
  return poster(ctx, g, art, {
    rect: g.tall ? [244, 428, 603, 260] : [727, 177, 485, 202],
    align: 'left',
    before: true,
    style: 'font-family:serif;font-weight:700',
    small: 'font-weight:600',
  });
}
