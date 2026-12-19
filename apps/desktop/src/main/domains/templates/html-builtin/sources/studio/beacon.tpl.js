// 固定底片的灯室坐标，竖屏从右沿取景，光束绕同一锚点扫过山脊。
function layout(ctx, g) {
  const { bg, fg, key, t, open, p, variant } = phase(ctx);
  const { w, h, tall } = g;
  const width = (h * 16) / 9;
  const left = tall ? -1960 : 0;
  const x = left + width * 0.838,
    y = h * 0.473;
  const sweep = cos(t + 1.45);
  const cover = h * (0.06 + 0.29 * (1 - open));
  const photo = `<image x="${left}" width="${width}" height="${h}" href="${plate}"/>`;
  const haze = `<defs>${ramp('haze', [hexAlpha(bg, 0.58), hexAlpha(bg, 0.02)])}
    ${ramp('light', [hexAlpha(key, 0), hexAlpha('#fffccb', 0.64)])}
    <radialGradient id="glow"><stop stop-color="#fffbe4"/><stop offset="1" stop-color="${key}" stop-opacity="0"/></radialGradient></defs>`;
  const beam = group(
    `translate(${x} ${y}) scale(${-sweep} 1)`,
    path('M0 -4L-1770 -178V135L0 4Z', 'url(#light)'),
  );
  const lamp = dot(x, y, 65 + 24 * sin(t), 'url(#glow)') + dot(x, y, 6, '#ffffef');
  const moon =
    variant === 'stars'
      ? repeat(27, (i) =>
          spark((312 * i + 87) % w, ((i * 47) % (h * 0.18)) + 0.1 * h, 3 + (i % 6), fg),
        )
      : group(
          `translate(${w * 0.7} ${h * (0.18 + 0.07 * (1 - open))})`,
          variant === 'moon'
            ? dot(0, 0, 61, '#fff5d6')
            : path('M-40 -46A61 61 0 1 0 59 8A68 68 0 0 1 -40 -46', '#fff5d6'),
        );
  const flock = repeat(5, (i) => {
    const d = 9 * sin(4 * t + i);
    return group(
      `translate(${w * (0.39 + 0.27 * p) + i * 54} ${h * 0.26 + i * i * 3 - 36 * p})`,
      stroke(`M-16 ${d}Q-4 -2 0 5Q6 -3 16 ${d}`, '#222a31', 2.6),
    );
  });
  const art =
    haze +
    photo +
    block(0, 0, w, h, 'url(#haze)') +
    moon +
    flock +
    beam +
    lamp +
    block(0, 0, w, cover, bg) +
    block(0, h - cover, w, cover, bg);
  return poster(ctx, g, art, {
    rect: tall ? [86, 520, 846, 266] : [136, 385, 992, 292],
    align: 'left',
    tracking: 0.08,
    style: 'font-family:Songti SC,STSong,serif;font-weight:600;text-shadow:0 3px 28px #101f2e40',
    small: 'letter-spacing:.5em;font-weight:400',
    reveal: 0.08 + 0.92 * ctx.motion.smoothstep(0.08, 0.39, p),
  });
}
