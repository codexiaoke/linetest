import type { Box, Ink, Point, RectPart, TextPart } from '../core/frame-types.js';
import { relativeBox, textEm } from '../core/geometry.js';

type TextStyle = Pick<
  TextPart,
  'fontFamily' | 'fontWeight' | 'textAnchor' | 'colorHex' | 'clipBox' | 'chrome'
>;

/** `textPart` 的颜色、透明度与排版样式选项。 */
export interface TextPartOptions extends TextStyle {
  readonly ink?: Ink;
  readonly opacity?: number;
}

/** `fittedLabel` 的着色与对齐选项。 */
export interface FittedLabelOptions {
  readonly ink?: Ink;
  readonly align?: 'start' | 'middle' | 'end';
  readonly weight?: number;
  readonly chrome?: boolean;
}

/** `pos.x` 为文字锚点；返回的 box 始终是行框左上角，供渲染和排版检查共用。 */
export function textPart(
  text: string,
  pos: Point,
  fontPx: number,
  options: TextPartOptions = {},
): TextPart {
  const { ink = 'foreground', opacity = 1, ...style } = options;
  const width = textEm(text, style.fontFamily) * fontPx;
  let left = pos.x;
  if (style.textAnchor === 'middle') left -= width / 2;
  if (style.textAnchor === 'end') left -= width;
  return {
    kind: 'text',
    text,
    box: { x: left, y: pos.y, width, height: fontPx * 1.25 },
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
  style: Pick<
    RectPart,
    'rx' | 'gradientTo' | 'fillHex' | 'stroke' | 'strokeOpacity' | 'strokeWidth'
  > = {},
): RectPart {
  return { kind: 'rect', box, ink, opacity, ...style };
}

/** 单元格与节点标签共用中心锚点，超宽文字保留原始行框供质检。 */
export function centeredLabel(
  text: string,
  box: Box,
  fontPx: number,
  options: { readonly ink?: Ink; readonly opacity?: number } = {},
): TextPart {
  return textPart(
    text,
    { x: box.x + box.width / 2, y: box.y + (box.height - fontPx * 1.25) / 2 },
    fontPx,
    {
      ink: options.ink ?? 'foreground',
      opacity: options.opacity ?? 1,
      textAnchor: 'middle',
      clipBox: box,
    },
  );
}

/** 在局部布局槽内排一行字，保留完整内容；粗体预留字宽余量防止裁剪，过密数据仍由质检报告有效字号。 */
export function fittedLabel(
  value: string,
  slotBox: Box,
  size: number,
  options: FittedLabelOptions = {},
): TextPart {
  const weight = options.weight ?? 500;
  const weightExpand = weight >= 600 ? 1.09 : 1.03;
  const font = Math.min(
    size,
    (slotBox.width * 0.9) / Math.max(0.01, textEm(value) * weightExpand),
    slotBox.height / 1.35,
  );
  const align = options.align ?? 'middle';
  const x = slotBox.x + slotBox.width * { start: 0.04, middle: 0.5, end: 0.96 }[align];
  return textPart(value, { x, y: slotBox.y + (slotBox.height - font * 1.25) / 2 }, font, {
    ink: options.ink ?? 'foreground',
    opacity: 1,
    textAnchor: align,
    fontWeight: weight,
    clipBox: slotBox,
    chrome: options.chrome ?? false,
  });
}

/** 以父框比例划出局部区域，嵌套子框仍使用同一元素坐标。 */
export function slot(
  box: Box,
  rect: readonly [x: number, y: number, width: number, height: number],
): Box {
  return relativeBox(box, { x: rect[0], y: rect[1], width: rect[2], height: rect[3] });
}

export function pill(value: string, box: Box, font: number): [RectPart, TextPart] {
  const width = Math.min(box.width, (textEm(value) + 1.35) * font);
  const height = Math.min(box.height, font * 1.75);
  const bounds = {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
  return [
    panel(bounds, 'accent', 0.14, { rx: height / 2, stroke: 'accent', strokeOpacity: 0.44 }),
    fittedLabel(value, bounds, font, { ink: 'accent', weight: 700, chrome: true }),
  ];
}

export function dot(center: Point, r: number, ink: Ink, opacity: number): RectPart {
  return panel({ x: center.x - r, y: center.y - r, width: 2 * r, height: 2 * r }, ink, opacity, {
    rx: r,
  });
}
