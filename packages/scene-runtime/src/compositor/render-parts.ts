import { FILM_FONT_STACKS } from '@linetest/contracts';
import { escapeMarkup as escape } from '../core/escape-markup.js';
import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameMedia,
  FrameSurface,
  Part,
  RectPart,
  TextPart,
} from '../core/frame-types.js';
import { center } from '../core/geometry.js';

export type FrameTheme = EvaluatedFrame['theme'];

/** 宿主可提供已解码的指定源帧，键为素材 ID、源帧号，值为内嵌 PNG、JPEG 或 WebP。 */
export type MediaFrameImages = Readonly<Record<string, Readonly<Record<number, string>>>>;

/** 宿主可提供已光栅化的 Canvas 2D / Three.js 表面帧，键为片段 ID，值为内嵌 PNG、JPEG 或 WebP。 */
export type SurfaceFrameImages = Readonly<Record<string, string>>;

const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const FONT_STACKS = {
  mono: "ui-monospace, 'JetBrains Mono', 'SFMono-Regular', monospace",
  sans: 'system-ui, sans-serif',
};

export const attrs = (b: Box) => `x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}"`;
export const rect = (b: Box, extra: string) => `<rect ${attrs(b)} ${extra}/>`;

export function clipTo(id: string, b: Box, content: string): string {
  return `<defs><clipPath id="${id}">${rect(b, '')}</clipPath></defs><g clip-path="url(#${id})">${content}</g>`;
}

export function blur(id: string, content: string, radius: number | string): string {
  return `<defs><filter id="${id}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${radius}"/></filter></defs><g filter="url(#${id})">${content}</g>`;
}

/** 引号、控制符和 CSS 元字符转义后只作为一个字体家族名使用。 */
export function fontName(value: string): string {
  if (Object.hasOwn(FILM_FONT_STACKS, value)) return FILM_FONT_STACKS[value] ?? value;
  if (
    /^(sans-serif|serif|monospace|system-ui|ui-monospace|ui-serif|ui-sans-serif|cursive|fantasy|math|emoji|fangsong)$/i.test(
      value,
    )
  ) {
    return value;
  }
  return (
    "'" +
    Array.from(value, (ch) =>
      /[\p{L}\p{N} _-]/u.test(ch) ? ch : '\\' + ch.codePointAt(0)?.toString(16) + ' ',
    ).join('') +
    "'"
  );
}

function renderText(
  p: TextPart,
  theme: FrameTheme,
  glyphs: string,
  outline?: FrameElement['subtitleStyle'],
): string {
  const anchor = p.textAnchor ?? 'start';
  let x = p.box.x;
  if (anchor === 'middle') x += p.box.width / 2;
  if (anchor === 'end') x += p.box.width;
  const family =
    p.fontFamily && !Object.hasOwn(FILM_FONT_STACKS, theme.fontFamily)
      ? ` font-family="${FONT_STACKS[p.fontFamily]}"`
      : '';
  const weight = p.fontWeight ? ` font-weight="${p.fontWeight}"` : '';
  const stroke = outline
    ? ` stroke="#080b12" stroke-width="${p.fontPx * (outline === 'kinetic_bold' ? 0.125 : 0.085)}" stroke-linejoin="round" paint-order="stroke fill" style="filter:drop-shadow(0 ${p.fontPx * 0.045}px ${p.fontPx * 0.1}px #080b12)"`
    : '';
  // 中央基线对齐整个行框，为中英文的上伸和下行字形同时预留空间。
  return `<text x="${x}" y="${p.box.y + p.box.height / 2}" dominant-baseline="central" text-anchor="${anchor}" font-size="${p.fontPx}"${family}${weight}${stroke} fill="${escape(p.colorHex ?? theme[p.ink])}" opacity="${p.opacity}" xml:space="preserve">${glyphs}</text>`;
}

function renderRectPart(p: RectPart, theme: FrameTheme, id: string): string {
  const radius = p.rx === undefined ? '' : ` rx="${p.rx}"`;
  const stroke = p.stroke
    ? ` stroke="${theme[p.stroke]}" stroke-opacity="${p.strokeOpacity ?? p.opacity}" stroke-width="${p.strokeWidth ?? 1}"`
    : '';
  const base = escape(p.fillHex ?? theme[p.ink]);
  const gradient = p.gradientTo
    ? `<defs><linearGradient id="${id}" x2="1" y2="1"><stop stop-color="${base}"/><stop offset="1" stop-color="${theme[p.gradientTo]}" stop-opacity=".22"/></linearGradient></defs>`
    : '';
  return (
    gradient +
    rect(
      p.box,
      `fill="${p.gradientTo ? 'url(#' + id + ')' : base}" fill-opacity="${p.opacity}"${radius}${stroke}`,
    )
  );
}

