import {
  formatSceneTemplateHeader,
  OVERLAY_TEMPLATE_DEFAULTS,
  validateOverlayTemplateProps,
  type OverlayTemplateId,
  type VideoToolInput,
} from '@linetest/contracts';
import { computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';

// 物化源码独立运行。两种画幅的字幕上沿由宿主推导，再按实际帧高等比换算。
const subtitleTop = {
  landscape: computeSubtitleOccupiedBounds({ aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 })
    .topRatio,
  portrait: computeSubtitleOccupiedBounds({ aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 })
    .topRatio,
};

const keywordBody = `
function keywordLines(props, w) {
  return lineCount(props.keyword, w - 49, 40);
}
function contentHeight(props, w) {
  return 78 + 44 * (keywordLines(props, w) - 1) + (props.kicker || props.badge ? 40 : 0) + (props.subtitle ? 25 * lineCount(props.subtitle, w - 49, 22) : 0);
}
function drawContent(g, props, w, accent, family) {
  let y = 21;
  if (props.badge || props.kicker) {
    let left = 24;
    if (props.badge) {
      panel(g, left, y, 66, 29, 14, 'rgba(255,255,255,.14)');
      drawText(g, props.badge, left + 10, y + 3, 46, 20, 1, 700, ink, family);
      left += 78;
    }
    if (props.kicker) drawText(g, props.kicker, left, y + 3, w - left - 24, 21, 1, 600, muted, family);
    y += 40;
  }
  panel(g, 12, y + 4, 4, 36, 2, accent);
  drawText(g, props.keyword, 25, y, w - 49, 40, keywordLines(props, w), 750, ink, family);
  if (props.subtitle) drawText(g, props.subtitle, 25, y + 44 * keywordLines(props, w), w - 49, 22, lineCount(props.subtitle, w - 49, 22), 450, muted, family);
}`;

const calloutBody = `
function rowHeight(point) { return point.detail ? 63 : 39; }
function headingHeight(props, w) { return 31 * lineCount(props.title, w - 60, 28); }
function contentHeight(props, w) {
  return 31 + headingHeight(props, w) + props.points.reduce((sum, point) => sum + rowHeight(point), 0);
}
function drawContent(g, props, w, accent, family, progress) {
  panel(g, 20, 21, 4, 30, 2, accent);
  drawText(g, props.title, 35, 18, w - 60, 28, lineCount(props.title, w - 60, 28), 700, ink, family);
  let y = 23 + headingHeight(props, w);
  const beats = props.revealMode === 'beats' ? (props.beats || []) : [];
  props.points.forEach((point, i) => {
    const lastBeat = beats.length ? beats[beats.length - 1] : 0;
    const at = beats[i] ?? (beats.length
      ? lastBeat + (1 - lastBeat) * (i - beats.length + 1) / (props.points.length - beats.length + 1)
      : 0.68 * i / props.points.length);
    const alpha = props.revealMode === 'all' ? 1 : clamp((progress - at) / 0.055);
    if (alpha > 0) {
      g.save();
      g.globalAlpha *= alpha;
      const x = 42 + (1 - alpha) * 8;
      panel(g, 22, y + 10, point.highlight ? 11 : 7, 5, 2.5, point.highlight ? accent : muted);
      drawText(g, point.label, x, y, w - x - 24, 24, 1, point.highlight ? 750 : 550, ink, family);
      if (point.detail) drawText(g, point.detail, x, y + 30, w - x - 24, 20, 1, 450, muted, family);
      g.restore();
    }
    y += rowHeight(point);
  });
}`;

/** 两种包装共用卡片几何、折行和动效；渲染和排版检查按同一帧进度取外接框。 */
function source(templateId: OverlayTemplateId) {
  const keyword = templateId === 'overlay_keyword_pop';
  return `${formatSceneTemplateHeader(templateId)}
const ink = 'rgb(250,251,253)';
const muted = 'rgb(208,217,229)';
function clamp(value) { return Math.max(0, Math.min(1, value)); }
// 测量入口没有 Canvas 句柄，按全宽字预留一至两行。绘制时再按实际字形宽度折行。
function lineCount(text, width, size) {
  return text.includes('\\n') || Array.from(text).length * size > width ? 2 : 1;
}
function layout(ctx) {
  const { width, height, props, progress } = ctx;
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const w = width * (portrait ? ${keyword ? 0.54 : 0.58} : ${keyword ? 0.25 : 0.27});
  const h = contentHeight(props, w / unit) * unit;
  const left = width * 0.06;
  const right = width * (portrait ? 0.88 : 0.94) - w;
  let x = right;
  if (props.placement === 'left' || props.placement === 'top_left' || props.placement === 'lower_third') x = left;
  if (props.placement === 'top_center') x = (width - w) / 2;
  const top = height * 0.065;
  const bottom = height * ((portrait ? ${subtitleTop.portrait} : ${subtitleTop.landscape}) - 0.04);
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
    if (line && (ch === '\\n' || g.measureText(line + ch).width > width)) {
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
    if (ch !== '\\n') line += ch;
  }
  if (line) g.fillText(line, x, y, width);
}
${keyword ? keywordBody : calloutBody}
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
  return alpha > 0 ? [{ id: '${templateId}', box: { x, y, width, height }, opaqueBackdrop: false }] : [];
}
`;
}

/** 构造可独立转译的版本化源码，拒绝带未知字段或非法节拍的参数。 */
export function buildOverlayTemplate(
  templateId: OverlayTemplateId,
  props?: Readonly<VideoToolInput<'propose_custom_scene'>['props']>,
) {
  const checked = validateOverlayTemplateProps(
    templateId,
    props === undefined ? OVERLAY_TEMPLATE_DEFAULTS[templateId] : props,
  );
  if (!checked.ok) throw new Error(checked.message);
  return {
    code: source(templateId),
    defaultProps: checked.data as VideoToolInput<'propose_custom_scene'>['props'],
  };
}
