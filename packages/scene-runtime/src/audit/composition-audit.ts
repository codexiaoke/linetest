import { isOverlayTemplateId, STAGE_TEMPLATE_IDS, type ShotComposition } from '@linetest/contracts';
import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameLayer,
  LayoutIssue,
  Point,
  PreparedClip,
} from '../core/frame-types.js';
import { intersection, relativeBox } from '../core/geometry.js';
import {
  corners,
  EPSILON,
  extent,
  makeLayoutIssue,
  overlaps,
  polygonArea2,
  polygonContainedInConvex,
  visiblePolygon,
} from './geometry-ops.js';

export interface Occluder {
  readonly layerIndex: number;
  readonly poly: Point[];
}

export interface CompositionTarget {
  readonly kind: 'faces' | 'subjects' | 'text';
  readonly box: Box;
}

export interface CompositionInspection {
  readonly clips: ReadonlyMap<string, PreparedClip>;
  readonly shots: ReadonlyMap<string, ShotComposition>;
  /** 选位时只收集当前候选的画幅归一化测量值，不向工具暴露检测框。 */
  readonly measure?: (clipId: string, sample: { box: Box; targets: CompositionTarget[] }) => void;
  /** 封面位于所有画面图层之上，需要完整可见目标，含推近、裁剪和旋转后的变换。 */
  readonly measureTargets?: (targets: CompositionTarget[]) => void;
  readonly compositionOnly?: boolean;
}

export interface AuditCandidate {
  readonly layerIndex: number;
  readonly layer: FrameLayer;
  readonly element: FrameElement;
  readonly poly: Point[];
  readonly box: Box;
  readonly inMotion: boolean;
  readonly transitionIds: string[];
}

interface VisibleMediaSource {
  readonly layerIndex: number;
  readonly clipId: string;
  readonly targets: (CompositionTarget & { readonly poly: Point[] })[];
}

const OBSTACLES = {
  faces: ['face_occluded', '挡住了画面里的人脸'],
  subjects: ['subject_occluded', '挡住了画面主体'],
  text: ['text_occluded', '压住了画面里原有的文字'],
} as const;

const TARGET_KINDS = ['faces', 'subjects', 'text'] as const;

function isCoveredAbove(poly: readonly Point[], layerIndex: number, covers: readonly Occluder[]) {
  return (
    polygonArea2(poly) <= EPSILON ||
    covers.some((c) => c.layerIndex > layerIndex && polygonContainedInConvex(poly, c.poly))
  );
}

function extractLayerTargets(
  layer: FrameLayer,
  layerIndex: number,
  shot: ShotComposition,
  ctx: { readonly frame: EvaluatedFrame; readonly covers: readonly Occluder[] },
): (CompositionTarget & { readonly poly: Point[] })[] {
  if (!layer.media) return [];
  const { imageBox, visibleBox } = layer.media;
  const targets: (CompositionTarget & { readonly poly: Point[] })[] = [];
  for (const kind of TARGET_KINDS) {
    for (const region of shot[kind]) {
      const local = intersection(visibleBox, relativeBox(imageBox, region));
      if (!local) continue;
      const poly = visiblePolygon(local, layer, ctx.frame.viewport);
      if (!isCoveredAbove(poly, layerIndex, ctx.covers)) {
        targets.push({ kind, poly, box: extent(poly) });
      }
    }
  }
  return targets;
}

function opaqueLayerCoverBox(
  layer: FrameLayer,
  clip: PreparedClip | undefined,
  stage: boolean,
): Box | undefined {
  // 透明 HTML 即使沿用舞台模板标识，也不能用整层外壳抹掉下层的构图目标。
  if (layer.trackKind === 'overlay' && layer.opaqueBackdrop === false) return undefined;
  // 主轨自带底色，叠加视频只在实像（或模糊填边）范围内遮住下面的镜头。
  if (layer.opacity < 1 - EPSILON || layer.blendMode !== 'normal') return undefined;
  const video = clip?.payload.kind === 'media' && clip.payload.assetKind === 'video';
  if (layer.trackKind !== 'main' && !stage && !video) return undefined;
  const solid = layer.trackKind === 'main' || stage || layer.media?.fit === 'blur_background';
  return solid ? layer.box : layer.media?.visibleBox;
}

/** 原片框先按未裁切的 imageBox 展开，再裁到前景和画幅。模糊填边没有第二套目标。 */
function visibleMedia(
  frame: EvaluatedFrame,
  context: CompositionInspection,
  backdrops: readonly Occluder[],
): { readonly media: VisibleMediaSource[]; readonly covers: Occluder[] } {
  const covers = [...backdrops];
  const media: VisibleMediaSource[] = [];
  for (let i = frame.layers.length - 1; i >= 0; i--) {
    const layer = frame.layers[i];
    if (!layer || layer.opacity <= 0 || layer.wipe <= 0) continue;
    const clip = context.clips.get(layer.clipId);
    const id = clip?.payload.kind === 'custom_scene' ? clip.payload.templateId : undefined;
    const stage = Boolean(id && STAGE_TEMPLATE_IDS.some((t) => t === id));
    const shot = context.shots.get(layer.clipId);
    if (
      layer.media &&
      shot &&
      !isCoveredAbove(visiblePolygon(layer.media.visibleBox, layer, frame.viewport), i, covers)
    ) {
      media.push({
        layerIndex: i,
        clipId: layer.clipId,
        targets: extractLayerTargets(layer, i, shot, { frame, covers }),
      });
    }
    const cover = opaqueLayerCoverBox(layer, clip, stage);
    if (cover) covers.push({ layerIndex: i, poly: visiblePolygon(cover, layer, frame.viewport) });
  }
  return { media, covers };
}

