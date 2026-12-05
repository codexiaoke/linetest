import type {
  Box,
  EvaluatedFrame,
  FrameEffect,
  FrameElement,
  FrameLayer,
  FrameMedia,
  Part,
} from './frame-types.js';
import { center, intersection } from './geometry.js';
import { hashStableSeed } from './math-sampling.js';
import { FORMULA_STYLE } from './formula-style.js';

type Theme = EvaluatedFrame['theme'];
const escape = (v: string) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const attrs = (b: Box) => `x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}"`;
const rect = (b: Box, extra: string) => `<rect ${attrs(b)} ${extra}/>`;
// 引号、控制符和 CSS 元字符转义后只作为一个字体家族名使用。
const fontName = (value: string) =>
  "'" +
  Array.from(value, (ch) =>
    /[\p{L}\p{N} _-]/u.test(ch) ? ch : '\\' + ch.codePointAt(0)?.toString(16) + ' ',
  ).join('') +
  "'";

function renderPart(p: Part, theme: Theme, id: string): string {
  if (p.opacity <= 0) return '';
  switch (p.kind) {
    case 'rect':
      return rect(p.box, `fill="${theme[p.ink]}" opacity="${p.opacity}"`);
    case 'text': {
      if (!p.text) return '';
      const text = `<text x="${p.box.x}" y="${p.box.y + p.fontPx}" font-size="${p.fontPx}" textLength="${p.box.width}" lengthAdjust="spacingAndGlyphs" fill="${theme[p.ink]}" opacity="${p.opacity}" xml:space="preserve">${escape(p.text)}</text>`;
      return p.clipBox ? clipTo(id, p.clipBox, text) : text;
    }
    case 'path':
      return `<path d="${escape(p.d)}" fill="none" stroke="${theme[p.ink]}" stroke-width="${p.strokePx}" opacity="${p.opacity}" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${1 - p.progress}"/>`;
    case 'formula':
      return `<foreignObject ${attrs(p.box)} overflow="visible" opacity="${p.opacity}"><div xmlns="http://www.w3.org/1999/xhtml" style="white-space:nowrap;font-size:${p.fontPx}px;color:${theme.foreground}">${p.html}</div></foreignObject>`;
  }
}
function renderElement(e: FrameElement, theme: Theme, id: string): string {
  const c = center(e.box);
  const rotation = e.morph?.rotationDegrees ?? 0;
  const rotate = rotation ? ` transform="rotate(${rotation} ${c.x} ${c.y})"` : '';
  return `<svg${rotate} data-element-id="${escape(e.id)}" ${attrs(e.box)} viewBox="0 0 ${e.width} ${e.height}" preserveAspectRatio="none" opacity="${e.opacity}" overflow="hidden">${e.parts.map((p, i) => renderPart(p, theme, id + 'p' + i)).join('')}</svg>`;
}
function clipTo(id: string, b: Box, content: string) {
  return `<defs><clipPath id="${id}">${rect(b, '')}</clipPath></defs><g clip-path="url(#${id})">${content}</g>`;
}
function blur(id: string, content: string, radius: number) {
  return `<defs><filter id="${id}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${radius}"/></filter></defs><g filter="url(#${id})">${content}</g>`;
}
/** 宿主可提供已解码的指定源帧，键为素材 ID、源帧号，值为内嵌 PNG、JPEG 或 WebP。 */
export type MediaFrameImages = Readonly<Record<string, Readonly<Record<number, string>>>>;
function renderMedia(
  media: FrameMedia,
  box: Box,
  theme: Theme,
  id: string,
  images: MediaFrameImages,
): string {
  const bytes = Object.hasOwn(images, media.assetId)
    ? images[media.assetId]?.[media.sourceFrame]
    : undefined;
  let content: string;
  if (bytes && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(bytes)) {
    const image = (b: Box) => `<image ${attrs(b)} preserveAspectRatio="none" href="${bytes}"/>`;
    const background =
      media.fit === 'blur_background'
        ? clipTo(
            id + 'bg',
            box,
            blur(id + 'blur', clipTo(id + 'crop', box, image(media.backgroundBox)), 12),
          )
        : '';
    content = background + clipTo(id + 'fg', media.visibleBox, image(media.imageBox));
  } else {
    const b = media.visibleBox;
    content =
      rect(b, `fill="${theme.background}"`) +
      `<text x="${b.x + b.width / 2}" y="${b.y + b.height / 2}" text-anchor="middle" fill="${theme.foreground}" font-size="${Math.min(b.width, b.height) * 0.06}">素材帧待解码</text>`;
  }
  return `<g data-element-id="${escape(media.assetId)}" data-asset-id="${escape(media.assetId)}" data-source-frame="${media.sourceFrame}">${content}</g>`;
}
function composite(
  effect: FrameEffect,
  content: string,
  layer: FrameLayer,
  theme: Theme,
  id: string,
): string {
  switch (effect.kind) {
    case 'zoom': {
      const { scale, center: c } = effect;
      return `<g transform="matrix(${scale} 0 0 ${scale} ${c.x * (1 - scale)} ${c.y * (1 - scale)})">${content}</g>`;
    }
    case 'focus': {
      const b = layer.box,
        r = intersection(b, effect.box);
      const path = (a: Box) => `M${a.x} ${a.y}h${a.width}v${a.height}h${-a.width}Z`;
      const outside = path(b) + (r ? ' ' + path(r) : '');
      // 以作品底色降到零亮度做透明遮罩，浅色作品和素材的透明区域同样会被压暗。
      return (
        content +
        `<path d="${outside}" fill-rule="evenodd" fill="${theme.background.slice(0, 7)}" style="filter:brightness(0)" opacity="${effect.dim}" pointer-events="none"/>`
      );
    }
    case 'annotation': {
      const paths = effect.paths
        .map(
          (d) =>
            `<path d="${escape(d)}" fill="none" stroke="${theme.accent}" stroke-width="2" vector-effect="non-scaling-stroke" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${1 - effect.progress}"/>`,
        )
        .join('');
      return (
        content +
        `<svg ${attrs(effect.box)} viewBox="0 0 100 100" preserveAspectRatio="none">${paths}</svg>`
      );
    }
    case 'privacy': {
      if (effect.mode === 'mask')
        return content + rect(effect.box, `fill="${theme.background.slice(0, 7)}"`);
      // 只引用一次此前合成的内容，模糊与锐利区域共享同一张源图。
      const use = `<use href="#${id}src" pointer-events="none"/>`;
      return (
        `<g id="${id}src">${content}</g>` +
        clipTo(id + 'region', effect.box, blur(id + 'blur', use, 12))
      );
    }
    case 'cursor': {
      const size = Math.min(layer.box.width, layer.box.height) * 0.035;
      const rings = effect.ripples
        .map(
          ({ point, progress }) =>
            `<circle cx="${point.x}" cy="${point.y}" r="${size * (0.2 + 1.8 * progress)}" fill="none" stroke="${theme.accent}" stroke-width="${size * 0.09}" opacity="${1 - progress}"/>`,
        )
        .join('');
      return (
        content +
        rings +
        `<path transform="translate(${effect.point.x} ${effect.point.y}) scale(${size})" d="M0 0 L0.19 1 L0.43 0.66 L0.83 0.62 Z" fill="${theme.foreground}" stroke="${theme.background}" stroke-width=".05"/>`
      );
    }
  }
}
function renderLayer(
  layer: FrameLayer,
  frame: EvaluatedFrame,
  id: string,
  images: MediaFrameImages,
): string {
  let content = layer.elements.map((e, i) => renderElement(e, frame.theme, id + 'o' + i)).join('');
  if (layer.media)
    content = renderMedia(layer.media, layer.box, frame.theme, id + 'm', images) + content;
  // 主镜头拥有自己的底色，滑入或擦除时会盖住上一镜；叠加轨保留透明区域。
  if (layer.trackKind === 'main')
    content = rect(layer.box, `fill="${frame.theme.background}"`) + content;
  for (const [index, effect] of layer.effects.entries())
    content = composite(effect, content, layer, frame.theme, id + 'e' + index);
  const c = center(layer.box);
  content = `<g transform="translate(${layer.offsetX} 0) rotate(${layer.rotationDegrees} ${c.x} ${c.y})">${content}</g>`;
  if (layer.wipe < 1)
    content = clipTo(
      id + 'wipe',
      { x: 0, y: 0, width: frame.viewport.widthPx * layer.wipe, height: frame.viewport.heightPx },
      content,
    );
  return `<g data-clip-id="${escape(layer.clipId)}" opacity="${layer.opacity}" style="mix-blend-mode:${layer.blendMode}">${content}</g>`;
}
/** 输出独立 SVG 片段。素材只接受已解码的内嵌帧，缺帧保留可定位的占位；公式与选取属性来自可信求值结果。 */
export function renderFrameToHtml(
  frame: EvaluatedFrame,
  mediaFrames: MediaFrameImages = {},
): string {
  const { widthPx: w, heightPx: h } = frame.viewport,
    theme = frame.theme;
  const hasFormula = frame.layers.some((l) => l.elements.some((e) => e.kind === 'math_formula'));
  const css = hasFormula
    ? `<style>@scope (.linetest-frame) {${FORMULA_STYLE} .katex,.katex *{font-family:inherit!important}}</style>`
    : '';
  // 快照对照可能在同一文档中显示相同帧号的两个不同画面，SVG 引用按求值内容区分。
  const prefix = 'lt' + hashStableSeed(JSON.stringify(frame)).toString(36) + 'l';
  const layers = frame.layers
    .map((l, i) => renderLayer(l, frame, prefix + i, mediaFrames))
    .join('');
  return `<svg class="linetest-frame" xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="all:initial;display:block;isolation:isolate;overflow:hidden;background-color:${theme.background.slice(0, 7)};width:${w}px;height:${h}px;color:${theme.foreground};font-family:${escape(fontName(theme.fontFamily))}">${css}${rect({ x: 0, y: 0, width: w, height: h }, `fill="${theme.background}"`)}${layers}</svg>`;
}
