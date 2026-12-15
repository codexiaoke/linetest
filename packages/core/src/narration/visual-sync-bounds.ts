import {
  isPrincipleTemplateId,
  resolveTemplateProps,
  TICKS_PER_SECOND,
  type Clip,
  type TickRange,
  type Transform,
  type WorkDocument,
} from '@linetest/contracts';
import { clipAnchors } from '../timeline/clip-window.js';
import { overlapTicks, type TimelineClip } from './narration-follow-sync.js';
import {
  formatSecondsLabel,
  MIN_MAIN_CLIP_DURATION_TICKS,
  roundSecondsTwoDecimals,
  type BeatsNeedRealignDetail,
} from './visual-sync-types.js';

/** 叠加片段未显式配置 transform 时的默认满幅不透明画布变换。 */
const DEFAULT_FULL_FRAME_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};

export interface MinSafeMainDurationInput {
  clip: Clip | undefined;
  oldDuration: number;
  inOverlap: number;
  outOverlap: number;
  work: WorkDocument;
  cueFloor: number;
  ignoreAnimationFloor?: boolean;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function maxFiniteNonNegativeNumber(values: unknown): number | undefined {
  if (!Array.isArray(values)) return undefined;
  let max: number | undefined;
  for (const item of values) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      max = max === undefined ? item : Math.max(max, item);
    }
  }
  return max;
}

function maxStageAnchorSeconds(rawStages: unknown): number | undefined {
  if (!Array.isArray(rawStages) || rawStages.length === 0) return undefined;
  let maxAnchorSec: number | undefined;
  for (const stage of rawStages) {
    if (!isJsonRecord(stage)) continue;
    const at = stage.at;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) continue;
    const stageProps = isJsonRecord(stage.props) ? stage.props : undefined;
    const maxBeat = stageProps ? maxFiniteNonNegativeNumber(stageProps.beats) : undefined;
    const anchorSec = at + (maxBeat ?? 0);
    maxAnchorSec = maxAnchorSec === undefined ? anchorSec : Math.max(maxAnchorSec, anchorSec);
  }
  return maxAnchorSec;
}

/**
 * 推导自定义画面（含原理模板的 stages/beats 参数）收缩时的最短安全时长。
 * 未声明绝对时间节点时按比例或时长均分渲染，只需遵守 0.5 秒基础下限。
 */
export function customSceneMinDurationTicks(props: Record<string, unknown>): number | undefined {
  const maxStageSec = maxStageAnchorSeconds(props.stages);
  if (maxStageSec !== undefined) {
    return Math.round(maxStageSec * TICKS_PER_SECOND) + MIN_MAIN_CLIP_DURATION_TICKS;
  }
  const maxBeat = maxFiniteNonNegativeNumber(props.beats);
  if (maxBeat !== undefined) {
    return Math.round(maxBeat * TICKS_PER_SECOND) + MIN_MAIN_CLIP_DURATION_TICKS;
  }
  return undefined;
}

