import { intersection } from '../core/geometry.js';
import type { Box } from '../core/frame-types.js';

const MIN_OCCLUDER_WIDTH_PX = 16;
const MIN_OCCLUDER_HEIGHT_PX = 10;
const MIN_TEXT_OVERLAP_WIDTH_PX = 12;
const MIN_TEXT_OVERLAP_HEIGHT_PX = 6;
const MIN_OCCLUDING_OPACITY = 0.45;
const MIN_OCCLUDING_BG_ALPHA = 0.5;

function elementBox(element: Element): Box {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

/** 解析计算样式颜色的透明度，兼容 rgb/rgba 与现代斜杠色域语法。 */
export function colorAlpha(color: string): number {
  if (!color || color === 'transparent' || color === 'none') return 0;
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/.exec(color);
  if (rgba) return Number(rgba[1]);
  return 1;
}

/** 逐级相乘，避免多层半透明叠加后仍把近乎不可见的字计为叠字。 */
export function effectiveOpacity(element: Element, root: Element): number {
  let opacity = 1;
  for (let cur: Element | null = element; cur && cur !== root; cur = cur.parentElement) {
    const style = getComputedStyle(cur);
    if (style.visibility !== 'visible' || style.contentVisibility === 'hidden') return 0;
    const value = Number(style.opacity);
    if (Number.isFinite(value)) opacity *= value;
    if (!opacity) return 0;
  }
  return opacity;
}

function directTextRects(element: Element, color: string): Box[] {
  if (colorAlpha(color) < MIN_OCCLUDING_OPACITY) return [];
  const rects: Box[] = [];
  const range = document.createRange();
  for (const child of element.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()) continue;
    range.selectNodeContents(child);
    for (const { x, y, width, height } of range.getClientRects()) {
      rects.push({ x, y, width, height });
    }
  }
  return rects;
}

function overlapsEnough(a: Box, b: Box): boolean {
  if (b.width <= MIN_OCCLUDER_WIDTH_PX || b.height <= MIN_OCCLUDER_HEIGHT_PX) return false;
  const hit = intersection(a, b);
  return Boolean(
    hit && hit.width > MIN_TEXT_OVERLAP_WIDTH_PX && hit.height > MIN_TEXT_OVERLAP_HEIGHT_PX,
  );
}

/**
 * 实底卡片与位图按元素边界遮挡；透明容器只按其自身直接文字字形矩形参与遮挡判定，
 * 避免全宽透明定位层（如左对齐单字行）的空白区产生误报。
 */
function itemOccludesRect(element: Element, root: Element, visibleRect: Box): boolean {
  const opacity = effectiveOpacity(element, root);
  const style = getComputedStyle(element);
  // 命中栈已按 SVG 实际填充和描边判断，不能拿路径或整个 SVG 的外接框当遮罩。
  if (element instanceof SVGGeometryElement) {
    const fill = style.fill.startsWith('url(')
      ? 0
      : colorAlpha(style.fill) * Number(style.fillOpacity);
    const stroke =
      style.strokeWidth === '0px' ? 0 : colorAlpha(style.stroke) * Number(style.strokeOpacity);
    // 细描边穿过字形时即使只有部分不透明也明显，排除低透明度的柔光和装饰粒子。
    const bounds = elementBox(element);
    return Math.max(bounds.width, bounds.height) > 5 && Math.max(fill, stroke) * opacity > 0.15;
  }
  if (opacity < MIN_OCCLUDING_OPACITY) return false;
  if (
    colorAlpha(style.backgroundColor) >= MIN_OCCLUDING_BG_ALPHA ||
    element.matches('img,canvas,video')
  ) {
    return overlapsEnough(visibleRect, elementBox(element));
  }
  return directTextRects(element, style.color).some((rect) => overlapsEnough(visibleRect, rect));
}

function occluderLabel(element: Element): string {
  const id = element.closest('[data-lt-id]')?.getAttribute('data-lt-id')?.trim();
  if (id) return id;
  const classes = [...element.classList].join('.');
  const suffix = element.id ? '#' + element.id : classes ? '.' + classes : '';
  return element.localName + suffix.slice(0, 64);
}

/** 将文字行框裁切到祖先 overflow 边界和舞台边界内，已被裁掉的文字不报遮挡。 */
export function clipVisibleRect(rect: Box, clips: readonly Box[], stage: Box): Box | undefined {
  let visible: Box | null = intersection(rect, stage);
  for (const clip of clips) {
    if (!visible) return undefined;
    visible = intersection(visible, clip);
  }
  if (
    !visible ||
    visible.width <= MIN_TEXT_OVERLAP_WIDTH_PX ||
    visible.height <= MIN_TEXT_OVERLAP_HEIGHT_PX
  ) {
    return undefined;
  }
  return visible;
}

function samplePoints(rect: Box, dense: boolean): Array<[number, number]> {
  const y = rect.y + rect.height / 2;
  const inset = Math.min(4, rect.width / 4);
  const left = rect.x + inset;
  const right = rect.x + rect.width - inset;
  if (right <= left) return [[rect.x + rect.width / 2, y]];
  return (dense ? [0, -0.25, 0.25] : [0]).flatMap((dy) =>
    [0, 0.25, 0.5, 0.75, 1].map((t): [number, number] => [
      left + (right - left) * t,
      y + dy * rect.height,
    ]),
  );
}

function hitAtPoint(
  point: [number, number],
  input: {
    readonly parent: Element;
    readonly root: Element;
    readonly shadow: ShadowRoot;
    readonly visibleRect: Box;
  },
): string | undefined {
  const { parent, root, shadow, visibleRect } = input;
  const stack = shadow.elementsFromPoint(point[0], point[1]);
  // clip-path 外的行不会出现在绘制栈中，底层背景不算遮挡。
  if (!stack.includes(parent)) return;
  for (const item of stack) {
    if (!root.contains(item)) continue;
    if (parent.contains(item) || item.contains(parent)) return undefined;
    if (itemOccludesRect(item, root, visibleRect)) return occluderLabel(item);
  }
  return undefined;
}

/**
 * 沿文字行框采样绘制栈，遇到 SVG 时加密到三排各五点，识别覆盖在文字上方的非祖先卡片或文字块。
 * 命中后只返回节点选择器或 data-lt-id，绝不向跨进程载荷写入任何 DOM 正文。
 */
export function textOccluder(
  input: {
    readonly parent: Element;
    readonly root: Element;
    readonly shadow: ShadowRoot;
    readonly visibleRect: Box;
  },
  vectors: readonly Box[],
): string | undefined {
  const dense = vectors.some((box) => intersection(box, input.visibleRect));
  for (const point of samplePoints(input.visibleRect, dense)) {
    const hit = hitAtPoint(point, input);
    if (hit) return hit;
  }
  return undefined;
}