function renderPathPart(
  p: Extract<Part, { kind: 'path' }>,
  theme: FrameTheme,
  id: string,
  arrowId: string,
): string {
  const cap = p.strokeLinecap ? ' stroke-linecap="round"' : '';
  const marker = p.arrowEnd && p.progress >= 1 ? ` marker-end="url(#${arrowId})"` : '';
  const path = `<path d="${escape(p.d)}" fill="none" stroke="${theme[p.ink]}" stroke-width="${p.strokePx}"${cap}${marker} opacity="${p.opacity}"`;
  const reveal = `pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${1 - p.progress}"`;
  if (!p.dashed) return `${path} ${reveal}/>`;
  const dashed = `${path} stroke-dasharray="${3 * p.strokePx} ${2 * p.strokePx}"/>`;
  if (p.progress >= 1) return dashed;
  return `<defs><mask id="${id}" maskUnits="userSpaceOnUse"><path d="${escape(p.d)}" fill="none" stroke="white" stroke-width="${p.strokePx * 2}" ${reveal}/></mask></defs><g mask="url(#${id})">${dashed}</g>`;
}

function renderPart(p: Part, theme: FrameTheme, id: string, arrowId: string): string {
  if (p.opacity <= 0) return '';
  switch (p.kind) {
    case 'rect':
      return renderRectPart(p, theme, id);
    case 'text': {
      if (!p.text) return '';
      const text = renderText(p, theme, escape(p.text.replaceAll('\t', '    ')));
      return p.clipBox ? clipTo(id, p.clipBox, text) : text;
    }
    case 'path':
      return renderPathPart(p, theme, id, arrowId);
    case 'formula':
      return `<foreignObject ${attrs(p.box)} overflow="visible" opacity="${p.opacity}"><div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;white-space:nowrap;font-size:${p.fontPx}px;font-weight:600;color:${theme.foreground}">${p.html}</div></foreignObject>`;
    case 'svg':
      return p.opacity < 1 ? `<g opacity="${p.opacity}">${p.markup}</g>` : p.markup;
  }
}

function renderSubtitleGroup(
  group: readonly TextPart[],
  width: number,
  theme: FrameTheme,
  opts: { readonly outline: FrameElement['subtitleStyle']; readonly secondary: boolean },
): string {
  const rows = new Map<number, TextPart[]>();
  for (const part of group) {
    const row = part.subtitleRow ?? 0;
    const list = rows.get(row);
    if (list) list.push(part);
    else rows.set(row, [part]);
  }
  let content = '';
  for (const [, line] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    const first = line[0];
    if (!first) continue;
    const spans = line
      .map((p) => {
        const glow =
          opts.outline === 'cinema' && p.subtitleHighlight
            ? ` color="${escape(p.colorHex ?? theme.accent)}" style="filter:drop-shadow(0 0 ${p.fontPx * 0.12}px currentColor)"`
            : '';
        const soft = opts.secondary && !p.subtitleHighlight ? ' fill-opacity=".86"' : '';
        return `<tspan fill="${escape(p.colorHex ?? theme[p.ink])}"${glow}${soft}>${escape(p.text.replaceAll('\t', '    '))}</tspan>`;
      })
      .join('');
    content += renderText(
      { ...first, textAnchor: 'middle', box: { ...first.box, x: 0, width } },
      theme,
      spans,
      opts.outline,
    );
  }
  return content;
}

function renderSubtitleContent(
  e: FrameElement,
  theme: FrameTheme,
  id: string,
  arrowId: string,
): string {
  // 每行通过 SVG 连续排字并独立居中，保留字体自身的连字与字距。
  const cinema = e.subtitleStyle === 'cinema';
  const runs = e.parts.filter((p) => p.kind === 'text');
  const band = e.parts.filter((p) => p.kind !== 'text');
  let content = cinema
    ? `<defs><radialGradient id="${id}shade" cy=".52" r=".48"><stop stop-color="#060910" stop-opacity=".52"/><stop offset="1" stop-color="#060910" stop-opacity="0"/></radialGradient></defs>` +
      rect({ x: 0, y: 0, width: e.width, height: e.height }, `fill="url(#${id}shade)"`)
    : band.map((p, i) => renderPart(p, theme, id + 'p' + i, arrowId)).join('');
  for (const secondary of [false, true]) {
    const group = runs.filter((p) => (p.subtitleLine === 'secondary') === secondary);
    if (group.length)
      content += renderSubtitleGroup(group, e.width, theme, {
        outline: e.subtitleStyle,
        secondary,
      });
  }
  return content;
}

