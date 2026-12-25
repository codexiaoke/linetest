import { escapeMarkup as escape } from '../core/escape-markup.js';
import { FORMULA_STYLE } from '../core/formula-style.js';
import type { Box, EvaluatedFrame, FrameLayer, TransitionOverlay } from '../core/frame-types.js';
import { center } from '../core/geometry.js';
import { resolveInlineMediaMarkup } from '../core/inline-media.js';
import { isDarkBackground } from '../core/theme.js';
import { hashStableSeed } from '../motion/math-sampling.js';
import { compositeEffect } from './render-effects.js';
import {
  blur,
  clipTo,
  fontName,
  rect,
  renderElement,
  renderMedia,
  renderSurface,
  type FrameTheme,
  type MediaFrameImages,
  type SurfaceFrameImages,
} from './render-parts.js';

export { fontName, type MediaFrameImages, type SurfaceFrameImages };

interface RenderLayerInput {
  readonly layer: FrameLayer;
  readonly frame: EvaluatedFrame;
  readonly id: string;
  readonly images: MediaFrameImages;
  readonly surfaceImages: SurfaceFrameImages;
  readonly prefix: string;
}

/** 主轨与根画布共用作品底板；标记和纹理均在当前独立 SVG 内解析。 */
function backdrop(box: Box, theme: FrameTheme, prefix: string): string {
  const pattern = theme.surfacePattern ?? 'dots';
  let surface = rect(box, `fill="${theme.background}"`) + rect(box, `fill="url(#${prefix}glow)"`);
  if (pattern !== 'clean') surface += rect(box, `fill="url(#${prefix}${pattern})"`);
  if (pattern === 'blueprint') {
    const arm = Math.min(box.width, box.height) / 160;
    const marks = [box.x + 4 * arm, box.x + box.width - 4 * arm].flatMap((x) =>
      [box.y + 4 * arm, box.y + box.height - 4 * arm].map(
        (y) => `M${x - arm} ${y}h${2 * arm}M${x} ${y - arm}v${2 * arm}`,
      ),
    );
    surface += `<path d="${marks.join(' ')}" fill="none" stroke="${theme.foreground}" stroke-width="${arm / 5}" opacity="0.42"/>`;
  }
  return surface;
}

function renderLayer(input: RenderLayerInput): string {
  const { layer, frame, id, images, surfaceImages, prefix } = input;
  let content = layer.elements
    .filter((e) => !(e.opaqueBackdrop && e.parts.length === 0))
    .map((e, i) => renderElement(e, frame.theme, id + 'o' + i, prefix + 'arrow'))
    .join('');
  if (layer.inlineMedia?.length) {
    content = resolveInlineMediaMarkup(content, layer.inlineMedia, images);
  }
  if (layer.surface) {
    content = renderSurface(layer.surface, layer.box, frame.theme, surfaceImages) + content;
  }
  if (layer.media) {
    content =
      renderMedia({
        media: layer.media,
        box: layer.box,
        theme: frame.theme,
        id: id + 'm',
        images,
      }) + content;
  }
  // 主镜头拥有自己的底色，滑入或擦除时会盖住上一镜；叠加轨保留透明区域。
  if (layer.trackKind === 'main') content = backdrop(layer.box, frame.theme, prefix) + content;
  for (const [index, effect] of layer.effects.entries()) {
    content = compositeEffect({
      effect,
      content,
      layer,
      theme: frame.theme,
      id: id + 'e' + index,
    });
  }
  const c = center(layer.box);
  const scale = layer.transitionScale;
  content = `<g transform="translate(${layer.offsetX} ${layer.offsetY}) matrix(${scale} 0 0 ${scale} ${c.x * (1 - scale)} ${c.y * (1 - scale)}) rotate(${layer.rotationDegrees} ${c.x} ${c.y})">${content}</g>`;
  const motion = layer.transitionBlur;
  if (motion && (motion.x > 0.05 || motion.y > 0.05)) {
    content = blur(id + 'tb', content, `${motion.x} ${motion.y}`);
  }
  if (layer.transitionPixelate && layer.transitionPixelate > 1) {
    const cell = Math.max(2, Math.round(layer.transitionPixelate));
    const radius = Math.max(1, Math.ceil(cell / 2));
    content = `<defs><filter id="${id}px" x="0" y="0" width="100%" height="100%"><feFlood x="0" y="0" width="1" height="1"/><feComposite width="${cell}" height="${cell}"/><feTile result="tiles"/><feComposite in="SourceGraphic" in2="tiles" operator="in"/><feMorphology operator="dilate" radius="${radius}"/></filter></defs><g filter="url(#${id}px)">${content}</g>`;
  }
  if (layer.transitionClipPath) {
    content = `<defs><clipPath id="${id}cp"><path d="${escape(layer.transitionClipPath)}"/></clipPath></defs><g clip-path="url(#${id}cp)">${content}</g>`;
  }
  if (layer.transitionClipRects) {
    const rects = layer.transitionClipRects.map((box) => rect(box, '')).join('');
    content = `<defs><clipPath id="${id}cb">${rects}</clipPath></defs><g clip-path="url(#${id}cb)">${content}</g>`;
  }
  if (layer.wipeRect) content = clipTo(id + 'wipe', layer.wipeRect, content);
  return `<g data-clip-id="${escape(layer.clipId)}" opacity="${layer.opacity}" style="mix-blend-mode:${layer.blendMode}">${content}</g>`;
}

