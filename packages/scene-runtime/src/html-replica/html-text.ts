import type { HtmlLayout } from '@linetest/contracts';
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

function overlaps(a: Box, b: Box) {
  const hit = intersection(a, b);
  return hit && hit.width * hit.height > 0.2 * Math.min(a.width * a.height, b.width * b.height);
}

/** 按可见行框的上沿排序，垂直方向不再相交时结束本行。多行只报一次节点对。 */
export function auditTextPairs(
  lines: readonly Line[],
  project: (line: Line) => Box | null | undefined,
  report: (ids: string[], a: number, b: number) => void,
) {
  const visible = lines
    .flatMap((line) => {
      const rect = (line.opacity ?? 1) > 0.15 && project(line);
      return rect ? [{ line, rect }] : [];
    })
    .sort((a, b) => a.rect.y - b.rect.y);
  const seen = new Set<string>();
  for (const [index, { line, rect }] of visible.entries()) {
    for (let j = index + 1; j < visible.length; j++) {
      const other = visible[j];
      if (!other || other.rect.y >= rect.y + rect.height) break;
      if (!overlaps(rect, other.rect) || related(line, other.line)) continue;
      const [a, b] =
        line.textIndex < other.line.textIndex ? [line, other.line] : [other.line, line];
      const key = a.textIndex + '/' + b.textIndex;
      if (seen.has(key)) continue;
      seen.add(key);
      report([label(a), label(b)], a.textIndex, b.textIndex);
    }
  }
}
