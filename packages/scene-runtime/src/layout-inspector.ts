import { isOverlayTemplateId, STAGE_TEMPLATE_IDS, type ShotComposition } from '@linetest/contracts';
import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameLayer,
  FrameViewport,
  LayoutIssue,
  Point,
  PreparedClip,
} from './frame-types.js';
import { center, intersection, relativeBox, safeArea } from './geometry.js';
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

type Occluder = { layerIndex: number; poly: Point[] };
type Target = { kind: 'faces' | 'subjects' | 'text'; box: Box };
interface CompositionInspection {
  clips: ReadonlyMap<string, PreparedClip>;
  shots: ReadonlyMap<string, ShotComposition>;
  /** 选位时只收集当前候选的画幅归一化测量值，不向工具暴露检测框。 */
  measure?: (clipId: string, sample: { box: Box; targets: Target[] }) => void;
  /** 封面位于所有画面图层之上，需要完整可见目标，含推近、裁剪和旋转后的变换。 */
  measureTargets?: (targets: Target[]) => void;
  compositionOnly?: boolean;
}

function clipRect(poly: Point[], rect: Box) {
  poly = clipEdge(clipEdge(poly, 'x', rect.x, false), 'x', rect.x + rect.width, true);
  return clipEdge(clipEdge(poly, 'y', rect.y, false), 'y', rect.y + rect.height, true);
}

function visiblePolygon(box: Box, layer: FrameLayer, view: FrameViewport) {
  let poly = corners(box).map((p) => toStage(p, layer));
  if (layer.wipeRect) poly = clipRect(poly, layer.wipeRect);
  return clipRect(poly, { x: 0, y: 0, width: view.widthPx, height: view.heightPx });
}

const obstacles = {
  faces: ['face_occluded', '挡住了画面里的人脸'],
  subjects: ['subject_occluded', '挡住了画面主体'],
  text: ['text_occluded', '压住了画面里原有的文字'],
} as const;

/** 原片框先按未裁切的 imageBox 展开，再裁到前景和画幅。模糊填边没有第二套目标。 */
function visibleMedia(
  frame: EvaluatedFrame,
  context: CompositionInspection,
  backdrops: Occluder[],
) {
  const covers = [...backdrops];
  const media: { layerIndex: number; clipId: string; targets: (Target & { poly: Point[] })[] }[] =
    [];
  for (let i = frame.layers.length - 1; i >= 0; i--) {
    const layer = frame.layers[i];
    if (!layer || layer.opacity <= 0 || layer.wipe <= 0) continue;
    const clip = context.clips.get(layer.clipId);
    const id = clip?.payload.kind === 'custom_scene' ? clip.payload.templateId : undefined;
    const stage = id && STAGE_TEMPLATE_IDS.some((t) => t === id);
    const shot = context.shots.get(layer.clipId);
    const hidden = (poly: Point[]) =>
      polygonArea2(poly) <= EPSILON ||
      covers.some((c) => c.layerIndex > i && polygonContainedInConvex(poly, c.poly));
    if (
      layer.media &&
      shot &&
      !hidden(visiblePolygon(layer.media.visibleBox, layer, frame.viewport))
    ) {
      const targets: (Target & { poly: Point[] })[] = [];
      const { imageBox, visibleBox } = layer.media;
      for (const kind of ['faces', 'subjects', 'text'] as const) {
        for (const region of shot[kind]) {
          const local = intersection(visibleBox, relativeBox(imageBox, region));
          if (!local) continue;
          const poly = visiblePolygon(local, layer, frame.viewport);
          if (!hidden(poly)) targets.push({ kind, poly, box: extent(poly) });
        }
      }
      media.push({ layerIndex: i, clipId: layer.clipId, targets });
    }
    // 主轨自带底色，叠加视频只在实像（或模糊填边）范围内遮住下面的镜头。
    if (layer.opacity < 1 - EPSILON || layer.blendMode !== 'normal') continue;
    const video = clip?.payload.kind === 'media' && clip.payload.assetKind === 'video';
    if (layer.trackKind !== 'main' && !stage && !video) continue;
    const solid = layer.trackKind === 'main' || stage || layer.media?.fit === 'blur_background';
    const cover = solid ? layer.box : layer.media?.visibleBox;
    if (cover) covers.push({ layerIndex: i, poly: visiblePolygon(cover, layer, frame.viewport) });
  }
  return { media, covers };
}

