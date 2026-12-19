// 随单个画件复制进作品。所有相位均从帧进度重建，末尾留一拍完整的版面。
const { sin, cos, PI } = Math;
const tau = 2 * PI;
const round = (n) => Math.round(n * 10) / 10;
function repeat(n, fn) {
  return Array.from({ length: n }, (_, i) => fn(i)).join('');
}
function group(transform, art) {
  return `<g transform="${transform}">${art}</g>`;
}
function dot(x, y, r, color) {
  return `<circle cx="${round(x)}" cy="${round(y)}" r="${round(r)}" fill="${color}"/>`;
}
function path(d, fill, extra = '') {
  return `<path d="${d}" fill="${fill}" ${extra}/>`;
}
function stroke(d, color, width, opacity = 1) {
  return path(d, 'none', `stroke="${color}" stroke-width="${width}" opacity="${opacity}"`);
}
function ramp(id, colors, axis = '') {
  return `<linearGradient id="${id}" ${axis}>${repeat(colors.length, (i) => `<stop offset="${round((100 * i) / (colors.length - 1))}%" stop-color="${colors[i]}"/>`)}</linearGradient>`;
}
function spark(x, y, r, c) {
  return group(
    `translate(${round(x)} ${round(y)}) scale(${round(r)})`,
    path('M0 -1Q.06 -.06 1 0Q.06 .06 0 1Q-.06 .06 -1 0Q-.06 -.06 0 -1', c),
  );
}
function block(x, y, w, h, color) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`;
}
function phase(ctx) {
  const p = Math.min(1, ctx.progress / 0.91);
  const { background: bg, foreground: fg, accent: key, surface } = ctx.theme;
  return {
    bg,
    fg,
    key,
    mid: surface || ctx.motion.mixHex(bg, fg, 0.22),
    p,
    t: tau * p,
    open: ctx.motion.smoothstep(0, 0.32, p),
    variant: ctx.props.variant,
  };
}
// 标题和副题在同一安全框内按真实字数收缩。所有作者输入只进入转义过的文字节点。
function poster(ctx, g, art, options = {}) {
  const {
    rect,
    align = 'center',
    tracking = 0,
    style = '',
    small = '',
    label = ctx.props.title,
    reveal = 1,
    before = false,
  } = options;
  const [x, y, width, height] = rect || (g.tall ? [90, 202, 850, 280] : [130, 325, 786, 290]);
  const { kicker } = ctx.props;
  const titleSize = fit(
    String(ctx.props.title).replace(/[MWmw]/g, '宽'),
    (width * 0.92) / (1 + tracking * 1.6),
    kicker ? height * 0.52 : height * 0.65,
  );
  // 海岬与花笺的副题会拉开至半个字距，长副题同样要留出字间空白。
  const subSize = fit(String(kicker).replace(/[MWmw]/g, '宽'), width * 0.56, height * 0.145);
  const show = enter(ctx, 0.08, 0.65);
  const title = `<div style="font-weight:900;letter-spacing:${tracking}em;font-size:${titleSize}px;${style}">${esc(label)}</div>`;
  const sub = kicker
    ? `<div style="font-size:${subSize}px;letter-spacing:.14em;font-weight:600;${small}">${esc(kicker)}</div>`
    : '';
  const copy = tile(
    'title',
    [x, y + 20 * (1 - show), width, height],
    `text-align:${align};line-height:1.45;gap:${height * 0.02}px;opacity:${(0.12 + 0.88 * show) * reveal}`,
    before ? sub + title : title + sub,
  );
  return {
    items: [copy],
    backdrop: `<svg width="${g.w}" height="${g.h}" style="position:absolute;inset:0">${art}</svg>`,
  };
}
