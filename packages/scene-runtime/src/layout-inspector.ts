import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameLayer,
  FrameViewport,
  LayoutIssue,
  Point,
} from './frame-types.js';
import { center, intersection, safeArea } from './geometry.js';
import { toStage, rotateAround, camera } from './placement.js';
import { clamp } from './math-sampling.js';

const EPSILON = 1e-7;
function corners(b: Box): Point[] {
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.width, y: b.y },
    { x: b.x + b.width, y: b.y + b.height },
    { x: b.x, y: b.y + b.height },
  ];
}
function extent(poly: Point[]): Box {
  const xs = poly.map((p) => p.x),
    ys = poly.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
function contains(b: Box, p: Point) {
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
function polygonArea2(poly: readonly Point[]): number {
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
function polygonContainedInConvex(inner: readonly Point[], outer: readonly Point[]): boolean {
  return (
    inner.length >= 3 && outer.length >= 3 && inner.every((p) => pointInConvexPolygon(p, outer))
  );
}
function overlaps(a: Point[], b: Point[]): boolean {
  // 分离轴检验避免将旋转矩形外接框的空角误判为重叠。
  for (const polygon of [a, b]) {
    for (const [i, p] of polygon.entries()) {
      const q = polygon.at(i - 1);
      if (!q || (p.x === q.x && p.y === q.y)) continue;
      const projectCorner = (v: Point) => v.x * (q.y - p.y) + v.y * (p.x - q.x);
      const x = a.map(projectCorner),
        y = b.map(projectCorner);
      if (Math.min(...x) >= Math.max(...y) - EPSILON || Math.min(...y) >= Math.max(...x) - EPSILON)
        return false;
    }
  }
  return true;
}
function issue(
  kind: LayoutIssue['kind'],
  elementIds: string[],
  message: string,
  box: Box,
  view: FrameViewport,
): LayoutIssue {
  const visible = intersection(box, { x: 0, y: 0, width: view.widthPx, height: view.heightPx });
  if (!visible) return { kind, elementIds, message };
  const x = clamp(visible.x / view.widthPx),
    y = clamp(visible.y / view.heightPx);
  const width = Math.min(1 - x, visible.width / view.widthPx),
    height = Math.min(1 - y, visible.height / view.heightPx);
  return {
    kind,
    elementIds,
    message,
    ...(width > 0 && height > 0 ? { region: { x, y, width, height } } : {}),
  };
}
function textProblems(element: FrameElement, layer: FrameLayer, view: FrameViewport) {
  const parts = element.parts.filter(
    (p) => (p.kind === 'text' || p.kind === 'formula') && p.opacity > 0,
  );
  const zoom = camera(layer.effects).scale * layer.transitionScale;
  const scale =
    zoom * Math.min(element.box.height / element.height, element.box.width / element.width);
  const minFont =
    Math.min(view.widthPx, view.heightPx) * (view.aspectRatio === '9:16' ? 0.032 : 0.018);
  const local = { x: 0, y: 0, width: element.width, height: element.height };
  let small = false,
    truncated = false;
  for (const p of parts) {
    if (p.kind !== 'text' && p.kind !== 'formula') continue;
    if (p.kind === 'text' && !p.text.trim()) continue;
    if (p.kind === 'formula' || !p.chrome) small ||= p.fontPx * scale < minFont - EPSILON;
    truncated ||= corners(p.box).some(
      (c) => !contains(local, c) || (p.kind === 'text' && p.clipBox && !contains(p.clipBox, c)),
    );
  }
  return { small, truncated };
}
/**
 * 使用与渲染一致的逻辑行框和像素变换检查。所有轨道的可见前景都参与遮挡检查，背景素材不属于前景元素。
 * 若上层完全不透明图层（`opacity >= 1`、`blendMode === 'normal'`）通过 `opaqueBackdrop: true` 声明了实心底板，
 * 且该底板的可见多边形完全覆盖下层某前景元素，则被完全遮蔽的下层元素不再参与安全区、字号、截断与重叠判定；
 * 部分遮蔽、半透明/混合模式叠加以及始终处于最上层的字幕（`voice` / `cue`）均照常检查。
 */
export function inspectFrameLayout(frame: EvaluatedFrame): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  if (frame.dipOverlays?.some((overlay) => overlay.opacity === 1)) return issues;
  const safe = safeArea(frame.viewport);
  const occluders: { layerIndex: number; poly: Point[] }[] = [];
  const candidates: {
    layerIndex: number;
    layer: FrameLayer;
    element: FrameElement;
    poly: Point[];
    box: Box;
    inMotion: boolean;
    transitionIds: string[];
  }[] = [];

  for (const [layerIndex, layer] of frame.layers.entries()) {
    if (layer.opacity <= 0 || layer.wipe <= 0) continue;
    const inMotion =
      camera(layer.effects).scale > 1 + EPSILON ||
      Math.abs(layer.offsetX) > EPSILON ||
      Math.abs(layer.offsetY) > EPSILON ||
      Math.abs(layer.transitionScale - 1) > EPSILON;
    const transitionIds = layer.transitionId
      ? [...(layer.precedingTransitionIds ?? []), layer.transitionId]
      : [];
    const hasReportedCustomElements = layer.elements.some(
      (item) => item.kind === 'custom_scene' && item.id !== layer.clipId,
    );
    const layerIsOpaque = layer.opacity >= 1 - EPSILON && layer.blendMode === 'normal';
    for (const element of layer.elements) {
      if (element.opacity <= 0) continue;
      // 主画轨整幅自定义舞台（Three.js / Canvas 2D / SVG 容器）充当画面底板，与背景素材一致，不按前景卡片报安全区或叠层遮挡；
      // 若自定义画面已显式上报真实内容子元素包围盒（id !== layer.clipId），无论位于主轨还是叠加轨，均跳过全幅容器外壳，基于真实内容框质检。
      if (
        element.kind === 'custom_scene' &&
        element.id === layer.clipId &&
        (layer.trackKind === 'main' || hasReportedCustomElements)
      )
        continue;
      let poly = corners(element.box).map((p) =>
        toStage(rotateAround(p, center(element.box), element.morph?.rotationDegrees ?? 0), layer),
      );
      const wipe = layer.wipeRect;
      if (wipe) {
        poly = clipEdge(clipEdge(poly, 'x', wipe.x, false), 'x', wipe.x + wipe.width, true);
        poly = clipEdge(clipEdge(poly, 'y', wipe.y, false), 'y', wipe.y + wipe.height, true);
      }
      if (poly.length < 3) continue;
      if (element.opaqueBackdrop) {
        if (layerIsOpaque && element.opacity >= 1 - EPSILON && polygonArea2(poly) > EPSILON) {
          occluders.push({ layerIndex, poly });
        }
        continue;
      }
      candidates.push({
        layerIndex,
        layer,
        element,
        poly,
        box: extent(poly),
        inMotion,
        transitionIds,
      });
    }
  }

  const seen: {
    layer: FrameLayer;
    element: FrameElement;
    poly: Point[];
    box: Box;
    transitionIds: string[];
  }[] = [];

  for (const candidate of candidates) {
    const { layerIndex, layer, element, poly, box, inMotion, transitionIds } = candidate;
    const isSubtitle = layer.trackKind === 'voice' || layer.trackKind === 'cue';
    if (
      !isSubtitle &&
      occluders.some(
        (occluder) =>
          occluder.layerIndex > layerIndex && polygonContainedInConvex(poly, occluder.poly),
      )
    ) {
      continue;
    }
    const report = (kind: LayoutIssue['kind'], message: string) =>
      issues.push(issue(kind, [element.id], message, box, frame.viewport));
    if (!inMotion && poly.some((p) => !contains(safe, p)))
      report('outside_safe_area', '元素进入画幅边缘或平台控件预留区');
    const { small, truncated } = textProblems(element, layer, frame.viewport);
    if (truncated) report('text_truncated', '文字超出元素的可绘制区域');
    if (small) report('font_too_small', '当前画幅下的有效字号过小');
    for (const other of seen) {
      if (
        // 配对变形位于同一转场的去镜与来镜；各镜头内部仍须逐对检查。
        layer !== other.layer &&
        transitionIds.some((id) => other.transitionIds.includes(id))
      )
        continue;
      const shared = intersection(box, other.box);
      if (shared && overlaps(poly, other.poly))
        issues.push(
          issue(
            'overlap',
            [other.element.id, element.id],
            '可见前景元素相互遮挡',
            shared,
            frame.viewport,
          ),
        );
    }
    seen.push({ layer, element, poly, box, transitionIds });
  }
  return issues;
}
