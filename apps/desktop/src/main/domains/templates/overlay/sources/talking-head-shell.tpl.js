__LT_HEADER__
let ink = 'rgb(250,251,253)';
let muted = 'rgb(208,217,229)';
let badgeBg = 'rgba(255,255,255,.14)';
function isDarkBg(hex) {
  const s = String(hex || '#101215').replace('#', '');
  const r = parseInt(s.slice(0, 2), 16) || 0;
  const gg = parseInt(s.slice(2, 4), 16) || 0;
  const b = parseInt(s.slice(4, 6), 16) || 0;
  return 0.299 * r + 0.587 * gg + 0.114 * b < 140;
}
function clamp(value) { return Math.max(0, Math.min(1, value)); }
// 测量入口没有 Canvas 句柄，按全宽字预留一至两行。绘制时再按实际字形宽度折行。
function lineCount(text, width, size) {
  return text.includes('\n') || Array.from(text).length * size > width ? 2 : 1;
}
function layout(ctx) {
  const { width, height, props, progress } = ctx;
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const w = width * (portrait ? __LT_PORTRAIT_W__ : __LT_LANDSCAPE_W__);
  const h = contentHeight(props, w / unit) * unit;
  const left = width * 0.06;
  const right = width * (portrait ? 0.88 : 0.94) - w;
  let x = right;
  if (props.placement === 'left' || props.placement === 'top_left' || props.placement === 'lower_third') x = left;
  if (props.placement === 'top_center') x = (width - w) / 2;
  const top = height * 0.065;
  const bottom = height * ((portrait ? __LT_SUB_PORTRAIT__ : __LT_SUB_LANDSCAPE__) - 0.04);
  let y = top;
  if (props.placement === 'lower_third') y = bottom - h;
  else if (!portrait && (props.placement === 'left' || props.placement === 'right')) y = (top + bottom - h) / 2;
  // 带一次回弹的进场位移完全由片段进度决定，靠近字幕时向上钳位。
  const t = clamp(progress / 0.16) - 1;
  y = Math.min(bottom - h, y - 20 * unit * t * t * (2.7 * t + 1.7));
  const alpha = Math.min(clamp(progress / 0.07), clamp((1 - progress) / 0.12));
  return { x, y, width: w, height: h, unit, alpha };
}
function panel(g, x, y, w, h, radius, color) {
  g.beginPath();
  g.roundRect(x, y, w, h, radius);
  g.fillStyle = color;
  g.fill();
}
function drawText(g, value, x, y, width, size, maxLines, weight, color, family) {
  g.font = weight + ' ' + size + 'px ' + family;
  g.fillStyle = color;
  let line = '';
  let row = 0;
  for (const ch of value) {
    if (line && (ch === '\n' || g.measureText(line + ch).width > width)) {
      if (row + 1 === maxLines) {
        while (line && g.measureText(line + '…').width > width) line = Array.from(line).slice(0, -1).join('');
        g.fillText(line + '…', x, y, width);
        return;
      }
      g.fillText(line, x, y, width);
      row++;
      y += size * 1.1;
      line = '';
    }
    if (ch !== '\n') line += ch;
  }
  if (line) g.fillText(line, x, y, width);
}
__LT_BODY__
export function renderFrame(ctx) {
  ctx.clear();
  const box = layout(ctx);
  if (box.alpha <= 0) return;
  const g = ctx.ctx2d;
  const w = box.width / box.unit;
  const h = box.height / box.unit;
  const dark = isDarkBg(ctx.theme.background);
  ink = dark ? 'rgb(250,251,253)' : 'rgb(24,24,27)';
  muted = dark ? 'rgb(208,217,229)' : 'rgb(82,88,102)';
  badgeBg = dark ? 'rgba(255,255,255,.14)' : 'rgba(15,23,42,.09)';
  g.save();
  g.translate(box.x, box.y);
  g.scale(box.unit, box.unit);
  g.globalAlpha = box.alpha;
  // 随作品明暗极性切换磨砂玻璃外壳，保证浅色与深色主题都具备高可读对比度。
  panel(g, 0, 4, w, h - 4, 22, dark ? 'rgba(5,9,16,.12)' : 'rgba(15,23,42,.08)');
  panel(g, 2, 3, w - 4, h - 6, 20, dark ? 'rgba(5,9,16,.18)' : 'rgba(15,23,42,.12)');
  panel(g, 4, 1, w - 8, h - 8, 18, dark ? 'rgba(17,23,36,.88)' : 'rgba(252,252,250,.92)');
  g.strokeStyle = dark ? 'rgba(255,255,255,.32)' : 'rgba(15,23,42,.14)';
  g.lineWidth = 1.5;
  g.stroke();
  g.textBaseline = 'top';
  drawContent(g, ctx.props, w, ctx.props.accentColor || ctx.theme.accent, ctx.theme.fontFamily || 'sans-serif', ctx.progress);
  g.restore();
}
export function measureElements(ctx) {
  const { x, y, width, height, alpha } = layout(ctx);
  return alpha > 0 ? [{ id: '__LT_TEMPLATE_ID__', box: { x, y, width, height }, opaqueBackdrop: false }] : [];
}
