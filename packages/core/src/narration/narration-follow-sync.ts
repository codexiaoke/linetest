import type { Clip, ResolvedTimeline, TickRange, WorkDocument } from '@linetest/contracts';

export type TimelineClip = ResolvedTimeline['clips'][number];
export type MainPlacement = Pick<TimelineClip, 'clipId' | 'trackId' | 'range'>;

/** 叠加轨跟随编辑提案（可能包含平移和裁切）。 */
export interface OverlayFollowEdit {
  clipId: string;
  trackId: string;
  oldRange: TickRange;
  newRange: TickRange;
}

export interface MainBounds {
  oldStart: number;
  oldEnd: number;
  newEnd: number;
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

export function activeTakePayload(clip: Clip) {
  return clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
}

export function mainRangeAfter(
  main: TimelineClip,
  placementById: ReadonlyMap<string, MainPlacement>,
): TickRange {
  return placementById.get(main.clipId)?.range ?? main.range;
}

export function findSingleContainingMain(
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

export function findMainContainingStart(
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

function findMainContainingEndInterior(
  tick: number,
  orderedMain: readonly TimelineClip[],
): TimelineClip | undefined {
  let interior: TimelineClip | undefined;
  for (const main of orderedMain) {
    if (main.range.startTick >= tick) break;
    if (main.range.startTick < tick && tick < main.range.endTick) interior = main;
  }
  return interior;
}

function findNearestLeftMain(
  tick: number,
  orderedMain: readonly TimelineClip[],
): TimelineClip | undefined {
  let leftMain: TimelineClip | undefined;
  for (const main of orderedMain) {
    if (main.range.endTick <= tick && (!leftMain || main.range.endTick >= leftMain.range.endTick)) {
      leftMain = main;
    }
  }
  return leftMain;
}

function mapEndBoundary(
  tick: number,
  orderedMain: readonly TimelineClip[],
  placementById: ReadonlyMap<string, MainPlacement>,
): number | undefined {
  const exactEnd = orderedMain.find(
    (main) => main.range.startTick < tick && tick === main.range.endTick,
  );
  if (exactEnd) return mainRangeAfter(exactEnd, placementById).endTick;
  const interior = findMainContainingEndInterior(tick, orderedMain);
  if (!interior) return undefined;
  const target = mainRangeAfter(interior, placementById);
  return Math.min(target.endTick, target.startTick + (tick - interior.range.startTick));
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
    const mapped = mapEndBoundary(tick, orderedMain, placementById);
    if (mapped !== undefined) return mapped;
  }
  // 落在主画间隙或末主画之后：按左侧最近主画的尾点位移映射，保留相对间距。
  const leftMain = findNearestLeftMain(tick, orderedMain);
  if (!leftMain) return tick;
  const target = mainRangeAfter(leftMain, placementById);
  return Math.max(0, target.endTick + (tick - leftMain.range.endTick));
}

export function mainSpanBounds(
  orderedMain: readonly TimelineClip[],
  placementById: ReadonlyMap<string, MainPlacement>,
): MainBounds {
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

function clampWithinTarget(
  oldRange: TickRange,
  ownerRange: TickRange,
  target: TickRange,
): TickRange {
  const oldDur = oldRange.endTick - oldRange.startTick;
  const shiftedStart = target.startTick + (oldRange.startTick - ownerRange.startTick);
  if (shiftedStart + oldDur <= target.endTick) {
    return { startTick: shiftedStart, endTick: shiftedStart + oldDur };
  }
  if (shiftedStart < target.endTick) {
    return { startTick: shiftedStart, endTick: target.endTick };
  }
  const clampedDur = Math.min(oldDur, Math.max(1, target.endTick - target.startTick));
  return {
    startTick: Math.max(target.startTick, target.endTick - clampedDur),
    endTick: target.endTick,
  };
}

function mapOverlayRange(
  oldRange: TickRange,
  bounds: MainBounds,
  orderedMain: readonly TimelineClip[],
  placementById: ReadonlyMap<string, MainPlacement>,
): TickRange {
  const { startTick: oldStart, endTick: oldEnd } = oldRange;
  const oldDur = oldEnd - oldStart;
  if (oldStart <= bounds.oldStart && oldEnd >= bounds.oldEnd) {
    return bounds.newEnd < oldEnd && bounds.newEnd < bounds.oldEnd
      ? { startTick: oldStart, endTick: Math.max(oldStart + 1, bounds.newEnd) }
      : oldRange;
  }
  const singleOwner = findSingleContainingMain(oldRange, orderedMain);
  if (singleOwner && oldEnd < singleOwner.range.endTick) {
    // 严格位于单主画内部的局部标注/卡片：保持相对起点偏移与原时长，若超出缩短后的主画则夹至尾点前。
    return clampWithinTarget(
      oldRange,
      singleOwner.range,
      mainRangeAfter(singleOwner, placementById),
    );
  }
  const mappedStart = mapBoundaryTick(oldStart, 'start', orderedMain, placementById);
  const mappedEnd = mapBoundaryTick(oldEnd, 'end', orderedMain, placementById);
  if (mappedStart < mappedEnd) return { startTick: mappedStart, endTick: mappedEnd };
  if (singleOwner) {
    const target = mainRangeAfter(singleOwner, placementById);
    const clampedDur = Math.min(oldDur, Math.max(1, target.endTick - target.startTick));
    return {
      startTick: Math.max(target.startTick, target.endTick - clampedDur),
      endTick: target.endTick,
    };
  }
  const fallbackStart = Math.max(0, mappedEnd - Math.min(oldDur, Math.max(1, mappedEnd)));
  return { startTick: fallbackStart, endTick: Math.max(mappedEnd, fallbackStart + 1) };
}

function needsBeatRealign(
  clip: Clip,
  ranges: { oldRange: TickRange; newRange: TickRange },
  orderedMain: readonly TimelineClip[],
  placementById: ReadonlyMap<string, MainPlacement>,
): boolean {
  const payload = activeTakePayload(clip);
  if (payload?.kind !== 'custom_scene' || !hasExplicitSceneTiming(payload.props)) return false;
  const oldDur = ranges.oldRange.endTick - ranges.oldRange.startTick;
  const newDur = ranges.newRange.endTick - ranges.newRange.startTick;
  if (newDur !== oldDur) return true;
  return orderedMain.some((main) => {
    if (overlapTicks(ranges.oldRange, main.range) === 0) return false;
    const after = mainRangeAfter(main, placementById);
    return after.endTick - after.startTick !== main.range.endTick - main.range.startTick;
  });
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
  const bounds = mainSpanBounds(orderedMain, placementById);
  const edits: OverlayFollowEdit[] = [];
  const beatsNeedRealign: string[] = [];

  for (const track of workBefore.tracks) {
    if (track.kind !== 'overlay') continue;
    for (const clip of track.clips) {
      // 已声明锚点的叠加片段会随挂靠目标自动展开位移，不重复发 move_clip / trim_clip。
      if (clip.anchor) continue;
      const before = beforeById.get(clip.id);
      if (!before) continue;
      const newRange = mapOverlayRange(before.range, bounds, orderedMain, placementById);
      if (
        newRange.startTick !== before.range.startTick ||
        newRange.endTick !== before.range.endTick
      ) {
        edits.push({ clipId: clip.id, trackId: track.id, oldRange: before.range, newRange });
      }
      if (
        needsBeatRealign(clip, { oldRange: before.range, newRange }, orderedMain, placementById)
      ) {
        beatsNeedRealign.push(clip.id);
      }
    }
  }
  return { edits, beatsNeedRealign };
}
