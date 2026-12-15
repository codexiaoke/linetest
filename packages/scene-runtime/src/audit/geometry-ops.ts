import type { Box, FrameLayer, FrameViewport, LayoutIssue, Point } from '../core/frame-types.js';
import { intersection } from '../core/geometry.js';
import { toStage } from '../core/placement.js';
import { clamp } from '../motion/math-sampling.js';

export const EPSILON = 1e-7;

export function corners(b: Box): Point[] {
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.width, y: b.y },
    { x: b.x + b.width, y: b.y + b.height },
    { x: b.x, y: b.y + b.height },
  ];
}

export function extent(poly: Point[]): Box {
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function contains(b: Box, p: Point): boolean {
  return (
    p.x >= b.x - EPSILON &&
    p.y >= b.y - EPSILON &&
    p.x <= b.x + b.width + EPSILON &&
    p.y <= b.y + b.height + EPSILON
  );
}

// 擦除中的不可见部分不参与碰撞，但完全越出画幅的对象仍应报告安全区问题。
function clipEdge(poly: Point[], axis: keyof Point, edge: number, keepLower: boolean): Point[] {
  const inside = (p: Point) => (keepLower ? p[axis] <= edge : p[axis] >= edge);
  const out: Point[] = [];
  for (const [i, b] of poly.entries()) {
    const a = poly.at(i - 1);
    if (!a) continue;
    if (inside(a) !== inside(b)) {
      const t = (edge - a[axis]) / (b[axis] - a[axis]);
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
    if (inside(b)) out.push(b);
  }
  return out;
}

export function clipRect(poly: Point[], rect: Box): Point[] {
  const clippedX = clipEdge(clipEdge(poly, 'x', rect.x, false), 'x', rect.x + rect.width, true);
  return clipEdge(clipEdge(clippedX, 'y', rect.y, false), 'y', rect.y + rect.height, true);
}

export function visiblePolygon(box: Box, layer: FrameLayer, view: FrameViewport): Point[] {
  let poly = corners(box).map((p) => toStage(p, layer));
  if (layer.wipeRect) poly = clipRect(poly, layer.wipeRect);
  return clipRect(poly, { x: 0, y: 0, width: view.widthPx, height: view.heightPx });
}

export function polygonArea2(poly: readonly Point[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (!a || !b) continue;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum);
}

function pointInConvexPolygon(p: Point, poly: readonly Point[]): boolean {
  if (poly.length < 3 || polygonArea2(poly) <= EPSILON) return false;
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const edgeLen = Math.hypot(dx, dy);
    if (edgeLen <= EPSILON) continue;
    const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
    const tol = EPSILON * Math.max(1, edgeLen);
    if (Math.abs(cross) <= tol) continue;
    const current = cross > 0 ? 1 : -1;
    if (sign === 0) sign = current;
    else if (sign !== current) return false;
  }
  return true;
}

export function polygonContainedInConvex(
  inner: readonly Point[],
  outer: readonly Point[],
): boolean {
  return (
    inner.length >= 3 && outer.length >= 3 && inner.every((p) => pointInConvexPolygon(p, outer))
  );
}

export function overlaps(a: Point[], b: Point[]): boolean {
  // 分离轴检验避免将旋转矩形外接框的空角误判为重叠。
  for (const polygon of [a, b]) {
    for (const [i, p] of polygon.entries()) {
      const q = polygon.at(i - 1);
      if (!q || (p.x === q.x && p.y === q.y)) continue;
      const projectCorner = (v: Point) => v.x * (q.y - p.y) + v.y * (p.x - q.x);
      const x = a.map(projectCorner);
      const y = b.map(projectCorner);
      if (
        Math.min(...x) >= Math.max(...y) - EPSILON ||
        Math.min(...y) >= Math.max(...x) - EPSILON
      ) {
        return false;
      }
    }
  }
  return true;
}

/** 构造带归一化屏幕区域信息的排版问题项。 */
export function makeLayoutIssue(spec: {
  readonly kind: LayoutIssue['kind'];
  readonly elementIds: string[];
  readonly message: string;
  readonly box: Box;
  readonly view: FrameViewport;
}): LayoutIssue {
  const { kind, elementIds, message, box, view } = spec;
  const visible = intersection(box, { x: 0, y: 0, width: view.widthPx, height: view.heightPx });
  if (!visible) return { kind, elementIds, message };
  const x = clamp(visible.x / view.widthPx);
  const y = clamp(visible.y / view.heightPx);
  const width = Math.min(1 - x, visible.width / view.widthPx);
  const height = Math.min(1 - y, visible.height / view.heightPx);
  return {
    kind,
    elementIds,
    message,
    ...(width > 0 && height > 0 ? { region: { x, y, width, height } } : {}),
  };
}
