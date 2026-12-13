import {
  formatSceneTemplateHeader,
  isNewsProductOverlayId,
  type NewsProductOverlayId,
  OVERLAY_TEMPLATE_DEFAULTS,
  SCENE_TEMPLATE_CATALOG,
  validateOverlayTemplateProps,
  type OverlayTemplateId,
  type VideoToolInput,
} from '@linetest/contracts';
import { computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';
import { buildNewsProductSource } from './news-product-templates.js';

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
function source(templateId: 'overlay_keyword_pop' | 'overlay_talking_callout') {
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

// 物化后各模板独立运行。显隐、位移和可见区域只取决于当前帧进度。
const vlogPrelude = `
function ease(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}
function line(g, text, x, y, maxWidth, size, family, color, align) {
  g.font = size + 'px ' + family;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillText(text, x, y, maxWidth);
}
`;

// 短边 1080 为设计坐标系。局部包装在同一测量框内绘制，包括文字阴影和纸片倾角。
const vlogLocalLayout = `
function layout(ctx) {
  const { width, height, props, progress } = ctx;
  const unit = Math.min(width, height) / 1080;
  const { w, h } = contentSize(props, width / unit);
  const bottom = height * ((height > width ? ${subtitleTop.portrait} : ${subtitleTop.landscape}) - 0.04);
  const entry = ease(progress / 0.14);
  const alpha = Math.min(entry, ease((1 - progress) / 0.14));
  const margin = width * 0.06;
  let x = margin;
  let y = height * 0.135;
  if (props.placement === 'center') {
    x = (width - w * unit) / 2;
    y = (height - h * unit) / 2;
  }
  if (props.placement.endsWith('_right')) x = width - margin - w * unit;
  if (props.placement.startsWith('bottom_')) y = bottom - (h + 16) * unit;
  y = Math.min(bottom - h * unit, y + (1 - entry) * 16 * unit);
  return { box: { x, y, width: w * unit, height: h * unit }, unit, w, h, alpha, entry };
}
`;

const vlogTitleBody = `
function contentSize(props, available) {
  const textWidth = Math.max(props.title.length * 84, (props.subtitle || '').length * 33, (props.meta || '').length * 23);
  return { w: Math.min(available * 0.86, Math.max(360, textWidth + 80)), h: 164 + (props.subtitle ? 44 : 0) + (props.meta ? 34 : 0) };
}
function drawVlogTitle(g, props, w, h, accent, family, entry) {
  const center = props.placement === 'center';
  const align = center ? 'center' : 'left';
  const x = center ? w / 2 : 40;
  const ruleCenter = center ? x : x + 46;
  const half = 46 * entry;
  g.fillStyle = accent;
  g.fillRect(ruleCenter - half, 29, half * 2, 2);
  line(g, props.title, x, 96, w - 80, 84, 'serif', '#fffaf0', align);
  if (props.subtitle) {
    g.letterSpacing = '4px';
    line(g, props.subtitle, x, 162, w - 80, 27, family, '#f9f3e9', align);
    g.letterSpacing = '0px';
  }
  if (props.meta) line(g, props.meta, x, h - 34, w - 80, 20, 'monospace', '#efe6d6', align);
}
`;

const locationStampBody = `
function contentSize(props, available) {
  const textWidth = Math.max(props['location'].length * 36, ((props.timeLabel || '').length + 2) * 20, (props.caption || '').length * 23);
  return { w: Math.min(available * 0.72, Math.max(182, textWidth + 74)), h: 82 + (props.timeLabel ? 30 : 0) + (props.caption ? 32 : 0) };
}
function drawLocationStamp(g, props, w, h, accent, family, entry) {
  g.fillStyle = accent;
  g.fillRect(18, 18, 3, (h - 36) * entry);
  const x = 39;
  const nameY = props.timeLabel ? 70 : 40;
  if (props.timeLabel) line(g, '• ' + props.timeLabel, x, 32, w - 72, 20, 'monospace', '#f1e7d5', 'left');
  line(g, props['location'], x, nameY, w - 72, 36, family, '#fffaf0', 'left');
  if (props.caption) line(g, props.caption, x, nameY + 36, w - 72, 23, family, '#eee7db', 'left');
}
`;

const polaroidBody = `
function paperSize(props) {
  return { width: 384, height: 114 + (props.note ? 40 : 0) + (props.date ? 32 : 0) };
}
function contentSize(props) {
  const paper = paperSize(props);
  const angle = Math.abs(props.tiltDegrees) * Math.PI / 180;
  // 留出胶带、投影，再求旋转后的外接框。
  const w = paper.width + 48;
  const h = paper.height + 56;
  return { w: w * Math.cos(angle) + h * Math.sin(angle), h: h * Math.cos(angle) + w * Math.sin(angle) };
}
function drawPolaroidNote(g, props, w, h, accent, family, entry, unit) {
  const paper = paperSize(props);
  const pw = paper.width;
  const ph = paper.height;
  g.translate(w / 2, h / 2);
  g.rotate(props.tiltDegrees * Math.PI / 180);
  g.translate(-pw / 2, -ph / 2);
  g.shadowColor = 'rgba(40,30,20,.30)';
  g.shadowBlur = 10 * unit;
  g.shadowOffsetY = 4 * unit;
  g.fillStyle = '#faf4e7';
  g.fillRect(0, 0, pw, ph);
  g.shadowColor = 'transparent';
  g.fillStyle = 'rgba(205,187,150,.76)';
  g.fillRect(pw / 2 - 45, -10, 90, 22);
  line(g, props.title, 26, 53, pw - 52, 35, '"Kaiti SC","STKaiti",cursive', '#3d322b', 'left');
  g.fillStyle = '#d7cbba';
  g.fillRect(26, 84, pw - 52, 1.5);
  if (props.note) line(g, props.note, 26, 112, pw - 52, 22, family, '#65594c', 'left');
  if (props.date) {
    g.save();
    g.fillStyle = accent;
    g.globalAlpha *= 0.22;
    g.fillRect(pw - 193, ph - 37, 167, 25);
    g.restore();
    line(g, props.date, pw - 32, ph - 24, 154, 16, 'monospace', '#675446', 'right');
  }
}
`;

const chapterBody = `
function contentSize(props, available) {
  const textWidth = Math.max(props.title.length * 68, props.chapter.length * 33, (props.subtitle || '').length * 25);
  return { w: Math.min(available * 0.86, Math.max(360, textWidth + 88)), h: 208 + (props.subtitle ? 37 : 0) };
}
function drawChapterCard(g, props, w, h, accent, family, entry) {
  const center = props.placement === 'center';
  const x = center ? w / 2 : 44;
  const align = center ? 'center' : 'left';
  g.letterSpacing = '5px';
  line(g, props.chapter.toUpperCase(), x, 38, w - 88, 25, 'monospace', '#f5e8ce', align);
  g.letterSpacing = '0px';
  const mid = center ? x : x + 62;
  g.fillStyle = accent;
  g.fillRect(mid - 62 * entry, 81, 124 * entry, 2);
  line(g, props.title, x, 144, w - 88, 68, 'serif', '#fffaf0', align);
  if (props.subtitle) line(g, props.subtitle, x, 204, w - 88, 24, family, '#f1e7d9', align);
}
`;

const letterboxBody = `
function letterboxLayout(ctx) {
  const ratio = ctx.props.barHeightRatio ?? (ctx.height > ctx.width ? 0.065 : 0.095);
  const full = ctx.height * ratio;
  const shown = full * Math.min(ease(ctx.progress / 0.08), ease((1 - ctx.progress) / 0.08));
  return { full, shown };
}
export function renderFrame(ctx) {
  ctx.clear();
  const { full, shown } = letterboxLayout(ctx);
  if (!shown) return;
  const { width, height, props } = ctx;
  const g = ctx.ctx2d;
  const y = height - shown;
  g.save();
  g.fillStyle = 'rgba(0,0,0,' + (props.barOpacity ?? 0.92) + ')';
  g.fillRect(0, 0, width, shown);
  g.fillRect(0, y, width, shown);
  // 下边带两端按需容纳胶片和日期，为居中短句对称预留空间，使短句始终居中。
  g.beginPath();
  g.rect(0, y, width, shown);
  g.clip();
  const baseline = y + shown / 2;
  const unit = Math.min(width, height) / 1080;
  // 边带容得下一行字后再渐显，进退场都能看见完整字形。
  g.globalAlpha = ease((shown / full - 0.65) / 0.35);
  if (props.caption) line(g, props.caption, width / 2, baseline, width * (props.dateStamp || props.filmStock ? 0.52 : 0.90), Math.min(34 * unit, full * 0.43), 'serif', '#f5f1e8', 'center');
  if (props.filmStock) line(g, props.filmStock, width * 0.04, baseline, width * 0.18, Math.min(18 * unit, full * 0.29), 'monospace', '#a49f96', 'left');
  if (props.dateStamp) line(g, props.dateStamp, width * 0.96, baseline, width * 0.18, Math.min(22 * unit, full * 0.32), 'monospace', props.accentColor || ctx.theme.accent, 'right');
  g.restore();
}
export function measureElements(ctx) {
  const { shown } = letterboxLayout(ctx);
  if (!shown) return [];
  return [
    { id: 'letterbox-top', box: { x: 0, y: 0, width: ctx.width, height: shown }, opaqueBackdrop: false },
    { id: 'letterbox-bottom', box: { x: 0, y: ctx.height - shown, width: ctx.width, height: shown }, opaqueBackdrop: false },
  ];
}
`;

const cameraBody = `
function cameraLayout(ctx) {
  const { width, height, props } = ctx;
  const unit = Math.min(width, height) / 1080;
  const inset = width * 0.06;
  const top = height * 0.135;
  const bottom = height * Math.min(0.865, (height > width ? ${subtitleTop.portrait} : ${subtitleTop.landscape}) - 0.04);
  const cap = (width / 2 - inset) / unit - 12;
  const rightW = props.cameraLabel ? Math.min(cap, props.cameraLabel.length * 23 + 46) : 32;
  const metaW = props.meta ? Math.min(cap, props.meta.length * 21 + 46) : 32;
  const boxes = [
    { x: inset, y: top, width: 226 * unit, height: 49 * unit },
    { x: width - inset - rightW * unit, y: top, width: rightW * unit, height: 49 * unit },
    { x: inset, y: bottom - 49 * unit, width: metaW * unit, height: 49 * unit },
    { x: width - inset - 32 * unit, y: bottom - 49 * unit, width: 32 * unit, height: 49 * unit }
  ];
  if (props.showCrosshair) boxes.push({ x: width / 2 - 12 * unit, y: height / 2 - 12 * unit, width: 24 * unit, height: 24 * unit });
  return { boxes, unit, alpha: Math.min(ease(ctx.progress / 0.08), ease((1 - ctx.progress) / 0.08)) };
}
export function renderFrame(ctx) {
  ctx.clear();
  const { boxes, unit, alpha } = cameraLayout(ctx);
  if (!alpha) return;
  const g = ctx.ctx2d;
  const props = ctx.props;
  // 以片段本地时间驱动闪灯和 24 小时制时间码，逐帧跳转无需保留状态。
  const seconds = Math.floor(ctx.timeSec + props.timecodeOffsetSec) % 86400;
  const timecode = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  boxes.forEach((box, i) => {
    g.save();
    g.translate(box.x, box.y);
    g.scale(unit, unit);
    g.globalAlpha = alpha;
    const w = box.width / unit;
    const h = box.height / unit;
    g.fillStyle = props.accentColor || '#f2ead9';
    if (i === 4) {
      g.fillRect(0, 11, 24, 2);
      g.fillRect(11, 0, 2, 24);
    } else {
      const left = i % 2 === 0;
      const top = i < 2;
      g.fillRect(left ? 0 : w - 30, top ? 0 : h - 2, 30, 2);
      g.fillRect(left ? 0 : w - 2, top ? 0 : h - 30, 2, 30);
      if (i === 0) {
        if (Math.floor(ctx.timeSec * 2) % 2 === 0) {
          g.beginPath();
          g.arc(22, 24, 5, 0, Math.PI * 2);
          g.fillStyle = '#f25e51';
          g.fill();
        }
        line(g, 'REC ' + timecode, 37, 25, w - 42, 22, 'monospace', '#fff8ea', 'left');
      }
      if (i === 1 && props.cameraLabel) line(g, props.cameraLabel, w - 20, 25, w - 32, 22, 'monospace', '#fff8ea', 'right');
      if (i === 2 && props.meta) line(g, props.meta, 20, h - 23, w - 32, 20, 'monospace', '#f2ead9', 'left');
    }
    g.restore();
  });
}
export function measureElements(ctx) {
  const { boxes, alpha } = cameraLayout(ctx);
  return alpha ? boxes.map((box, i) => ({ id: 'camera-rec-' + i, box, opaqueBackdrop: false })) : [];
}
`;

/** 每个模板只物化自身用到的绘制函数，既有口播模板沿用原版正文。 */
function overlaySource(templateId: Exclude<OverlayTemplateId, NewsProductOverlayId>) {
  if (templateId === 'overlay_keyword_pop' || templateId === 'overlay_talking_callout')
    return source(templateId);
  const header = formatSceneTemplateHeader(templateId);
  if (templateId === 'overlay_letterbox_caption')
    return header + '\n' + vlogPrelude + letterboxBody;
  if (templateId === 'overlay_camera_rec') return header + '\n' + vlogPrelude + cameraBody;
  const localBodies = {
    overlay_vlog_title: [vlogTitleBody, 'drawVlogTitle'],
    overlay_location_stamp: [locationStampBody, 'drawLocationStamp'],
    overlay_polaroid_note: [polaroidBody, 'drawPolaroidNote'],
    overlay_chapter_card: [chapterBody, 'drawChapterCard'],
  } as const;
  const [body, draw] = localBodies[templateId];
  return `${header}
${vlogPrelude}${vlogLocalLayout}${body}
export function renderFrame(ctx) {
  ctx.clear();
  const { box, unit, w, h, alpha, entry } = layout(ctx);
  if (!alpha) return;
  const g = ctx.ctx2d;
  g.save();
  g.translate(box.x, box.y);
  g.scale(unit, unit);
  // 文字和纸张已留出阴影空间，最外层的模糊采样也限制在上报框内。
  g.beginPath();
  g.rect(0, 0, w, h);
  g.clip();
  g.globalAlpha = alpha;
  g.shadowColor = 'rgba(6,10,16,.55)';
  g.shadowBlur = 18 * unit;
  ${draw}(g, ctx.props, w, h, ctx.props.accentColor || ctx.theme.accent, ctx.theme.fontFamily, entry, unit);
  g.restore();
}
export function measureElements(ctx) {
  const { box, alpha } = layout(ctx);
  return alpha ? [{ id: '${templateId}', box, opaqueBackdrop: false }] : [];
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
  const defaultProps = checked.data as VideoToolInput<'propose_custom_scene'>['props'];
  if (isNewsProductOverlayId(templateId))
    return { ...buildNewsProductSource(templateId, defaultProps), defaultProps };
  const meta = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
  if (!meta) throw new Error('未知透明包装模板：' + templateId);
  return { meta, code: overlaySource(templateId), defaultProps };
}
