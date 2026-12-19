function inkBranch(plum, fg, key) {
  const limb = stroke(
    'M473 -614Q369 -253 254 -135T51 249M296 -196Q118 -148 -21 -269M161 67Q274 -47 443 3',
    fg,
    9,
  );
  const flower =
    repeat(5, (i) => group(`rotate(${i * 72})`, dot(0, -18, 15, key))) + dot(0, 0, 6, fg);
  const leaves = repeat(4, (i) =>
    group(`rotate(${i * 31})`, path('M0 0Q-84 15 -142 106Q-116 16 0 0', fg)),
  );
  return (
    limb +
    [
      [279, -175],
      [73, -218],
      [141, 86],
      [353, -8],
      [83, 182],
      [364, -358],
    ]
      .map(([x, y], i) =>
        group(
          `translate(${x} ${y}) rotate(${i * 63}) scale(${0.7 + (i % 3) * 0.23})`,
          plum ? flower : leaves,
        ),
      )
      .join('')
  );
}
function layout(ctx, g) {
  const { key, bg, fg, mid, t, variant, open, p } = phase(ctx);
  const brush = repeat(
    23,
    (i) =>
      `<circle r="${315 + i * 2}" fill="none" stroke="${fg}" stroke-width="${1 + (i % 5)}" opacity="${0.14 + (i % 5) * 0.09}" stroke-dasharray="${round((1623 + i * 16) * (0.18 + 0.82 * open))} 2400" transform="rotate(${126 + 12 * sin(i * 24)})"/>`,
  );
  const feather =
    path('M0 0Q-102 -216 -322 -148Q-266 -127 -174 -50L-185 -35L-109 -9Z', fg) +
    path('M-8 0Q-165 -105 -214 -127Q-82 -148 0 -37Z', bg);
  const wing = group(`scale(1 ${round(0.52 + 0.45 * sin(3 * t))})`, feather);
  const bird = group(
    `translate(${round(-201 + 276 * p)} ${round(18 + 18 * cos(t))}) rotate(-12)`,
    stroke('M-30 0l-221 35M-35 -7l-192 15', fg, 5) +
      group('scale(.72 -.89) rotate(-25)', wing) +
      path(
        'M-149 10Q-66 -47 34 -12L125 -29L135 -18Q71 -6 45 10Q-19 39 -149 10',
        bg,
        `stroke="${fg}" stroke-width="3"`,
      ) +
      wing +
      path('M80 -18L121 -33L209 -34L130 -21Z', fg) +
      dot(121, -33, 8, key),
  );
  const hills = repeat(5, (i) =>
    group(
      `translate(0 ${g.h - 284 + i * 54})`,
      path(
        `M0 1Q302 ${round(-151 * sin(1 + i))} 772 27T1488 -16L1920 -95V500H0Z`,
        i === 0 ? mid : fg,
        `opacity="${0.2 + i * 0.055}"`,
      ),
    ),
  );
  const art = group(
    g.tall ? 'translate(531 981) scale(1.13)' : 'translate(1290 507) scale(1.18)',
    dot(-55, 36, 209, key) +
      brush +
      bird +
      group(`rotate(${round(sin(t) * 3)})`, inkBranch(variant === 'plum', fg, key)),
  );
  return poster(ctx, g, hills + art, {
    rect: g.tall ? [90, 183, 844, 312] : [132, 295, 684, 332],
    tracking: 0.14,
    style: 'font-family:serif;font-weight:700',
    small: 'font-family:serif;letter-spacing:.14em;color:var(--key)',
  });
}