function normalizeBox(b: Box, frame: EvaluatedFrame): Box {
  const { widthPx, heightPx } = frame.viewport;
  return {
    x: b.x / widthPx,
    y: b.y / heightPx,
    width: b.width / widthPx,
    height: b.height / heightPx,
  };
}

function recordOcclusionIssue(
  issues: Map<string, LayoutIssue>,
  spec: {
    readonly frame: EvaluatedFrame;
    readonly clip: PreparedClip;
    readonly sourceClipId: string;
    readonly targetKind: CompositionTarget['kind'];
    readonly shared: Box;
  },
): void {
  const [kind, description] = OBSTACLES[spec.targetKind];
  const key = spec.clip.id + ':' + kind;
  // 首项固定为包装，后面是被遮挡的媒体。只重排其中一段视频时也能定位对应的包装。
  const existing = issues.get(key);
  if (existing) {
    if (!existing.elementIds.includes(spec.sourceClipId)) {
      existing.elementIds.push(spec.sourceClipId);
    }
    return;
  }
  issues.set(
    key,
    makeLayoutIssue({
      kind,
      elementIds: [spec.clip.id, spec.sourceClipId],
      message: `「${spec.clip.title}」${description}（F${spec.frame.frameIndex}）`,
      box: spec.shared,
      view: spec.frame.viewport,
    }),
  );
}

function inspectCandidateTargets(
  candidate: AuditCandidate,
  clip: PreparedClip,
  below: readonly VisibleMediaSource[],
  ctx: {
    readonly frame: EvaluatedFrame;
    readonly context: CompositionInspection;
    readonly covers: readonly Occluder[];
    readonly issues: Map<string, LayoutIssue>;
  },
): CompositionTarget[] {
  const { box, poly } = candidate;
  const hits: CompositionTarget[] = [];
  for (const source of below) {
    for (const target of source.targets) {
      const shared = intersection(box, target.box);
      if (!shared || !overlaps(poly, target.poly)) continue;
      // 中间层可能只遮住交集，目标其余部分依然可见。选位和告警都跳过这块交集。
      const masked = ctx.covers.some(
        (c) =>
          c.layerIndex > source.layerIndex && polygonContainedInConvex(corners(shared), c.poly),
      );
      if (masked) continue;
      if (ctx.context.measure) {
        hits.push({ kind: target.kind, box: normalizeBox(target.box, ctx.frame) });
      }
      // 小脸被大卡片完全盖住和小卡片压在大主体上均需提示，擦边不足较小框的 10% 略过。
      const smaller = Math.min(box.width * box.height, target.box.width * target.box.height);
      if (shared.width * shared.height < smaller * 0.1) continue;
      recordOcclusionIssue(ctx.issues, {
        frame: ctx.frame,
        clip,
        sourceClipId: source.clipId,
        targetKind: target.kind,
        shared,
      });
    }
  }
  return hits;
}

function isOverlayCandidate(
  candidate: AuditCandidate,
  clip: PreparedClip | undefined,
  covers: readonly Occluder[],
): clip is PreparedClip {
  const { layerIndex, layer, element, poly } = candidate;
  if (!clip || layer.trackKind !== 'overlay') return false;
  const template = clip.payload.kind === 'custom_scene' ? clip.payload.templateId : undefined;
  // 透明声明直接描述本帧的前景，个人 HTML 模板无需登记为内置包装。
  if (layer.opaqueBackdrop !== false && template && !isOverlayTemplateId(template)) return false;
  // 未上报内容框的全幅外壳和不透明舞台不属于实拍包装。
  if (element.kind === 'custom_scene' && element.id === layer.clipId) return false;
  return !covers.some((c) => c.layerIndex >= layerIndex && polygonContainedInConvex(poly, c.poly));
}

export function inspectComposition(
  frame: EvaluatedFrame,
  context: CompositionInspection,
  candidates: readonly AuditCandidate[],
  backdrops: readonly Occluder[],
): LayoutIssue[] {
  const { media, covers } = visibleMedia(frame, context, backdrops);
  const issues = new Map<string, LayoutIssue>();
  context.measureTargets?.(
    media.flatMap(({ targets }) =>
      targets.map(({ kind, box }) => ({ kind, box: normalizeBox(box, frame) })),
    ),
  );
  for (const candidate of candidates) {
    const clip = context.clips.get(candidate.layer.clipId);
    if (!isOverlayCandidate(candidate, clip, covers)) continue;
    const below = media.filter((m) => m.layerIndex < candidate.layerIndex);
    if (!below.length) continue;
    const hits = inspectCandidateTargets(candidate, clip, below, {
      frame,
      context,
      covers,
      issues,
    });
    context.measure?.(candidate.layer.clipId, {
      box: normalizeBox(candidate.box, frame),
      targets: hits,
    });
  }
  return [...issues.values()];
}
