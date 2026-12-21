import type { HtmlLayout } from '@linetest/contracts';
import { clipRect, corners, polygonArea2 } from '../audit/geometry-ops.js';
import { screenBox, screenPoint, type ViewTransform } from './html-camera.js';
import type { Box } from '../core/frame-types.js';
import { intersection } from '../core/geometry.js';
import { colorAlpha, effectiveOpacity } from './html-occlusion.js';

type Line = NonNullable<HtmlLayout['textBoxes']>[number];

/** 文字着色与整条祖先链共同决定可见度，包括透明字色配合背景渐变的文字。 */
export function textOpacity(element: Element, root: Element): number {
  const style = getComputedStyle(element);
  const opacity = effectiveOpacity(element, root);
  if (element instanceof SVGElement) {
    return (
      opacity *
      Math.max(
        colorAlpha(style.fill) * Number(style.fillOpacity),
        style.strokeWidth === '0px' ? 0 : colorAlpha(style.stroke) * Number(style.strokeOpacity),
      )
    );
  }
  const gradient = style.backgroundClip === 'text' && style.backgroundImage !== 'none';
  return (
    opacity *
    Math.max(
      gradient ? 1 : colorAlpha(style.webkitTextFillColor),
      style.webkitTextStrokeWidth === '0px' ? 0 : colorAlpha(style.webkitTextStrokeColor),
    )
  );
}

/** 仅记录元素在兄弟中的序号，打字时新增或删除文本节点不改变相邻元素身份。 */
export function textLineage(element: Element, root: Element): number[] {
  const path: number[] = [];
  for (let el: Element | null = element; el && el !== root; el = el.parentElement) {
    let index = 0;
    for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) index++;
    path.push(index);
  }
  return path.reverse();
}

function related(a: Line, b: Line) {
  if (a.textIndex === b.textIndex) return true;
  if (!a.lineage || !b.lineage) return false;
  const length = Math.min(a.lineage.length, b.lineage.length);
  for (let i = 0; i < length; i++) if (a.lineage[i] !== b.lineage[i]) return false;
  return true;
}

function label(line: Line) {
  const path = line.lineage?.join('.') || line.textIndex;
  return line.owner ?? (line.ancestors[0] ?? line.selector) + '@' + path;
}

// 两行在同一镜头平面上，先取局部交集再投影，等价于求两个投影四边形的交集。
// 三个面积都裁到画幅内，上沿只剩一角的文字也按实际可见部分比较。
function overlaps(a: Box, b: Box, area: (rect: Box) => number) {
  const hit = intersection(a, b);
  return hit && area(hit) > 0.2 * Math.min(area(a), area(b));
}

/** 按可见行框的上沿排序，垂直方向不再相交时结束本行。多行只报一次节点对。 */
export function auditTextPairs(
  lines: readonly Line[],
  view: ViewTransform,
  moved: (line: Line) => Box | undefined,
  report: (ids: string[], a: number, b: number) => void,
) {
  const stage = { x: 0, y: 0, ...view.size };
  const area = (rect: Box) => {
    if (!view.plane) return rect.width * rect.height;
    const quad = corners(rect).map((point) => screenPoint(view, point));
    return polygonArea2(clipRect(quad, stage)) / 2;
  };
  const visible = lines
    .flatMap((line) => {
      const local = (line.opacity ?? 1) > 0.15 && moved(line);
      if (!local) return [];
      const rect = view.plane ? local : intersection(screenBox(view, local), stage);
      return rect ? [{ line, rect }] : [];
    })
    .sort((a, b) => a.rect.y - b.rect.y);
  const seen = new Set<string>();
  for (const [index, { line, rect }] of visible.entries()) {
    for (let j = index + 1; j < visible.length; j++) {
      const other = visible[j];
      if (!other || other.rect.y >= rect.y + rect.height) break;
      if (!overlaps(rect, other.rect, area) || related(line, other.line)) continue;
      const [a, b] =
        line.textIndex < other.line.textIndex ? [line, other.line] : [other.line, line];
      const key = a.textIndex + '/' + b.textIndex;
      if (seen.has(key)) continue;
      seen.add(key);
      report([label(a), label(b)], a.textIndex, b.textIndex);
    }
  }
}
