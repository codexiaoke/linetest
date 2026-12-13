import type {
  Box,
  EvaluatedFrame,
  FrameEffect,
  FrameElement,
  FrameLayer,
  FrameMedia,
  FrameSurface,
  Part,
  TextPart,
  TransitionOverlay,
} from './frame-types.js';
import { center, intersection, textEm } from './geometry.js';
import { isDarkBackground } from './theme.js';
import { clamp, hashStableSeed, sampleSpring } from './math-sampling.js';
import { FORMULA_STYLE } from './formula-style.js';
import { escapeMarkup as escape } from './escape-markup.js';
import { IDENTITY_COLOR_MATRIX } from './color-grade.js';

type Theme = EvaluatedFrame['theme'];
const attrs = (b: Box) => `x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}"`;
const rect = (b: Box, extra: string) => `<rect ${attrs(b)} ${extra}/>`;
// 引号、控制符和 CSS 元字符转义后只作为一个字体家族名使用。
export function fontName(value: string): string {
  if (
    /^(sans-serif|serif|monospace|system-ui|ui-monospace|ui-serif|ui-sans-serif|cursive|fantasy|math|emoji|fangsong)$/i.test(
      value,
    )
  )
    return value;
  return (
    "'" +
    Array.from(value, (ch) =>
      /[\p{L}\p{N} _-]/u.test(ch) ? ch : '\\' + ch.codePointAt(0)?.toString(16) + ' ',
    ).join('') +
    "'"
  );
}