/** 收集每个片段上被其他片段/特效/动作引用的具名节点最晚时刻，防止收缩裁掉有效挂靠点。 */
export function referencedCueFloorByClip(work: WorkDocument): Map<string, number> {
  const clipsById = new Map(
    work.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const floors = new Map<string, number>();
  for (const clip of work.tracks.flatMap(({ clips }) => clips)) {
    for (const { anchor } of clipAnchors(clip)) {
      const target = clipsById.get(anchor.targetClipId);
      const cue = target?.cues.find(({ id }) => id === anchor.cueId);
      if (!cue) continue;
      floors.set(
        anchor.targetClipId,
        Math.max(floors.get(anchor.targetClipId) ?? 0, cue.atTick + 1),
      );
    }
  }
  return floors;
}

/**
 * 保守判定给定图层变换是否覆盖整幅画面且完全不透明：
 * 只要存在偏移留边、缩小、旋转、半透明、非 normal 混合或裁剪，均视为不构成完全遮挡。
 */
function isFullFrameOpaqueTransform(transform: Transform): boolean {
  return (
    transform.x <= 0 &&
    transform.y <= 0 &&
    transform.x + transform.width >= 1 &&
    transform.y + transform.height >= 1 &&
    transform.rotationDegrees === 0 &&
    transform.opacity === 1 &&
    transform.blendMode === 'normal' &&
    transform.crop === undefined
  );
}

function mergePortraitTransform(
  base: Transform,
  portrait: NonNullable<Clip['aspectOverrides']['9:16']>,
): Transform {
  const merged: Transform = {
    x: portrait.x ?? base.x,
    y: portrait.y ?? base.y,
    width: portrait.width ?? base.width,
    height: portrait.height ?? base.height,
    rotationDegrees: portrait.rotationDegrees ?? base.rotationDegrees,
    opacity: portrait.opacity ?? base.opacity,
    blendMode: portrait.blendMode ?? base.blendMode,
    fit: portrait.fit ?? base.fit,
  };
  const crop = portrait.crop ?? base.crop;
  if (crop !== undefined) merged.crop = crop;
  return merged;
}

/**
 * 保守判定单个叠加片段是否具备「满幅不透明原理模板」遮挡资格：
 * 1. 当前采用候选必须为 custom_scene 且 templateId 属于内置原理模板（舞台模板与无 templateId 画面一律不算）；
 * 2. 横屏基础 transform（缺省视为满幅不透明）必须完全覆盖整幅画布且不透明、无旋转/混合/裁剪；
 * 3. 若存在竖屏覆盖 aspectOverrides['9:16']，合并后同样必须满足满幅不透明条件（保证横竖双画幅均不可见）。
 */
function isOpaquePrincipleOverlayClip(clip: Clip): boolean {
  const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
  if (payload?.kind !== 'custom_scene') return false;
  if (!payload.templateId || !isPrincipleTemplateId(payload.templateId)) return false;

  const baseTransform = clip.transform ?? DEFAULT_FULL_FRAME_TRANSFORM;
  if (!isFullFrameOpaqueTransform(baseTransform)) return false;
  const portraitOverride = clip.aspectOverrides['9:16'];
  if (!portraitOverride) return true;
  return isFullFrameOpaqueTransform(mergePortraitTransform(baseTransform, portraitOverride));
}

/**
 * 收集变更前时间轴上所有合格「满幅不透明原理模板」叠加片段的区间并合并首尾相接/重叠区间。
 * 轨道目前仅有音频语义的 muted/solo/gainDb 而无视觉隐藏开关，因此 overlay 轨道的 muted 不影响画面遮挡判定。
 */
export function collectOpaquePrincipleOverlayIntervals(
  workBefore: WorkDocument,
  beforeClips: readonly TimelineClip[],
): TickRange[] {
  const beforeRangeByClipId = new Map(beforeClips.map((item) => [item.clipId, item.range]));
  const rawIntervals: TickRange[] = [];
  for (const track of workBefore.tracks) {
    if (track.kind !== 'overlay') continue;
    for (const clip of track.clips) {
      if (!isOpaquePrincipleOverlayClip(clip)) continue;
      const range = beforeRangeByClipId.get(clip.id);
      if (range && range.endTick > range.startTick) rawIntervals.push(range);
    }
  }
  if (rawIntervals.length <= 1) return rawIntervals;

  rawIntervals.sort((a, b) => a.startTick - b.startTick || a.endTick - b.endTick);
  const merged: TickRange[] = [];
  for (const interval of rawIntervals) {
    const last = merged[merged.length - 1];
    if (last && interval.startTick <= last.endTick) {
      last.endTick = Math.max(last.endTick, interval.endTick);
    } else {
      merged.push({ startTick: interval.startTick, endTick: interval.endTick });
    }
  }
  return merged;
}

/** 判断目标主画区间是否被单个或多个首尾相接/重叠的合格不透明原理模板区间连续完整覆盖。 */
export function isRangeCoveredByIntervals(
  range: TickRange,
  mergedIntervals: readonly TickRange[],
): boolean {
  for (const interval of mergedIntervals) {
    if (interval.startTick > range.startTick) return false;
    if (interval.endTick >= range.endTick) return true;
  }
  return false;
}

/** 基于同步完成后的最终时间轴为待重对齐片段生成带标题、轨道、模板与秒级起止位置的明细。 */
export function buildBeatsNeedRealignDetails(
  workAfter: WorkDocument,
  finalRanges: ReadonlyMap<string, TickRange>,
  clipIds: readonly string[],
): BeatsNeedRealignDetail[] {
  if (!clipIds.length) return [];
  const metaByClipId = new Map<string, { clip: Clip; trackId: string }>();
  for (const track of workAfter.tracks) {
    for (const clip of track.clips) metaByClipId.set(clip.id, { clip, trackId: track.id });
  }
  const details: BeatsNeedRealignDetail[] = [];
  for (const clipId of clipIds) {
    const meta = metaByClipId.get(clipId);
    const range = finalRanges.get(clipId);
    if (!meta || !range) continue;
    const payload = meta.clip.takes.find(({ id }) => id === meta.clip.activeTakeId)?.payload;
    const templateId = payload?.kind === 'custom_scene' ? payload.templateId : undefined;
    details.push({
      clipId,
      title: meta.clip.title,
      trackId: meta.trackId,
      ...(templateId !== undefined ? { templateId } : {}),
      startSeconds: roundSecondsTwoDecimals(range.startTick),
      endSeconds: roundSecondsTwoDecimals(range.endTick),
    });
  }
  return details;
}

function transitionFloorTicks(
  clip: Clip | undefined,
  inOverlap: number,
  outOverlap: number,
  work: WorkDocument,
): number {
  let floor = Math.max(
    inOverlap > 0 ? inOverlap + 1 : 0,
    outOverlap > 0 ? outOverlap + 1 : 0,
    inOverlap + outOverlap,
  );
  if (!clip) return floor;
  for (const transition of work.transitions) {
    if (transition.fromClipId === clip.id || transition.toClipId === clip.id) {
      floor = Math.max(floor, transition.durationTicks);
    }
  }
  return floor;
}

function animationFloor(
  clip: Clip | undefined,
  work: WorkDocument,
  ignoreAnimationFloor: boolean,
): { ticks: number; reason: string } | undefined {
  if (!clip || ignoreAnimationFloor) return undefined;
  const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
  if (payload?.kind === 'primitive_scene') {
    let actionFloor = 0;
    for (const action of payload.actions) {
      if ('atTick' in action.timing) {
        actionFloor = Math.max(actionFloor, action.timing.atTick + action.durationTicks);
      }
    }
    return {
      ticks: actionFloor,
      reason: `保护原语动画最晚动作时刻（${formatSecondsLabel(actionFloor)}s）`,
    };
  }
  if (payload?.kind === 'custom_scene') {
    const customFloor =
      customSceneMinDurationTicks(
        resolveTemplateProps(payload.templateId, payload.props, work.variables),
      ) ?? 0;
    return {
      ticks: customFloor,
      reason: `保护自定义画面节拍或阶段最晚时刻（${formatSecondsLabel(customFloor)}s）`,
    };
  }
  return undefined;
}

/**
 * 计算主画片段在收缩分支允许的最短安全时长及其主导原因：
 * 1. 基础下限 0.5 秒；
 * 2. 保护进出转场重叠与相邻不发生三段重叠；
 * 3. 保护被跨片段挂靠引用的具名节点不被裁掉；
 * 4. 保护原语局部动作与自定义画面显式 stages/beats 动画不被截断（被不透明原理模板完全遮挡的主画跳过此项）；
 * 5. 不超过原时长本身，避免收缩分支反过来拉长原本就很短的片段。
 */
export function minSafeMainDuration(input: MinSafeMainDurationInput): {
  ticks: number;
  reason: string;
} {
  let floor = MIN_MAIN_CLIP_DURATION_TICKS;
  let reason = '主画最小时长下限（0.5 秒）';
  const applyFloor = (candidate: number, candidateReason: string) => {
    if (candidate > floor) {
      floor = candidate;
      reason = candidateReason;
    }
  };

  const transitionFloor = transitionFloorTicks(
    input.clip,
    input.inOverlap,
    input.outOverlap,
    input.work,
  );
  applyFloor(transitionFloor, `保留转场重叠与时长（${formatSecondsLabel(transitionFloor)}s）`);
  applyFloor(input.cueFloor, `保护跨片段挂靠节点（${formatSecondsLabel(input.cueFloor)}s）`);
  const anim = animationFloor(input.clip, input.work, input.ignoreAnimationFloor ?? false);
  if (anim) applyFloor(anim.ticks, anim.reason);
  return { ticks: Math.min(input.oldDuration, floor), reason };
}

/** 一句旁白只归属一次，优先选含中点的片段，再比较重叠；同分保留时间轴原序。 */
export function findMainOwner(range: TickRange, orderedMain: readonly TimelineClip[]) {
  const middle = range.startTick + Math.floor((range.endTick - range.startTick) / 2);
  let best: TimelineClip | undefined;
  let bestOverlapTicks = 0;
  let bestContainsMiddle = false;
  for (const main of orderedMain) {
    const { startTick, endTick } = main.range;
    if (startTick >= range.endTick) break;
    const overlap = overlapTicks(range, main.range);
    const containsMiddle = startTick <= middle && middle < endTick;
    if (!overlap || (bestContainsMiddle && !containsMiddle)) continue;
    if (containsMiddle === bestContainsMiddle && overlap <= bestOverlapTicks) continue;
    best = main;
    bestOverlapTicks = overlap;
    bestContainsMiddle = containsMiddle;
  }
  return best;
}
