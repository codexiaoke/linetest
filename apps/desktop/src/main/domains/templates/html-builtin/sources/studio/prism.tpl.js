// 三叶结沿切向展开薄带，旋转相机后按段深度绘制。相邻两段共用边，交叠处由近端遮住远端。
function spine(a, variant) {
  if (variant === 'knot')
    return [125 * (sin(a) + 2 * sin(2 * a)), 125 * (cos(a) - 2 * cos(2 * a)), -151 * sin(3 * a)];
  const ripple = variant === 'loop' ? 0 : 62 * cos(4 * a);
  return [
    (327 + ripple) * cos(a),
    (327 + ripple) * sin(a),
    110 * sin(a * (variant === 'loop' ? 2 : 3)),
  ];
}
function section(a, variant, t) {
  const [x, y, z] = spine(a, variant);
  const [xx, yy, zz] = spine(a + 0.001, variant);
  const angle = Math.atan2(yy - y, xx - x);
  const roll = 1.5 * a + 0.46 * sin(3 * a + t) + 0.75 * t;
  const tilt = 0.9 * sin(t * 0.86 + 0.58);
  const elevation = Math.atan2(zz - z, Math.hypot(xx - x, yy - y));
  const dx = -sin(angle) * cos(roll) - cos(angle) * sin(elevation) * sin(roll);
  const dy = cos(angle) * cos(roll) - sin(angle) * sin(elevation) * sin(roll);
  const dz = cos(elevation) * sin(roll);
  const point = (s) => {
    const u = x + s * dx,
      v = y + s * dy,
      d = z + s * dz;
    const depth = d * cos(tilt) - u * sin(tilt);
    const scale = 2100 / (2100 - depth);
    return [round((u * cos(tilt) + d * sin(tilt)) * scale), round(v * scale), depth];
  };
  const lo = point(-115),
    hi = point(115);
  return { x: lo[0], y: lo[1], u: hi[0], v: hi[1], z: (lo[2] + hi[2]) / 2, a };
}
function layout(ctx, g) {
  const { bg, mid, fg, key, p, t, variant, open } = phase(ctx);
  const stops = [bg, mid, key, fg, mid, bg, key];
  const table = repeat(28, (i) => {
    const shift = round((i / 28) * 100);
    return ramp(
      'glass' + i,
      stops,
      `x1="${shift - 40}%" x2="${shift + 60}%" y2="90%" spreadMethod="reflect"`,
    );
  });
  const wash = `<defs>${table}<radialGradient id="halo"><stop stop-color="${mid}" stop-opacity=".48"/><stop offset="1" stop-color="${bg}" stop-opacity="0"/></radialGradient></defs>`;
  const n = 218;
  const points = Array.from({ length: n + 1 }, (_, i) => section((i * tau) / n, variant, t));
  const faces = points.slice(0, n).map((v, i) => {
    const b = points[i + 1];
    const index = Math.round((1 + sin(5 * v.a - t)) * 13.5);
    const color = `url(#glass${index})`;
    const end = `${b.x} ${b.y}L${b.u} ${b.v}`;
    const shape = path(
      `M${v.x} ${v.y}L${end}L${v.u} ${v.v}Z`,
      color,
      `stroke="${color}" stroke-width="1.4"`,
    );
    const line = stroke(`M${v.x} ${v.y}L${v.u} ${v.v}`, fg, 1, 0.23);
    return { z: (v.z + b.z) / 2, body: shape + line };
  });
  const strip = faces
    .sort((a, b) => a.z - b.z)
    .map((f) => f.body)
    .join('');
  const x = g.tall ? 540 : 1365,
    y = g.tall ? 1118 : 538;
  const scale = 0.94 + 0.76 * (1 - open);
  const object = group(
    `translate(${x} ${y}) rotate(${round(-78 + 91 * p)}) scale(${scale})`,
    dot(0, 0, 790, 'url(#halo)') + strip,
  );
  return poster(ctx, g, wash + object, {
    rect: g.tall ? [88, 222, 851, 329] : [135, 345, 810, 377],
    align: g.tall ? 'center' : 'left',
    style: 'font-family:Helvetica Neue,Arial,sans-serif;font-weight:500;letter-spacing:-.075em',
    small: 'font-weight:400;letter-spacing:.4em',
    reveal: 0.1 + 0.9 * open,
  });
}