const FONT_STACKS = {
  mono: "ui-monospace, 'JetBrains Mono', 'SFMono-Regular', monospace",
  sans: 'system-ui, sans-serif',
};
function renderText(p: TextPart, theme: Theme, glyphs: string, outline = false): string {
  const anchor = p.textAnchor ?? 'start';
  let x = p.box.x;
  if (anchor === 'middle') x += p.box.width / 2;
  if (anchor === 'end') x += p.box.width;
  const family = p.fontFamily ? ` font-family="${FONT_STACKS[p.fontFamily]}"` : '';
  const weight = p.fontWeight ? ` font-weight="${p.fontWeight}"` : '';
  const stroke = outline
    ? ` stroke="#080b12" stroke-width="${p.fontPx * 0.085}" stroke-linejoin="round" paint-order="stroke fill" style="filter:drop-shadow(0 ${p.fontPx * 0.045}px ${p.fontPx * 0.1}px #080b12)"`
    : '';
  // 中央基线对齐整个行框，为中英文的上伸和下行字形同时预留空间。
  return `<text x="${x}" y="${p.box.y + p.box.height / 2}" dominant-baseline="central" text-anchor="${anchor}" font-size="${p.fontPx}"${family}${weight}${stroke} fill="${escape(p.colorHex ?? theme[p.ink])}" opacity="${p.opacity}" xml:space="preserve">${glyphs}</text>`;
}
function renderPart(p: Part, theme: Theme, id: string, arrowId: string): string {
  if (p.opacity <= 0) return '';
  switch (p.kind) {
    case 'rect': {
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
    case 'text': {
      if (!p.text) return '';
      const text = renderText(p, theme, escape(p.text.replaceAll('\t', '    ')));
      return p.clipBox ? clipTo(id, p.clipBox, text) : text;
    }
    case 'path': {
      const cap = p.strokeLinecap ? ' stroke-linecap="round"' : '';
      const marker = p.arrowEnd && p.progress >= 1 ? ` marker-end="url(#${arrowId})"` : '';
      const path = `<path d="${escape(p.d)}" fill="none" stroke="${theme[p.ink]}" stroke-width="${p.strokePx}"${cap}${marker} opacity="${p.opacity}"`;
      const reveal = `pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${1 - p.progress}"`;
      if (!p.dashed) return `${path} ${reveal}/>`;
      const dashed = `${path} stroke-dasharray="${3 * p.strokePx} ${2 * p.strokePx}"/>`;
      if (p.progress >= 1) return dashed;
      return `<defs><mask id="${id}" maskUnits="userSpaceOnUse"><path d="${escape(p.d)}" fill="none" stroke="white" stroke-width="${p.strokePx * 2}" ${reveal}/></mask></defs><g mask="url(#${id})">${dashed}</g>`;
    }
    case 'formula':
      return `<foreignObject ${attrs(p.box)} overflow="visible" opacity="${p.opacity}"><div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;white-space:nowrap;font-size:${p.fontPx}px;font-weight:600;color:${theme.foreground}">${p.html}</div></foreignObject>`;
    case 'svg':
      return p.opacity < 1 ? `<g opacity="${p.opacity}">${p.markup}</g>` : p.markup;
  }
}
function renderElement(e: FrameElement, theme: Theme, id: string, arrowId: string): string {
  const c = center(e.box);
  const rotation = e.morph?.rotationDegrees ?? 0;
  const rotate = rotation ? ` transform="rotate(${rotation} ${c.x} ${c.y})"` : '';
  let content: string;
  if (e.kind === 'subtitle') {
    // 每行通过 SVG 连续排字并独立居中，保留字体自身的连字与字距。
    const cinema = e.subtitleStyle === 'cinema';
    const runs = e.parts.filter((p) => p.kind === 'text');
    const band = e.parts.filter((p) => p.kind !== 'text');
    content = cinema
      ? `<defs><radialGradient id="${id}shade" cy=".52" r=".48"><stop stop-color="#060910" stop-opacity=".52"/><stop offset="1" stop-color="#060910" stop-opacity="0"/></radialGradient></defs>` +
        rect({ x: 0, y: 0, width: e.width, height: e.height }, `fill="url(#${id}shade)"`)
      : band.map((p, i) => renderPart(p, theme, id + 'p' + i, arrowId)).join('');
    for (const secondary of [false, true]) {
      const group = runs.filter((p) => (p.subtitleLine === 'secondary') === secondary);
      if (!group.length) continue;
      const rows = new Map<number, TextPart[]>();
      for (const part of group) {
        const row = part.subtitleRow ?? 0;
        const list = rows.get(row);
        if (list) list.push(part);
        else rows.set(row, [part]);
      }
      for (const [, line] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
        const first = line[0];
        if (!first) continue;
        const spans = line
          .map((p) => {
            const glow =
              cinema && p.subtitleHighlight
                ? ` color="${escape(p.colorHex ?? theme.accent)}" style="filter:drop-shadow(0 0 ${p.fontPx * 0.12}px currentColor)"`
                : '';
            const soft = secondary && !p.subtitleHighlight ? ' fill-opacity=".86"' : '';
            return `<tspan fill="${escape(p.colorHex ?? theme[p.ink])}"${glow}${soft}>${escape(p.text.replaceAll('\t', '    '))}</tspan>`;
          })
          .join('');
        content += renderText(
          { ...first, textAnchor: 'middle', box: { ...first.box, x: 0, width: e.width } },
          theme,
          spans,
          cinema,
        );
      }
    }
  } else {
    content = e.parts.map((p, i) => renderPart(p, theme, id + 'p' + i, arrowId)).join('');
  }
  return `<svg${rotate} data-element-id="${escape(e.id)}" ${attrs(e.box)} viewBox="0 0 ${e.width} ${e.height}" preserveAspectRatio="none" opacity="${e.opacity}" overflow="hidden">${content}</svg>`;
}

function clipTo(id: string, b: Box, content: string) {
  return `<defs><clipPath id="${id}">${rect(b, '')}</clipPath></defs><g clip-path="url(#${id})">${content}</g>`;
}
function blur(id: string, content: string, radius: number | string) {
  return `<defs><filter id="${id}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${radius}"/></filter></defs><g filter="url(#${id})">${content}</g>`;
}
/** 宿主可提供已解码的指定源帧，键为素材 ID、源帧号，值为内嵌 PNG、JPEG 或 WebP。 */
export type MediaFrameImages = Readonly<Record<string, Readonly<Record<number, string>>>>;
/** 宿主可提供已光栅化的 Canvas 2D / Three.js 表面帧，键为片段 ID，值为内嵌 PNG、JPEG 或 WebP。 */
export type SurfaceFrameImages = Readonly<Record<string, string>>;
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
function renderSurface(
  surface: FrameSurface,
  box: Box,
  theme: Theme,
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
/** 将 100×100 归一化手绘路径按实际像素缩放并拆分为独立连续子路径，规避 Chromium 下 non-scaling-stroke + pathLength 断裂。 */
function scaleNormalizedSubpaths(d: string, w: number, h: number): string[] {
  const sx = w / 100;
  const sy = h / 100;
  return d
    .trim()
    .split(/(?=M)/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) =>
      segment.replace(
        /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g,
        (_match, x: string, y: string) => `${Number(x) * sx} ${Number(y) * sy}`,
      ),
    );
}
/** 手绘标注复用准备期笔迹；所有标注均在像素坐标系绘制，避免宽选区拉伸或虚线断裂。 */
function renderAnnotation(effect: Extract<FrameEffect, { kind: 'annotation' }>, theme: Theme) {
  const { box, shape, progress, label } = effect;
  const { width: w, height: h } = box;
  const ink = escape(effect.color ?? (shape === 'stamp' ? '#dc2626' : theme.accent));
  const strokeReveal = (p: number) =>
    `pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${1 - clamp(p)}"`;
  const reveal = strokeReveal(progress);
  let mark: string;
  switch (shape) {
    case 'highlighter':
      mark = `<rect x="0" y="${0.18 * h}" width="${w * progress}" height="${0.64 * h}" rx="${Math.min(w, h) * 0.06}" fill="${ink}" opacity="0.36"/>`;
      break;
    case 'stamp': {
      const text = (label ?? '重点').toUpperCase();
      const font = Math.min(h * 0.46, (w * 0.72) / Math.max(1, textEm(text)));
      const width = Math.min(w * 0.9, font * (textEm(text) + 0.8));
      const height = font * 1.55;
      const border = font * 0.07;
      const scale = 0.64 + 0.36 * sampleSpring(progress * 720, { stiffness: 240, damping: 15 });
      const rim = (inset: number, stroke: number) =>
        rect(
          {
            x: -width / 2 + inset,
            y: -height / 2 + inset,
            width: width - 2 * inset,
            height: height - 2 * inset,
          },
          `rx="${border}" fill="none" stroke="${ink}" stroke-width="${stroke}"`,
        );
      mark = `<g transform="translate(${w / 2} ${h / 2}) rotate(-8) scale(${scale})" opacity="${clamp(progress * 5)}">${rim(0, border)}${rim(border * 1.8, border * 0.45)}<text text-anchor="middle" y="${font * 0.34}" font-weight="900" font-size="${font}" fill="${ink}">${escape(text)}</text></g>`;
      break;
    }
    case 'brace': {
      // 直接在像素坐标系内绘制花括号，避免 preserveAspectRatio="none" 与 non-scaling-stroke 叠加导致 Chromium pathLength 虚线断裂。
      const x0 = w * 0.02;
      const x1 = w * 0.98;
      const cx = w * 0.5;
      const r = Math.min(w * 0.06, h * 0.16, 18);
      const yTop = h * 0.14;
      const yMid = h * 0.32;
      const yTip = h * 0.5;
      const strokePx = Math.max(2.2, Math.min(w, h) * 0.028);
      const d = `M${x0} ${yTop} Q${x0} ${yMid} ${x0 + r} ${yMid} H${cx - r} Q${cx} ${yMid} ${cx} ${yTip} Q${cx} ${yMid} ${cx + r} ${yMid} H${x1 - r} Q${x1} ${yMid} ${x1} ${yTop}`;
      mark = `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${strokePx}" stroke-linecap="round" stroke-linejoin="round" ${reveal}/>`;
      if (label) {
        const font = Math.max(16, Math.min(h * 0.28, (w * 0.88) / Math.max(1, textEm(label)), 32));
        mark += `<text x="${cx}" y="${yTip + font * 1.1}" text-anchor="middle" font-size="${font}" font-weight="700" fill="${ink}" opacity="${clamp((progress - 0.15) / 0.35)}">${escape(label)}</text>`;
      }
      break;
    }
    default: {
      const strokePx = Math.max(2.2, Math.min(w, h) * 0.022);
      const subpaths = effect.paths.flatMap((d) => scaleNormalizedSubpaths(d, w, h));
      // 引出线含斜段与横段两组双笔迹：前半程先绘斜线，后半程接续横线，避免横线悬空。
      const segProgress = (index: number) => {
        if (shape === 'leader' && subpaths.length >= 4) {
          const split = Math.floor(subpaths.length / 2);
          return index < split ? clamp(progress / 0.58) : clamp((progress - 0.58) / 0.42);
        }
        return progress;
      };
      mark = subpaths
        .map((d, index) => {
          const p = segProgress(index);
          const vis = p > 0 ? '' : ' opacity="0"';
          return `<path d="${escape(d)}" fill="none" stroke="${ink}" stroke-width="${strokePx}" stroke-linecap="round" stroke-linejoin="round"${vis} ${strokeReveal(p)}/>`;
        })
        .join('');
      if (label && shape === 'leader') {
        // 引出线水平横臂从 55% 延伸到 98%，文字宽度约束在横臂下方 42% 宽内，避免向左穿过斜线。
        const font = Math.max(14, Math.min(h * 0.22, (w * 0.42) / Math.max(1, textEm(label)), 32));
        mark += `<text x="${w * 0.98}" y="${h * 0.14 + font * 1.18}" text-anchor="end" font-size="${font}" font-weight="700" fill="${ink}" opacity="${clamp((progress - 0.45) / 0.35)}">${escape(label)}</text>`;
      }
    }
  }
  return `<g transform="translate(${box.x} ${box.y})">${mark}</g>`;
}
function composite(
  effect: FrameEffect,
  content: string,
  layer: FrameLayer,
  theme: Theme,
  id: string,
): string {
  switch (effect.kind) {
    case 'color_grade': {
      const identity = effect.matrix.every((value, i) => value === IDENTITY_COLOR_MATRIX[i]);
      const graded = identity
        ? content
        : `<defs><filter id="${id}cg" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${effect.matrix.join(' ')}"/></filter></defs><g filter="url(#${id}cg)">${content}</g>`;
      if (effect.vignette === 0) return graded;
      const gradient = `<radialGradient id="${id}vg" r="70%"><stop offset="36%" stop-color="black" stop-opacity="0"/><stop offset="100%" stop-color="black" stop-opacity="${effect.vignette}"/></radialGradient>`;
      return (
        graded +
        `<defs>${gradient}</defs>` +
        clipTo(
          id + 'vbox',
          layer.box,
          rect(layer.box, `fill="url(#${id}vg)" pointer-events="none"`),
        )
      );
    }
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
    case 'annotation':
      return content + renderAnnotation(effect, theme);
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
  surfaceImages: SurfaceFrameImages,
  prefix: string,
): string {
  let content = layer.elements
    .filter((e) => !(e.opaqueBackdrop && e.parts.length === 0))
    .map((e, i) => renderElement(e, frame.theme, id + 'o' + i, prefix + 'arrow'))
    .join('');
  if (layer.surface)
    content = renderSurface(layer.surface, layer.box, frame.theme, surfaceImages) + content;
  if (layer.media)
    content = renderMedia(layer.media, layer.box, frame.theme, id + 'm', images) + content;
  // 主镜头拥有自己的底色，滑入或擦除时会盖住上一镜；叠加轨保留透明区域。
  if (layer.trackKind === 'main') content = backdrop(layer.box, frame.theme, prefix) + content;
  for (const [index, effect] of layer.effects.entries())
    content = composite(effect, content, layer, frame.theme, id + 'e' + index);
  const c = center(layer.box);
  const scale = layer.transitionScale;
  content = `<g transform="translate(${layer.offsetX} ${layer.offsetY}) matrix(${scale} 0 0 ${scale} ${c.x * (1 - scale)} ${c.y * (1 - scale)}) rotate(${layer.rotationDegrees} ${c.x} ${c.y})">${content}</g>`;
  const motion = layer.transitionBlur;
  if (motion && (motion.x > 0.05 || motion.y > 0.05))
    content = blur(id + 'tb', content, `${motion.x} ${motion.y}`);
  if (layer.wipeRect) content = clipTo(id + 'wipe', layer.wipeRect, content);
  return `<g data-clip-id="${escape(layer.clipId)}" opacity="${layer.opacity}" style="mix-blend-mode:${layer.blendMode}">${content}</g>`;
}
/** 主轨与根画布共用作品底板；标记和纹理均在当前独立 SVG 内解析。 */
function backdrop(box: Box, theme: Theme, prefix: string) {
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
function frameDefs(theme: Theme, prefix: string, unit: number) {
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
function renderTransitionOverlay(overlay: TransitionOverlay, canvas: Box, id: string) {
  const { color, opacity } = overlay;
  if (!overlay.kind || overlay.kind === 'solid')
    return rect(canvas, `fill="${color}" opacity="${opacity}"`);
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
  const { widthPx: w, heightPx: h } = frame.viewport,
    theme = frame.theme;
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
    .map((l, i) => renderLayer(l, frame, prefix + i, mediaFrames, surfaceFrames, prefix))
    .join('');
  const canvas = { x: 0, y: 0, width: w, height: h };
  const dip = (frame.dipOverlays ?? [])
    .map((overlay, i) => renderTransitionOverlay(overlay, canvas, prefix + 'overlay' + i))
    .join('');
  const transparent = frame.viewport.overlayClipIds !== undefined;
  return `<svg class="linetest-frame" xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="all:initial;display:block;isolation:isolate;overflow:hidden;background-color:${transparent ? 'transparent' : theme.background.slice(0, 7)};width:${w}px;height:${h}px;color:${theme.foreground};font-family:${escape(fontName(theme.fontFamily))},sans-serif">${css}${frameDefs(theme, prefix, Math.min(w, h) / 1080)}${transparent ? '' : backdrop(canvas, theme, prefix)}${layers}${dip}</svg>`;
}
