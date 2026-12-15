import { IDENTITY_COLOR_MATRIX } from '../core/color-grade.js';
import { escapeMarkup as escape } from '../core/escape-markup.js';
import type { Box, FrameEffect, FrameLayer } from '../core/frame-types.js';
import { intersection, textEm } from '../core/geometry.js';
import { clamp, sampleSpring } from '../motion/math-sampling.js';
import { blur, clipTo, rect, type FrameTheme } from './render-parts.js';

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
function renderAnnotation(effect: Extract<FrameEffect, { kind: 'annotation' }>, theme: FrameTheme) {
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

export interface CompositeEffectInput {
  readonly effect: FrameEffect;
  readonly content: string;
  readonly layer: FrameLayer;
  readonly theme: FrameTheme;
  readonly id: string;
}

export function compositeEffect({
  effect,
  content,
  layer,
  theme,
  id,
}: CompositeEffectInput): string {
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
      const b = layer.box;
      const r = intersection(b, effect.box);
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
      if (effect.mode === 'mask') {
        return content + rect(effect.box, `fill="${theme.background.slice(0, 7)}"`);
      }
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
