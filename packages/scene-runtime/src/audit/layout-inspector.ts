import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameLayer,
  FrameViewport,
  LayoutIssue,
  Point,
} from '../core/frame-types.js';
import { center, intersection, safeArea } from '../core/geometry.js';
import { camera, rotateAround, toStage } from '../core/placement.js';
import {
  inspectComposition,
  type AuditCandidate,
  type CompositionInspection,
  type Occluder,
} from './composition-audit.js';
import {
  clipRect,
  contains,
  corners,
  EPSILON,
  extent,
  makeLayoutIssue,
  overlaps,
  polygonArea2,
  polygonContainedInConvex,
} from './geometry-ops.js';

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
  let small = false;
  let truncated = false;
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

function layerInMotion(layer: FrameLayer): boolean {
  return (
    camera(layer.effects).scale > 1 + EPSILON ||
    Math.abs(layer.offsetX) > EPSILON ||
    Math.abs(layer.offsetY) > EPSILON ||
    Math.abs(layer.transitionScale - 1) > EPSILON
  );
}

function elementStagePolygon(element: FrameElement, layer: FrameLayer): Point[] {
  const poly = corners(element.box).map((p) =>
    toStage(rotateAround(p, center(element.box), element.morph?.rotationDegrees ?? 0), layer),
  );
  return layer.wipeRect ? clipRect(poly, layer.wipeRect) : poly;
}

function collectLayerCandidates(
  layer: FrameLayer,
  layerIndex: number,
  out: { readonly occluders: Occluder[]; readonly candidates: AuditCandidate[] },
): void {
  const inMotion = layerInMotion(layer);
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
    const skipFullStageShell =
      element.kind === 'custom_scene' &&
      element.id === layer.clipId &&
      (layer.trackKind === 'main' || hasReportedCustomElements);
    if (skipFullStageShell) continue;
    const poly = elementStagePolygon(element, layer);
    if (poly.length < 3) continue;
    if (element.opaqueBackdrop) {
      if (layerIsOpaque && element.opacity >= 1 - EPSILON && polygonArea2(poly) > EPSILON) {
        out.occluders.push({ layerIndex, poly });
      }
      continue;
    }
    out.candidates.push({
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

interface SeenCandidate {
  readonly layer: FrameLayer;
  readonly element: FrameElement;
  readonly poly: Point[];
  readonly box: Box;
  readonly transitionIds: string[];
}

function checkCandidateOverlaps(
  candidate: AuditCandidate,
  seen: readonly SeenCandidate[],
  view: FrameViewport,
  issues: LayoutIssue[],
): void {
  const { layer, element, poly, box, transitionIds } = candidate;
  for (const other of seen) {
    // 配对变形位于同一转场的去镜与来镜；各镜头内部仍须逐对检查。
    if (layer !== other.layer && transitionIds.some((id) => other.transitionIds.includes(id))) {
      continue;
    }
    const shared = intersection(box, other.box);
    if (shared && overlaps(poly, other.poly)) {
      issues.push(
        makeLayoutIssue({
          kind: 'overlap',
          elementIds: [other.element.id, element.id],
          message: '可见前景元素相互遮挡',
          box: shared,
          view,
        }),
      );
    }
  }
}

function auditSingleCandidate(
  candidate: AuditCandidate,
  ctx: {
    readonly safe: Box;
    readonly view: FrameViewport;
    readonly occluders: readonly Occluder[];
    readonly seen: SeenCandidate[];
    readonly issues: LayoutIssue[];
  },
): void {
  const { layerIndex, layer, element, poly, box, inMotion, transitionIds } = candidate;
  const isSubtitle = layer.trackKind === 'voice' || layer.trackKind === 'cue';
  const fullyOccluded =
    !isSubtitle &&
    ctx.occluders.some(
      (occluder) =>
        occluder.layerIndex > layerIndex && polygonContainedInConvex(poly, occluder.poly),
    );
  if (fullyOccluded) return;
  const report = (kind: LayoutIssue['kind'], message: string) =>
    ctx.issues.push(
      makeLayoutIssue({ kind, elementIds: [element.id], message, box, view: ctx.view }),
    );
  if (!inMotion && poly.some((p) => !contains(ctx.safe, p))) {
    report('outside_safe_area', '元素进入画幅边缘或平台控件预留区');
  }
  const { small, truncated } = textProblems(element, layer, ctx.view);
  if (truncated) report('text_truncated', '文字超出元素的可绘制区域');
  if (small) report('font_too_small', '当前画幅下的有效字号过小');
  checkCandidateOverlaps(candidate, ctx.seen, ctx.view, ctx.issues);
  ctx.seen.push({ layer, element, poly, box, transitionIds });
}

/**
 * 使用与渲染一致的逻辑行框和像素变换检查。所有轨道的可见前景都参与遮挡检查，有构图数据时另检查包装对可见原片内容的遮挡。
 * 若上层完全不透明图层（`opacity >= 1`、`blendMode === 'normal'`）通过 `opaqueBackdrop: true` 声明了实心底板，
 * 且该底板的可见多边形完全覆盖下层某前景元素，则被完全遮蔽的下层元素不再参与安全区、字号、截断与重叠判定；
 * 部分遮蔽、半透明/混合模式叠加以及始终处于最上层的字幕（`voice` / `cue`）均照常检查。
 */
export function inspectFrameLayout(
  frame: EvaluatedFrame,
  composition?: CompositionInspection,
): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  if (frame.dipOverlays?.some((overlay) => overlay.opacity === 1)) return issues;
  const safe = safeArea(frame.viewport);
  const occluders: Occluder[] = [];
  const candidates: AuditCandidate[] = [];

  for (const [layerIndex, layer] of frame.layers.entries()) {
    if (layer.opacity <= 0 || layer.wipe <= 0) continue;
    if (!composition?.compositionOnly && layer.htmlIssues) issues.push(...layer.htmlIssues);
    collectLayerCandidates(layer, layerIndex, { occluders, candidates });
  }

  if (composition?.shots.size) {
    issues.push(...inspectComposition(frame, composition, candidates, occluders));
  }
  if (composition?.compositionOnly) return issues;

  const seen: SeenCandidate[] = [];
  for (const candidate of candidates) {
    auditSingleCandidate(candidate, { safe, view: frame.viewport, occluders, seen, issues });
  }
  return issues;
}