function frameDefs(theme: FrameTheme, prefix: string, unit: number): string {
  const pattern = theme.surfacePattern ?? 'dots';
  const dark = isDarkBackground(theme.background);
  const ink = theme.foreground;
  const glowInk = pattern === 'paper' ? '#dba55c' : theme.accent;
  const glow = (dark ? 0.12 : 0.075) * (pattern === 'clean' ? 0.35 : 1);
  let tile = '';
  let size = 24;
  switch (pattern) {
    case 'dots':
      tile = `<circle cx="12" cy="12" r="1.1" fill="${ink}"/>`;
      break;
    case 'grid':
      size = 28;
      tile = `<path d="M0 28V0H28" fill="none" stroke="${ink}"/>`;
      break;
    case 'paper':
      size = 18;
      tile = `<path d="M0 3.5H18 M0 12H18" stroke="${ink}" stroke-width=".55"/><g fill="${ink}"><circle cx="4.1" cy="7" r=".65"/><circle cx="13" cy="16.4" r=".45"/></g>`;
      break;
    case 'blueprint':
      size = 80;
      tile = `<path d="M0 80V0H80" fill="none" stroke="${ink}" stroke-width="2"/><path d="M20 0V80 M40 0V80 M60 0V80 M0 20H80 M0 40H80 M0 60H80" stroke="${ink}" opacity=".5"/>`;
      break;
  }
  const texture = tile
    ? `<pattern id="${prefix}${pattern}" patternUnits="userSpaceOnUse" width="${unit * size}" height="${unit * size}" viewBox="0 0 ${size} ${size}"><g opacity="${dark ? 0.13 : 0.095}">${tile}</g></pattern>`
    : '';
  return `<defs><radialGradient id="${prefix}glow" cx="0.48" cy="0" r="0.86"><stop offset="0" stop-color="${glowInk}" stop-opacity="${glow}"/><stop offset="1" stop-color="${glowInk}" stop-opacity="0"/></radialGradient>${texture}<marker id="${prefix}arrow" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0.6 0.8L7.4 4L0.6 7.2L2.1 4Z" fill="context-stroke"/></marker></defs>`;
}

