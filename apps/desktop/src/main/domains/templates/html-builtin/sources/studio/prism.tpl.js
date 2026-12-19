// 闭合曲线绕竖轴转动，按深度将截面从远到近绘制，保留扭结的穿插关系。
function bandPoint(a, p, variant) {
  const r = variant === 'loop' ? 279 : 218 + 82 * cos(3 * a);
  const x = r * cos(variant === 'knot' ? 2 * a : a),
    y = r * sin(variant === 'knot' ? 2 * a : a);
  const z = variant === 'loop' ? 91 * cos(2 * a) : 142 * sin(3 * a);
  const tilt = 0.54 + 1.55 * p;
  return { x: x * cos(tilt) - z * sin(tilt), y, z: z * cos(tilt) + x * sin(tilt) };
}
function layout(ctx, g) {
  const { bg, mid, fg, key, p, t, variant, open } = phase(ctx);
  const wash = `<defs><radialGradient id="aura"><stop stop-color="${mid}"/><stop offset="100%" stop-color="${bg}"/></radialGradient>
 <radialGradient id="glass" cx=".35" cy=".28" r=".78">
 <stop stop-color="${fg}"/><stop offset=".16" stop-color="${key}"/><stop offset=".47" stop-color="${mid}"/>
 <stop offset=".72" stop-color="${bg}"/><stop offset=".86" stop-color="${mid}"/><stop offset=".93" stop-color="${key}"/><stop offset="1" stop-color="${fg}"/></radialGradient></defs>`;
  const points = Array.from({ length: 204 }, (_, i) => bandPoint((i * tau) / 204, p, variant)).sort(
    (a, b) => a.z - b.z,
  );
  const torus = points.map(({ x, y, z }) => dot(x, y, 74 + z * 0.057, 'url(#glass)')).join('');
  const sculpture = group(
    g.tall ? 'translate(533 1030) scale(1.19)' : 'translate(1390 523) scale(1.24)',
    dot(0, 0, 611, 'url(#aura)') +
      group(`rotate(${round(-63 + 83 * p)}) scale(${0.64 + 0.36 * open})`, torus) +
      spark(220 * cos(t), 281 * sin(t), 26 + 14 * sin(2 * t), fg),
  );
  return poster(ctx, g, wash + sculpture, {
    align: g.tall ? 'center' : 'left',
    rect: g.tall ? [90, 210, 850, 298] : [143, 359, 805, 307],
    style: 'font-weight:600;letter-spacing:-.06em',
    small: 'font-weight:400;color:var(--key);letter-spacing:.18em',
  });
}
