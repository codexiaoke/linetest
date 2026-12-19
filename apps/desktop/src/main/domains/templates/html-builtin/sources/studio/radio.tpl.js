function layout(ctx, g) {
  const { key, fg, mid, bg, t, open, variant } = phase(ctx);
  const defs = `<defs>${ramp('steel', [mid, fg, '#fffdf2', fg, mid, fg, mid])}</defs>`;
  const waves = repeat(65, (i) => {
    const x = 38 * i - 1216;
    const amp = 48 + 139 * (0.55 + 0.45 * sin(3 * i + t * 3)) * open;
    return variant === 'bars'
      ? stroke(`M${x} ${round(-amp)}v${round(2 * amp)}`, key, 21)
      : stroke(`M${x} ${round(sin(i * 0.27 + t) * amp)}q19 -103 38 0`, key, 9);
  });
  const grille =
    `<rect x="-190" y="-317" width="380" height="543" rx="163" fill="url(#steel)" stroke="${bg}" stroke-width="7"/>` +
    repeat(9, (i) =>
      stroke(
        `M${-159 + Math.abs(i - 4) ** 2 * 2} ${-225 + i * 46}H${159 - Math.abs(i - 4) ** 2 * 2}`,
        bg,
        26,
      ),
    ) +
    path('M-23 -279H23V177H-23Z', 'url(#steel)') +
    dot(0, -65, 64, mid) +
    dot(0, -65, 50, bg) +
    dot(0, -65, 32, key) +
    spark(0, -65, 23, fg);
  const stand =
    stroke('M0 317V637M-237 -47V56Q-237 307 0 307Q237 307 237 56V-47', 'url(#steel)', 46) +
    dot(-234, -49, 38, fg) +
    dot(234, -49, 38, fg);
  const radio = group(
    g.tall ? 'translate(542 1020) scale(1.18)' : 'translate(1372 525) scale(1.14)',
    dot(0, 0, 412, mid) +
      dot(0, 0, 393, bg) +
      dot(0, 0, 353, key) +
      group(`rotate(${round(-21 + 14 * open + 3 * sin(t))})`, stand + grille),
  );
  const band = group(g.tall ? 'translate(540 1040)' : 'translate(978 540)', waves);
  const plate = g.tall ? '' : path('M0 212H928V862H0Z', bg);
  return poster(ctx, g, defs + band + plate + radio, {
    align: g.tall ? 'center' : 'left',
    before: true,
    small:
      'background:var(--key);color:var(--base);align-self:' +
      (g.tall ? 'center' : 'flex-start') +
      ';padding:0 .42em;font-weight:800',
    style: 'letter-spacing:-.03em',
  });
}