function inspectComposition(
  frame: EvaluatedFrame,
  context: CompositionInspection,
  candidates: readonly {
    layerIndex: number;
    layer: FrameLayer;
    element: FrameElement;
    poly: Point[];
    box: Box;
  }[],
  backdrops: Occluder[],
) {
  const { media, covers } = visibleMedia(frame, context, backdrops);
  const issues = new Map<string, LayoutIssue>();
  const { widthPx, heightPx } = frame.viewport;
  const normalize = (b: Box) => ({
    x: b.x / widthPx,
    y: b.y / heightPx,
    width: b.width / widthPx,
    height: b.height / heightPx,
  });
  context.measureTargets?.(
    media.flatMap(({ targets }) => targets.map(({ kind, box }) => ({ kind, box: normalize(box) }))),
  );
  for (const { layerIndex, layer, element, box, poly } of candidates) {
    const { clipId } = layer;
    const clip = context.clips.get(clipId);
    if (!clip || layer.trackKind !== 'overlay') continue;
    const template = clip.payload.kind === 'custom_scene' ? clip.payload.templateId : undefined;
    if (template && !isOverlayTemplateId(template)) continue;
    // 未上报内容框的全幅外壳和不透明舞台不属于实拍包装。
    if (element.kind === 'custom_scene' && element.id === clipId) continue;
    if (covers.some((c) => c.layerIndex >= layerIndex && polygonContainedInConvex(poly, c.poly)))
      continue;
    const below = media.filter((m) => m.layerIndex < layerIndex);
    if (!below.length) continue;
    const hits: Target[] = [];
    for (const source of below) {
      for (const target of source.targets) {
        const shared = intersection(box, target.box);
        if (!shared || !overlaps(poly, target.poly)) continue;
        // 中间层可能只遮住交集，目标其余部分依然可见。选位和告警都跳过这块交集。
        if (
          covers.some(
            (c) =>
              c.layerIndex > source.layerIndex && polygonContainedInConvex(corners(shared), c.poly),
          )
        )
          continue;
        if (context.measure) hits.push({ kind: target.kind, box: normalize(target.box) });
        const [kind, description] = obstacles[target.kind];
        const key = clipId + ':' + kind;
        // 小脸被大卡片完全盖住和小卡片压在大主体上均需提示，擦边不足较小框的 10% 略过。
        const smaller = Math.min(box.width * box.height, target.box.width * target.box.height);
        if (shared.width * shared.height < smaller * 0.1) continue;
        // 首项固定为包装，后面是被遮挡的媒体。只重排其中一段视频时也能定位对应的包装。
        const existing = issues.get(key);
        if (existing) {
          if (!existing.elementIds.includes(source.clipId)) existing.elementIds.push(source.clipId);
          continue;
        }
        issues.set(
          key,
          issue(
            kind,
            [clipId, source.clipId],
            `「${clip.title}」${description}（F${frame.frameIndex}）`,
            shared,
            frame.viewport,
          ),
        );
      }
    }
    context.measure?.(clipId, { box: normalize(box), targets: hits });
  }
  return [...issues.values()];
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
    if (!composition?.compositionOnly && layer.htmlIssues) issues.push(...layer.htmlIssues);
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
      if (wipe) poly = clipRect(poly, wipe);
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

  if (composition?.shots.size)
    issues.push(...inspectComposition(frame, composition, candidates, occluders));
  if (composition?.compositionOnly) return issues;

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
