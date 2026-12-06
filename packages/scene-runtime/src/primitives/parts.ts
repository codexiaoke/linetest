import type { Box, Ink, RectPart, TextPart } from '../frame-types.js';
import { textEm } from '../geometry.js';

type TextStyle = Pick<
  TextPart,
  'fontFamily' | 'fontWeight' | 'textAnchor' | 'colorHex' | 'clipBox' | 'chrome'
>;

/** x 为文字锚点；返回的 box 始终是行框左上角，供渲染和排版检查共用。 */
export function textPart(
  text: string,
  x: number,
  y: number,
  fontPx: number,
  ink: Ink = 'foreground',
  opacity = 1,
  style: TextStyle = {},
): TextPart {
  const width = textEm(text, style.fontFamily) * fontPx;
  let left = x;
  if (style.textAnchor === 'middle') left -= width / 2;
  if (style.textAnchor === 'end') left -= width;
  return {
    kind: 'text',
    text,
    box: { x: left, y, width, height: fontPx * 1.25 },
    fontPx,
    ink,
    opacity,
    ...style,
  };
}

export function panel(
  box: Box,
  ink: Ink,
  opacity: number,
  style: Pick<RectPart, 'rx' | 'fillHex' | 'stroke' | 'strokeOpacity' | 'strokeWidth'> = {},
): RectPart {
  return { kind: 'rect', box, ink, opacity, ...style };
}

/** 单元格与节点标签共用中心锚点，超宽文字保留原始行框供质检。 */
export function centeredLabel(
  text: string,
  box: Box,
  fontPx: number,
  ink: Ink = 'foreground',
  opacity = 1,
): TextPart {
  return textPart(
    text,
    box.x + box.width / 2,
    box.y + (box.height - fontPx * 1.25) / 2,
    fontPx,
    ink,
    opacity,
    { textAnchor: 'middle', clipBox: box },
  );
}
