import {
  TICKS_PER_SECOND,
  type Clip,
  type EffectSpec,
  type ResolvedTimeline,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';

/** 跨切点延音的点状短音效识别上限（2 秒，覆盖全部内置微音效并避开跨幕长音乐段）。 */
export const POINT_SFX_MAX_DURATION_TICKS = 2 * TICKS_PER_SECOND;

export type TimelineClip = ResolvedTimeline['clips'][number];
export type MainPlacement = Pick<TimelineClip, 'clipId' | 'trackId' | 'range'>;

/** 叠加轨跟随编辑提案（可能包含平移和裁切）。 */
export interface OverlayFollowEdit {
  clipId: string;
  trackId: string;
  oldRange: TickRange;
  newRange: TickRange;
}

/** 音频轨跟随编辑提案（点状音效平移或铺满全片底乐裁至新片尾）。 */
export interface AudioFollowEdit {
  clipId: string;
  trackId: string;
  oldRange: TickRange;
  newRange: TickRange;
  /** 铺满全片底乐若含独立尾部淡出增益特效，需先平移到新片尾再裁切片段以免被裁丢。 */
  tailFadeUpdates: EffectSpec[];
}

export function overlapTicks(a?: TickRange, b?: TickRange): number {
  return a && b
    ? Math.max(0, Math.min(a.endTick, b.endTick) - Math.max(a.startTick, b.startTick))
    : 0;
}

/** 判断自定义画面或原理模板参数是否声明了相对片段起点的显式时间节拍（beats / stages）。 */
export function hasExplicitSceneTiming(props: Record<string, unknown>): boolean {
  if (Array.isArray(props.beats) && props.beats.length > 0) return true;
  if (Array.isArray(props.stages) && props.stages.length > 0) return true;
  return false;
}

function activeTakePayload(clip: Clip) {
  return clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
}

function mainRangeAfter(
  main: TimelineClip,
  placementById: ReadonlyMap<string, MainPlacement>,
): TickRange {
  return placementById.get(main.clipId)?.range ?? main.range;
}

function findSingleContainingMain(
  range: TickRange,
  orderedMain: readonly TimelineClip[],
): TimelineClip | undefined {
  let exact: TimelineClip | undefined;
  let fallback: TimelineClip | undefined;
  for (const main of orderedMain) {
    if (main.range.startTick > range.startTick) break;
    if (main.range.startTick <= range.startTick && range.endTick <= main.range.endTick) {
      if (main.range.startTick === range.startTick || main.range.endTick === range.endTick) {
        exact = main;
      }
      fallback = main;
    }
  }
  return exact ?? fallback;
}

function findMainContainingStart(
  startTick: number,
  orderedMain: readonly TimelineClip[],
): TimelineClip | undefined {
  let exactStart: TimelineClip | undefined;
  let containing: TimelineClip | undefined;
  for (const main of orderedMain) {
    if (main.range.startTick > startTick) break;
    if (main.range.startTick <= startTick && startTick < main.range.endTick) {
      if (main.range.startTick === startTick) exactStart = main;
      containing = main;
    }
  }
  return exactStart ?? containing;
}

/**
 * 按边界规则将叠加片段的起点或终点映射到同步后的新刻度：
 * - start：优先匹配包含该起点的主画（转场重叠处优先匹配同起点主画），保持相对主画起点的偏移并夹至新尾点；
 *   落在主画间隙或末主画之后时按左侧最近主画尾点偏移映射；早于首主画则保持不变。
 * - end：优先匹配恰好等于主画尾点的主画（保证整幕叠加精确贴合幕尾）；其次匹配严格包含该终点的主画，
 *   保持相对该主画起点的偏移并夹至新尾点；落在间隙或末主画之后时按左侧最近主画尾点偏移映射。
 */
function mapBoundaryTick(
  tick: number,
  edge: 'start' | 'end',
  orderedMain: readonly TimelineClip[],
  placementById: ReadonlyMap<string, MainPlacement>,
): number {
  const firstMain = orderedMain[0];
  if (!firstMain) return tick;
  if (edge === 'start' ? tick < firstMain.range.startTick : tick <= firstMain.range.startTick) {
    return tick;
  }

  if (edge === 'start') {
    const owner = findMainContainingStart(tick, orderedMain);
    if (owner) {
      const target = mainRangeAfter(owner, placementById);
      return Math.min(target.endTick, target.startTick + (tick - owner.range.startTick));
    }
  } else {
    const exactEnd = orderedMain.find(
      (main) => main.range.startTick < tick && tick === main.range.endTick,
    );
    if (exactEnd) {
      return mainRangeAfter(exactEnd, placementById).endTick;
    }
    let interior: TimelineClip | undefined;
    for (const main of orderedMain) {
      if (main.range.startTick >= tick) break;
      if (main.range.startTick < tick && tick < main.range.endTick) {
        interior = main;
      }
    }
    if (interior) {
      const target = mainRangeAfter(interior, placementById);
      return Math.min(target.endTick, target.startTick + (tick - interior.range.startTick));
    }
  }

  // 落在主画间隙或末主画之后：按左侧最近主画的尾点位移映射，保留相对间距。
  let leftMain: TimelineClip | undefined;
  for (const main of orderedMain) {
    if (main.range.endTick <= tick) {
      if (!leftMain || main.range.endTick >= leftMain.range.endTick) {
        leftMain = main;
      }
    }
  }
  if (!leftMain) return tick;
  const target = mainRangeAfter(leftMain, placementById);
  return Math.max(0, target.endTick + (tick - leftMain.range.endTick));
}

function mainSpanBounds(
  orderedMain: readonly TimelineClip[],
  placementById: ReadonlyMap<string, MainPlacement>,
) {
  let oldStart = Infinity;
  let oldEnd = 0;
  let newEnd = 0;
  for (const main of orderedMain) {
    oldStart = Math.min(oldStart, main.range.startTick);
    oldEnd = Math.max(oldEnd, main.range.endTick);
    newEnd = Math.max(newEnd, mainRangeAfter(main, placementById).endTick);
  }
  return { oldStart, oldEnd, newEnd };
}

/**
 * 规划叠加轨跟随同步：
 * 1. 铺满全片的叠加（如水印，startTick <= 首主画起点 且 endTick >= 末主画终点）在新片尾缩短时裁至新片尾；
 * 2. 严格落在单个主画内部（未贴到尾点）的短叠加保持相对起点偏移与原时长，超出缩短后主画时夹回该主画内；
 * 3. 覆盖多主画的整幕叠加或贴合主画尾点的叠加，起止点分别按边界映射规则跟随前移并随该幕主画总收缩而缩短；
 * 4. 不自动改写带显式 beats/stages 的自定义画面 props，但将时长或覆盖主画时长发生变化的片段收入 beatsNeedRealign。
 */
export function planOverlayFollowEdits(
  workBefore: WorkDocument,
  beforeClips: readonly TimelineClip[],
  orderedMain: readonly TimelineClip[],
  placements: readonly MainPlacement[],
): { edits: OverlayFollowEdit[]; beatsNeedRealign: string[] } {
  if (!orderedMain.length || !placements.length) {
    return { edits: [], beatsNeedRealign: [] };
  }
  const placementById = new Map(placements.map((item) => [item.clipId, item]));
  const beforeById = new Map(beforeClips.map((item) => [item.clipId, item]));
  const {
    oldStart: oldMainStart,
    oldEnd: oldMainEnd,
    newEnd: newMainEnd,
  } = mainSpanBounds(orderedMain, placementById);
  const edits: OverlayFollowEdit[] = [];
  const beatsNeedRealign: string[] = [];

  for (const track of workBefore.tracks) {
    if (track.kind !== 'overlay') continue;
    for (const clip of track.clips) {
      // 已声明锚点的叠加片段会随挂靠目标自动展开位移，不重复发 move_clip / trim_clip。
      if (clip.anchor) continue;
      const before = beforeById.get(clip.id);
      if (!before) continue;
      const { startTick: oldStart, endTick: oldEnd } = before.range;
      const oldDur = oldEnd - oldStart;
      let newRange: TickRange = before.range;

      const isFullSpan = oldStart <= oldMainStart && oldEnd >= oldMainEnd;
      if (isFullSpan) {
        if (newMainEnd < oldEnd && newMainEnd < oldMainEnd) {
          newRange = { startTick: oldStart, endTick: Math.max(oldStart + 1, newMainEnd) };
        }
      } else {
        const singleOwner = findSingleContainingMain(before.range, orderedMain);
        if (singleOwner && oldEnd < singleOwner.range.endTick) {
          // 严格位于单主画内部的局部标注/卡片：保持相对起点偏移与原时长，若超出缩短后的主画则夹至尾点前。
          const target = mainRangeAfter(singleOwner, placementById);
          const relStart = oldStart - singleOwner.range.startTick;
          const shiftedStart = target.startTick + relStart;
          if (shiftedStart + oldDur <= target.endTick) {
            newRange = { startTick: shiftedStart, endTick: shiftedStart + oldDur };
          } else if (shiftedStart < target.endTick) {
            newRange = { startTick: shiftedStart, endTick: target.endTick };
          } else {
            const clampedDur = Math.min(oldDur, Math.max(1, target.endTick - target.startTick));
            newRange = {
              startTick: Math.max(target.startTick, target.endTick - clampedDur),
              endTick: target.endTick,
            };
          }
        } else {
          let mappedStart = mapBoundaryTick(oldStart, 'start', orderedMain, placementById);
          let mappedEnd = mapBoundaryTick(oldEnd, 'end', orderedMain, placementById);
          if (mappedStart >= mappedEnd) {
            if (singleOwner) {
              const target = mainRangeAfter(singleOwner, placementById);
              const clampedDur = Math.min(oldDur, Math.max(1, target.endTick - target.startTick));
              mappedStart = Math.max(target.startTick, target.endTick - clampedDur);
              mappedEnd = target.endTick;
            } else {
              mappedStart = Math.max(0, mappedEnd - Math.min(oldDur, Math.max(1, mappedEnd)));
              if (mappedStart >= mappedEnd) mappedEnd = mappedStart + 1;
            }
          }
          newRange = { startTick: mappedStart, endTick: mappedEnd };
        }
      }

      if (newRange.startTick !== oldStart || newRange.endTick !== oldEnd) {
        edits.push({
          clipId: clip.id,
          trackId: track.id,
          oldRange: before.range,
          newRange,
        });
      }

      const payload = activeTakePayload(clip);
      if (payload?.kind === 'custom_scene' && hasExplicitSceneTiming(payload.props)) {
        const newDur = newRange.endTick - newRange.startTick;
        const coveredMainDurationChanged = orderedMain.some((main) => {
          if (overlapTicks(before.range, main.range) === 0) return false;
          const after = mainRangeAfter(main, placementById);
          return after.endTick - after.startTick !== main.range.endTick - main.range.startTick;
        });
        if (newDur !== oldDur || coveredMainDurationChanged) {
          beatsNeedRealign.push(clip.id);
        }
      }
    }
  }

  return { edits, beatsNeedRealign };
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
  const {
    oldStart: oldMainStart,
    oldEnd: oldMainEnd,
    newEnd: newMainEnd,
  } = mainSpanBounds(orderedMain, placementById);
  const edits: AudioFollowEdit[] = [];

  for (const track of workBefore.tracks) {
    if (track.kind !== 'audio') continue;
    for (const clip of track.clips) {
      if (clip.anchor) continue;
      const before = beforeById.get(clip.id);
      if (!before) continue;
      const { startTick: oldStart, endTick: oldEnd } = before.range;
      const oldDur = oldEnd - oldStart;

      const isFullSpanBgm = oldStart <= oldMainStart && oldEnd >= oldMainEnd;
      if (isFullSpanBgm) {
        if (newMainEnd < oldEnd && newMainEnd < oldMainEnd) {
          const newEnd = Math.max(oldStart + 1, newMainEnd);
          const newDur = newEnd - oldStart;
          edits.push({
            clipId: clip.id,
            trackId: track.id,
            oldRange: before.range,
            newRange: { startTick: oldStart, endTick: newEnd },
            tailFadeUpdates: planTailFadeUpdates(clip, oldDur, newDur),
          });
        }
        continue;
      }

      const payload = activeTakePayload(clip);
      const isLooping =
        payload?.kind === 'media' &&
        payload.playback?.mode === 'play' &&
        payload.playback.loop === true;
      if (isLooping) continue;

      const containedOwner = findSingleContainingMain(before.range, orderedMain);
      const startOwner =
        !containedOwner && oldDur <= POINT_SFX_MAX_DURATION_TICKS
          ? findMainContainingStart(oldStart, orderedMain)
          : undefined;
      const owner = containedOwner ?? startOwner;
      if (!owner) continue;

      const target = mainRangeAfter(owner, placementById);
      const relStart = oldStart - owner.range.startTick;
      let newStart = target.startTick + relStart;
      if (containedOwner) {
        // 原完整落在主画内的音效若平移后超出缩短后的主画末尾，夹至主画末尾前。
        if (newStart + oldDur > target.endTick) {
          newStart = Math.max(target.startTick, target.endTick - oldDur);
        }
      } else if (newStart >= target.endTick) {
        // 跨切点短音效若因所属主画大幅缩短导致入点越过新尾点，夹回新尾点前。
        const targetDur = Math.max(1, target.endTick - target.startTick);
        newStart = Math.max(target.startTick, target.endTick - Math.min(oldDur, targetDur));
      }
      if (newStart < 0 || newStart === oldStart) continue;

      edits.push({
        clipId: clip.id,
        trackId: track.id,
        oldRange: before.range,
        newRange: { startTick: newStart, endTick: newStart + oldDur },
        tailFadeUpdates: [],
      });
    }
  }

  return edits;
}