/** 漏光的两处光源沿相反方向扫过画面；快门高光保留边缘层次。渐变 ID 限于当前帧与遮罩。 */
function renderTransitionOverlay(overlay: TransitionOverlay, canvas: Box, id: string): string {
  const { color, opacity } = overlay;
  if (!overlay.kind || overlay.kind === 'solid') {
    return rect(canvas, `fill="${color}" opacity="${opacity}"`);
  }
  let gradients: string;
  let highlights = rect(canvas, `fill="url(#${id})"`);
  if (overlay.kind === 'light_leak') {
    const p = overlay.progress;
    gradients =
      `<radialGradient id="${id}" cx="${-0.18 + 1.18 * p}" cy="${0.72 - 0.24 * p}" r=".78"><stop stop-color="#ffdf88"/><stop offset=".42" stop-color="${color}" stop-opacity=".84"/><stop offset="1" stop-color="#eb416f" stop-opacity="0"/></radialGradient>` +
      `<radialGradient id="${id}rim" cx="${1.15 - 0.38 * p}" cy="${0.08 + 0.28 * p}" r=".62"><stop stop-color="#ffbc74" stop-opacity=".8"/><stop offset=".48" stop-color="#d95b87" stop-opacity=".36"/><stop offset="1" stop-color="#d95b87" stop-opacity="0"/></radialGradient>`;
    highlights += rect(canvas, `fill="url(#${id}rim)"`);
  } else {
    gradients = `<radialGradient id="${id}" cx=".5" cy=".48" r=".76"><stop stop-color="${color}"/><stop offset=".52" stop-color="#ffeecf" stop-opacity=".88"/><stop offset="1" stop-color="#ffd5aa" stop-opacity=".54"/></radialGradient>`;
  }
  return `<defs>${gradients}</defs><g opacity="${opacity}" style="mix-blend-mode:screen" pointer-events="none">${highlights}</g>`;
}

/** 输出独立 SVG 片段。素材与自定义表面只接受已光栅化的内嵌帧，缺帧保留可定位占位；公式与选取属性来自可信求值结果。 */
export function renderFrameToHtml(
  frame: EvaluatedFrame,
  mediaFrames: MediaFrameImages = {},
  surfaceFrames: SurfaceFrameImages = {},
): string {
  const { widthPx: w, heightPx: h } = frame.viewport;
  const theme = frame.theme;
  const hasFormula = frame.layers.some((l) => l.elements.some((e) => e.kind === 'math_formula'));
  const css = hasFormula
    ? `<style>@scope (.linetest-frame) {${FORMULA_STYLE} .katex,.katex *{font-family:inherit!important}}</style>`
    : '';
  // 快照对照可能在同一文档中显示相同帧号的两个不同画面，SVG 引用按求值内容区分。
  // 测量标记和带真实时刻的排版诊断不绘制，不能让静帧的 SVG 引用逐帧改变。
  const visual = frame.layers.some((l) => l.htmlIssues || l.htmlProbe)
    ? {
        ...frame,
        layers: frame.layers.map((layer) => ({
          ...layer,
          htmlIssues: undefined,
          htmlProbe: undefined,
        })),
      }
    : frame;
  const prefix = 'lt' + hashStableSeed(JSON.stringify(visual)).toString(36) + 'l';
  const layers = frame.layers
    .map((layer, i) =>
      renderLayer({
        layer,
        frame,
        id: prefix + i,
        images: mediaFrames,
        surfaceImages: surfaceFrames,
        prefix,
      }),
    )
    .join('');
  const canvas = { x: 0, y: 0, width: w, height: h };
  const dip = (frame.dipOverlays ?? [])
    .map((overlay, i) => renderTransitionOverlay(overlay, canvas, prefix + 'overlay' + i))
    .join('');
  const transparent = frame.viewport.overlayClipIds !== undefined;
  return `<svg class="linetest-frame" xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="all:initial;display:block;isolation:isolate;overflow:hidden;background-color:${transparent ? 'transparent' : theme.background.slice(0, 7)};width:${w}px;height:${h}px;color:${theme.foreground};font-family:${escape(fontName(theme.fontFamily))},sans-serif">${css}${frameDefs(theme, prefix, Math.min(w, h) / 1080)}${transparent ? '' : backdrop(canvas, theme, prefix)}${layers}${dip}</svg>`;
}