export function renderElement(
  e: FrameElement,
  theme: FrameTheme,
  id: string,
  arrowId: string,
): string {
  const c = center(e.box);
  const rotation = e.morph?.rotationDegrees ?? 0;
  const rotate = rotation ? ` transform="rotate(${rotation} ${c.x} ${c.y})"` : '';
  const content =
    e.kind === 'subtitle'
      ? renderSubtitleContent(e, theme, id, arrowId)
      : e.parts.map((p, i) => renderPart(p, theme, id + 'p' + i, arrowId)).join('');
  return `<svg${rotate} data-element-id="${escape(e.id)}" ${attrs(e.box)} viewBox="0 0 ${e.width} ${e.height}" preserveAspectRatio="none" opacity="${e.opacity}" overflow="hidden">${content}</svg>`;
}

export function renderSurface(
  surface: FrameSurface,
  box: Box,
  theme: FrameTheme,
  surfaceImages: SurfaceFrameImages,
): string {
  const bytes = Object.hasOwn(surfaceImages, surface.clipId)
    ? surfaceImages[surface.clipId]
    : undefined;
  let content: string;
  if (bytes && DATA_IMAGE_RE.test(bytes)) {
    content = `<image ${attrs(box)} preserveAspectRatio="none" href="${bytes}"/>`;
  } else {
    const label = surface.runtime === 'three' ? '3D 画面待渲染' : 'Canvas 画面待渲染';
    content =
      rect(box, `fill="${theme.background}"`) +
      `<text x="${box.x + box.width / 2}" y="${box.y + box.height / 2}" text-anchor="middle" fill="${theme.foreground}" font-size="${Math.min(box.width, box.height) * 0.05}">${label}</text>`;
  }
  return `<g data-element-id="${escape(surface.clipId)}" data-surface-runtime="${surface.runtime}">${content}</g>`;
}

export interface RenderMediaInput {
  readonly media: FrameMedia;
  readonly box: Box;
  readonly theme: FrameTheme;
  readonly id: string;
  readonly images: MediaFrameImages;
}

export function renderMedia({ media, box, theme, id, images }: RenderMediaInput): string {
  const bytes = Object.hasOwn(images, media.assetId)
    ? images[media.assetId]?.[media.sourceFrame]
    : undefined;
  let content: string;
  if (bytes && DATA_IMAGE_RE.test(bytes)) {
    const image = (b: Box) => `<image ${attrs(b)} preserveAspectRatio="none" href="${bytes}"/>`;
    let background = '';
    if (media.fit === 'blur_background') {
      const radius = Math.min(box.width, box.height) * (24 / 1080);
      const c = center(box);
      const scale = 1 + (radius * 6) / Math.min(box.width, box.height);
      const expand = (b: Box): Box => ({
        x: c.x + (b.x - c.x) * scale,
        y: c.y + (b.y - c.y) * scale,
        width: b.width * scale,
        height: b.height * scale,
      });
      const covered = clipTo(id + 'crop', expand(box), image(expand(media.backgroundBox)));
      background = clipTo(
        id + 'bg',
        box,
        `<g style="filter:brightness(.62)">${blur(id + 'blur', covered, radius)}</g>`,
      );
    }
    content = background + clipTo(id + 'fg', media.visibleBox, image(media.imageBox));
  } else {
    const b = media.visibleBox;
    content =
      rect(b, `fill="${theme.background}"`) +
      `<text x="${b.x + b.width / 2}" y="${b.y + b.height / 2}" text-anchor="middle" fill="${theme.foreground}" font-size="${Math.min(b.width, b.height) * 0.06}">素材帧待解码</text>`;
  }
  return `<g data-element-id="${escape(media.assetId)}" data-asset-id="${escape(media.assetId)}" data-source-frame="${media.sourceFrame}">${content}</g>`;
}
