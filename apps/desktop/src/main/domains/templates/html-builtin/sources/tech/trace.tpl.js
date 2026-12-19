// 同一条请求只沿实际经过的链路往返。命中时源站保持暗态。
function layout(ctx, g) {
  const { bg, fg, mid, key, p, open } = phase(ctx);
  const { client, cache, origin, route } = ctx.props;
  const hit = route === 'hit' || (route === 'compare' && p >= 0.5);
  const step = route === 'compare' ? (hit ? 2 * p - 1 : 2 * p) : p;
  const progress = Math.min(1, step / 0.92);
  const distance = hit ? 1 : 2;
  const position = distance * (1 - Math.abs(2 * progress - 1));
  const reached = Math.min(distance, 2 * distance * progress);
  const lanes = repeat(2, (i) => {
    const color = i < distance ? key : mid;
    const line = `M${123 + i * 293} 338h293`;
    return stroke(line, mid, 18) + sweep(line, 7, color, Math.max(0, Math.min(1, reached - i)));
  });
  const servers = repeat(3, (i) => {
    const lit = reached >= i;
    const edge = lit ? key : ctx.motion.mixHex(bg, fg, 0.5);
    const n = [1, 2, 3][i];
    const slab = 'M-108 0L0 -55L108 0L0 55Z';
    const stack = repeat(n, (k) =>
      at(
        0,
        -k * 43 * open,
        path('M-108 0V28L0 84L108 28V0L0 55Z', mid, `stroke="${edge}" stroke-width="3"`) +
          path(slab, bg, `stroke="${edge}" stroke-width="3"`) +
          dot(82, 29, 5, edge) +
          dot(65, 37, 5, edge),
      ),
    );
    const top = at(0, -(n - 1) * 43 * open, group('scale(.68)', path(slab, lit ? key : mid)));
    return at(
      123 + i * 293,
      338,
      stack + top + glyph([client, cache, origin][i], [0, 155, 241, 43], lit ? fg : edge),
    );
  });
  const x = 123 + position * 293;
  const packet = at(
    x,
    180,
    fadeIn(0.13, dot(0, 0, 51, key)) +
      dot(0, 0, 22, key) +
      dot(0, 0, 10, bg) +
      stroke('M0 26V83', key, 3),
  );
  const status = hit ? '命中 · 直接返回' : '未命中 · 回源';
  const label = shape([195, 565, 448, 90], 45, key) + glyph(status, [419, 609, 410, 42], bg);
  const gridlines = repeat(32, (i) =>
    stroke(`M-200 ${i * 80 - 500}l2450 1225 M-200 ${i * 80 + 550}l2450 -1225`, key, 1.5, 0.095),
  );
  const glow =
    `<defs><radialGradient id="signal"><stop stop-color="${key}" stop-opacity=".17"/><stop offset="1" stop-color="${key}" stop-opacity="0"/></radialGradient></defs>` +
    dot(g.tall ? 490 : 1340, g.tall ? 970 : 430, 740, 'url(#signal)');
  const symbol = repeat(4, (i) => block(i * 22, 35 - i * 10, 14, 15 + i * 10, key));
  return lesson(ctx, g, lanes + servers + packet + label, {
    background: glow + gridlines,
    emblem: symbol,
  });
}
