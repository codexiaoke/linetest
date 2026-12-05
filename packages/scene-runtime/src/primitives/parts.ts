import type { Box, Ink, TextPart, Part } from '../frame-types.js';
import { textEm } from '../geometry.js';
export function textPart(
  text: string,
  x: number,
  y: number,
  fontPx: number,
  ink: Ink = 'foreground',
  opacity = 1,
  clipBox?: Box,
): TextPart {
  return {
    kind: 'text',
    text,
    box: { x, y, width: textEm(text) * fontPx, height: fontPx * 1.25 },
    fontPx,
    ink,
    opacity,
    ...(clipBox ? { clipBox } : {}),
  };
}
export function panel(box: Box, ink: Ink, opacity: number): Part {
  return { kind: 'rect', box, ink, opacity };
}
