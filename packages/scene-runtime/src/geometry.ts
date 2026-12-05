import type { Box, FrameViewport, Point } from './frame-types.js';
import { mix } from './math-sampling.js';

/** 与 SVG textLength 使用同一字宽模型，字形可由作品字体替换，换行和对齐不随系统测量漂移。 */
export function textEm(text: string): number {
  let em = 0;
  for (const char of text) {
    if (/\p{Mark}/u.test(char) || char === '\u200d') continue;
    if (char === '\t') em += 2.4;
    else em += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.6;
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
