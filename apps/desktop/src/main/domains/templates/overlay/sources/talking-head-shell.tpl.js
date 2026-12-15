__LT_HEADER__
const ink = 'rgb(250,251,253)';
const muted = 'rgb(208,217,229)';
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
  g.save();
  g.translate(box.x, box.y);
  g.scale(box.unit, box.unit);
  g.globalAlpha = box.alpha;
  // 分层阴影收在测量框内，玻璃面板只覆盖局部，背景保留透明像素。
  panel(g, 0, 4, w, h - 4, 22, 'rgba(5,9,16,.10)');
  panel(g, 2, 3, w - 4, h - 6, 20, 'rgba(5,9,16,.17)');
  panel(g, 4, 1, w - 8, h - 8, 18, 'rgba(17,23,36,.86)');
  g.strokeStyle = 'rgba(255,255,255,.48)';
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
