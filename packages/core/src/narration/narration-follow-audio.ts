import {
  TICKS_PER_SECOND,
  type Clip,
  type EffectSpec,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';
import {
  activeTakePayload,
  findMainContainingStart,
  findSingleContainingMain,
  mainRangeAfter,
  mainSpanBounds,
  type MainBounds,
  type MainPlacement,
  type TimelineClip,
} from './narration-follow-sync.js';

/** 跨切点延音的点状短音效识别上限（2 秒，覆盖全部内置微音效并避开跨幕长音乐段）。 */
export const POINT_SFX_MAX_DURATION_TICKS = 2 * TICKS_PER_SECOND;

/** 音频轨跟随编辑提案（点状音效平移或铺满全片底乐裁至新片尾）。 */
export interface AudioFollowEdit {
  clipId: string;
  trackId: string;
  oldRange: TickRange;
  newRange: TickRange;
  /** 铺满全片底乐若含独立尾部淡出增益特效，需先平移到新片尾再裁切片段以免被裁丢。 */
  tailFadeUpdates: EffectSpec[];
}

/** 收集铺满全片底乐上贴合原片尾的独立淡出增益特效，裁短前先平移至新片尾以保住淡出时长。 */
function planTailFadeUpdates(clip: Clip, oldDur: number, newDur: number): EffectSpec[] {
  if (newDur >= oldDur) return [];
  const updates: EffectSpec[] = [];
  for (const effect of clip.effects) {
    if (effect.anchor || effect.kind !== 'gain') continue;
    if (!effect.fadeOutTicks || effect.fadeOutTicks <= 0) continue;
    // 覆盖全段的 gain 特效会由 trim_clip 自动缩尾并保留 fadeOutTicks；仅贴合原尾部的独立淡出窗需显式左移。
    if (effect.range.startTick > 0 && effect.range.endTick === oldDur) {
      const effectDur = effect.range.endTick - effect.range.startTick;
      const nextStart = Math.max(0, newDur - effectDur);
      updates.push({
        ...effect,
        range: { startTick: nextStart, endTick: newDur },
      });
    }
  }
  return updates;
}

function isLoopingAudioClip(clip: Clip): boolean {
  const payload = activeTakePayload(clip);
  return (
    payload?.kind === 'media' && payload.playback?.mode === 'play' && payload.playback.loop === true
  );
}

function computePointSfxStart(
  oldRange: TickRange,
  owner: TimelineClip,
  target: TickRange,
  isContained: boolean,
): number {
  const oldDur = oldRange.endTick - oldRange.startTick;
  const shifted = target.startTick + (oldRange.startTick - owner.range.startTick);
  if (isContained && shifted + oldDur > target.endTick) {
    // 原完整落在主画内的音效若平移后超出缩短后的主画末尾，夹至主画末尾前。
    return Math.max(target.startTick, target.endTick - oldDur);
  }
  if (!isContained && shifted >= target.endTick) {
    // 跨切点短音效若因所属主画大幅缩短导致入点越过新尾点，夹回新尾点前。
    const targetDur = Math.max(1, target.endTick - target.startTick);
    return Math.max(target.startTick, target.endTick - Math.min(oldDur, targetDur));
  }
  return shifted;
}

function planSingleAudioFollowEdit(
  clip: Clip,
  before: TimelineClip,
  bounds: MainBounds,
  context: {
    orderedMain: readonly TimelineClip[];
    placementById: ReadonlyMap<string, MainPlacement>;
  },
): AudioFollowEdit | undefined {
  const { startTick: oldStart, endTick: oldEnd } = before.range;
  const oldDur = oldEnd - oldStart;
  if (oldStart <= bounds.oldStart && oldEnd >= bounds.oldEnd) {
    if (bounds.newEnd >= oldEnd || bounds.newEnd >= bounds.oldEnd) return undefined;
    const newEnd = Math.max(oldStart + 1, bounds.newEnd);
    return {
      clipId: clip.id,
      trackId: before.trackId,
      oldRange: before.range,
      newRange: { startTick: oldStart, endTick: newEnd },
      tailFadeUpdates: planTailFadeUpdates(clip, oldDur, newEnd - oldStart),
    };
  }
  if (isLoopingAudioClip(clip)) return undefined;
  const containedOwner = findSingleContainingMain(before.range, context.orderedMain);
  const owner =
    containedOwner ??
    (oldDur <= POINT_SFX_MAX_DURATION_TICKS
      ? findMainContainingStart(oldStart, context.orderedMain)
      : undefined);
  if (!owner) return undefined;

  const target = mainRangeAfter(owner, context.placementById);
  const newStart = computePointSfxStart(before.range, owner, target, Boolean(containedOwner));
  if (newStart < 0 || newStart === oldStart) return undefined;
  return {
    clipId: clip.id,
    trackId: before.trackId,
    oldRange: before.range,
    newRange: { startTick: newStart, endTick: newStart + oldDur },
    tailFadeUpdates: [],
  };
}

/**
 * 规划音频轨跟随同步：
 * 1. 铺满全片的底乐（startTick <= 首主画起点 且 endTick >= 末主画终点）：在新片尾缩短时裁到新片尾，
 *    保持起点不变以保留循环相位，并保留淡出参数与尾部淡出窗；
 * 2. 点状音效（未挂靠、非铺满全片、非循环，完整落在某主画区间内，或时长 ≤ 2 秒且入点落在某主画内）：
 *    保持相对所在主画起点的偏移跟随位移，若超出缩短后的主画则夹到其末尾前；
 * 3. 其他音频（局部跨幕背景乐、局部循环底乐、主画区间外音频与已挂靠音频）不动。
 */
export function planAudioFollowEdits(
  workBefore: WorkDocument,
  beforeClips: readonly TimelineClip[],
  orderedMain: readonly TimelineClip[],
  placements: readonly MainPlacement[],
): AudioFollowEdit[] {
  if (!orderedMain.length || !placements.length) return [];
  const placementById = new Map(placements.map((item) => [item.clipId, item]));
  const beforeById = new Map(beforeClips.map((item) => [item.clipId, item]));
  const bounds = mainSpanBounds(orderedMain, placementById);
  const context = { orderedMain, placementById };
  const edits: AudioFollowEdit[] = [];

  for (const track of workBefore.tracks) {
    if (track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      if (clip.anchor) continue;
      const before = beforeById.get(clip.id);
      if (!before) continue;
      const edit = planSingleAudioFollowEdit(clip, before, bounds, context);
      if (edit) edits.push(edit);
    }
  }
  return edits;
}
