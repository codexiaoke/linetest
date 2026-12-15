import type { Box, FrameViewport, Point } from './geometry-types.js';
import { mix } from '../motion/math-sampling.js';

// 常见无衬线字体的 ASCII 字宽（千分之一 em），无本机字体度量时也能给比例文字预留自然宽度。
const SANS_ADVANCES = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
/** 返回确定性的排版估宽（em）。绘制时保留作品字体的真实字形，质检使用同一逻辑框。 */
export function textEm(text: string, family: 'sans' | 'mono' = 'sans'): number {
  let em = 0;
  for (const char of text) {
    if (/\p{Mark}/u.test(char) || char === '\u200d') continue;
    const code = char.codePointAt(0) ?? 0;
    if (char === '\t') em += family === 'mono' ? 2.4 : 1.112;
    else if (code >= 0x2e80) em += 1;
    else if (family === 'mono') em += 0.6;
    else em += (SANS_ADVANCES[code - 32] ?? 600) / 1000;
  }
  return em;
}
export function relativeBox(base: Box, rect: Box): Box {
  return {
    x: base.x + base.width * rect.x,
    y: base.y + base.height * rect.y,
    width: base.width * rect.width,
    height: base.height * rect.height,
  };
}
export function mixBox(a: Box, b: Box, p: number): Box {
  return {
    x: mix(a.x, b.x, p),
    y: mix(a.y, b.y, p),
    width: mix(a.width, b.width, p),
    height: mix(a.height, b.height, p),
  };
}
export function intersection(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x,
    height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
export function safeArea(view: FrameViewport): Box {
  const portrait = view.aspectRatio === '9:16';
  return relativeBox(
    { x: 0, y: 0, width: view.widthPx, height: view.heightPx },
    portrait
      ? { x: 0.06, y: 0.06, width: 0.82, height: 0.74 }
      : { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
  );
}
export function center(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
