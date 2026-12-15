import type { TickRange, TransitionSpec, WorkDocument } from '@linetest/contracts';
import type { TimelineClip } from './narration-follow-sync.js';
import {
  collectOpaquePrincipleOverlayIntervals,
  referencedCueFloorByClip,
} from './visual-sync-bounds.js';
import {
  applyOwnedVoiceHoldbacks,
  enforceMonotonicVoiceStarts,
  resolveShrunkMainEnd,
  rollbackUnownedVoices,
  type SharedPlanState,
} from './visual-sync-shrink.js';
import type { OwnedVoice, PlannedMainRanges, VoicePair } from './visual-sync-types.js';

export interface PlanMainRangesInput {
  workBefore: WorkDocument;
  beforeClips: readonly TimelineClip[];
  mainTracks: readonly TimelineClip[][];
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>;
  unownedVoices: readonly VoicePair[];
  allVoicesByTrack: ReadonlyMap<string, readonly VoicePair[]>;
  allowShrink: boolean;
}

interface TrackStructure {
  offsets: number[];
  incomingTransitions: (TransitionSpec | undefined)[];
  oldDurations: number[];
  effectiveMinStarts: number[];
}

function trackHasSyncTrigger(
  track: readonly TimelineClip[],
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
  allowShrink: boolean,
): boolean {
  return track.some(({ clipId }) =>
    (ownedVoicesByMain.get(clipId) ?? []).some(
      ({ before, after, isAffected }) =>
        isAffected &&
        (after.range.endTick > before.range.endTick ||
          (allowShrink && after.range.endTick < before.range.endTick)),
    ),
  );
}

function computeVoiceMinStart(
  oldStart: number,
  owned: readonly OwnedVoice[],
  allowShrink: boolean,
): number {
  if (!allowShrink) return oldStart;
  if (!owned.length) return 0;
  // 保护归属旁白的原始前导留白：若旁白未前移（如 compress_gaps），对应镜头也不得抢跑。
  const earliest = Math.min(
    ...owned.map(
      ({ before, after }) => after.range.startTick - Math.max(0, before.range.startTick - oldStart),
    ),
  );
  return Math.min(oldStart, Math.max(0, earliest));
}

function findIncomingTransition(
  workBefore: WorkDocument,
  previous: TimelineClip | undefined,
  main: TimelineClip,
  oldOffset: number,
): TransitionSpec | undefined {
  if (!previous || oldOffset >= 0) return undefined;
  return workBefore.transitions.find(
    ({ fromClipId, toClipId }) => fromClipId === previous.clipId && toClipId === main.clipId,
  );
}

/** 反向传递无旁白中继镜头的起点下限，防止前段收缩后在无旁白段与未前移后段之间撕出黑场。 */
function propagateMinStarts(
  track: readonly TimelineClip[],
  metrics: {
    offsets: readonly number[];
    oldDurations: readonly number[];
    voiceMinStarts: readonly number[];
  },
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
): number[] {
  const effectiveMinStarts = new Array<number>(track.length).fill(0);
  for (let index = track.length - 1; index >= 0; index--) {
    const main = track[index];
    if (!main) continue;
    let floor = metrics.voiceMinStarts[index] ?? 0;
    const nextFloor = effectiveMinStarts[index + 1] ?? 0;
    const hasOwned = (ownedVoicesByMain.get(main.clipId) ?? []).length > 0;
    if (index + 1 < track.length && nextFloor > 0 && !hasOwned) {
      const shifted =
        nextFloor - (metrics.offsets[index + 1] ?? 0) - (metrics.oldDurations[index] ?? 0);
      floor = Math.max(floor, Math.min(main.range.startTick, Math.max(0, shifted)));
    }
    effectiveMinStarts[index] = index === 0 ? Math.max(floor, main.range.startTick) : floor;
  }
  return effectiveMinStarts;
}

function analyzeTrackStructure(
  track: readonly TimelineClip[],
  workBefore: WorkDocument,
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
  allowShrink: boolean,
): TrackStructure {
  const offsets: number[] = [];
  const incomingTransitions: (TransitionSpec | undefined)[] = [];
  const oldDurations: number[] = [];
  const voiceMinStarts: number[] = [];

  for (let index = 0; index < track.length; index++) {
    const main = track[index];
    if (!main) continue;
    const oldStart = main.range.startTick;
    const oldOffset = oldStart - (track[index - 1]?.range.endTick ?? 0);
    const overlappingTransition = findIncomingTransition(
      workBefore,
      track[index - 1],
      main,
      oldOffset,
    );
    incomingTransitions.push(overlappingTransition);
    offsets.push(overlappingTransition ? oldOffset : Math.max(0, oldOffset));
    oldDurations.push(main.range.endTick - oldStart);
    voiceMinStarts.push(
      computeVoiceMinStart(oldStart, ownedVoicesByMain.get(main.clipId) ?? [], allowShrink),
    );
  }

  const effectiveMinStarts = propagateMinStarts(
    track,
    { offsets, oldDurations, voiceMinStarts },
    ownedVoicesByMain,
  );
  return { offsets, incomingTransitions, oldDurations, effectiveMinStarts };
}

function assertTransitionOverlapPreserved(
  overlappingTransition: TransitionSpec | undefined,
  previousRange: TickRange | undefined,
  nextRange: TickRange,
  bounds: { inOverlap: number; earlierEndTick: number },
): void {
  if (!overlappingTransition || !previousRange) return;
  if (
    nextRange.startTick < previousRange.startTick ||
    previousRange.endTick - nextRange.startTick !== bounds.inOverlap ||
    nextRange.endTick <= previousRange.endTick ||
    nextRange.startTick < bounds.earlierEndTick
  ) {
    throw new Error(`主画顺延无法保留转场重叠 ${overlappingTransition.id}`);
  }
}

function computeClipTargetEnd(
  state: SharedPlanState,
  voiceHoldbackByTrack: Map<string, number>,
  step: {
    track: readonly TimelineClip[];
    structure: TrackStructure;
    index: number;
    main: TimelineClip;
    startTick: number;
    oldDuration: number;
    inOverlap: number;
    outOverlap: number;
    owned: readonly OwnedVoice[];
    effectiveVoiceEndByClip: ReadonlyMap<string, number>;
  },
): number {
  const baseEnd = step.startTick + step.oldDuration;
  const affectedOwned = step.owned.filter(({ isAffected }) => isAffected);
  let endTick = baseEnd;
  for (const entry of affectedOwned) {
    endTick = Math.max(
      endTick,
      step.effectiveVoiceEndByClip.get(entry.after.clipId) ?? entry.after.range.endTick,
    );
  }
  if (!state.allowShrink || endTick !== baseEnd || !affectedOwned.length) return endTick;

  const nextFloor = step.structure.effectiveMinStarts[step.index + 1] ?? 0;
  const nextFloorEnd =
    step.index + 1 < step.track.length && nextFloor > 0
      ? Math.min(baseEnd, nextFloor - (step.structure.offsets[step.index + 1] ?? 0))
      : 0;
  return resolveShrunkMainEnd(state, voiceHoldbackByTrack, {
    main: step.main,
    startTick: step.startTick,
    baseEnd,
    oldDuration: step.oldDuration,
    inOverlap: step.inOverlap,
    outOverlap: step.outOverlap,
    nextFloorEnd,
    owned: step.owned,
    affectedOwned,
    effectiveVoiceEndByClip: step.effectiveVoiceEndByClip,
  });
}

function planTrackClipStep(
  state: SharedPlanState,
  voiceHoldbackByTrack: Map<string, number>,
  ctx: {
    track: readonly TimelineClip[];
    structure: TrackStructure;
    index: number;
    main: TimelineClip;
    previousRange: TickRange | undefined;
    earlierEndTick: number;
  },
): TickRange {
  const { structure, index, main, previousRange, earlierEndTick } = ctx;
  const oldStartTick = main.range.startTick;
  const oldDuration = structure.oldDurations[index] ?? main.range.endTick - oldStartTick;
  const offset = structure.offsets[index] ?? 0;
  const overlappingTransition = structure.incomingTransitions[index];
  const inOverlap = overlappingTransition ? -offset : 0;
  const outOverlap = structure.incomingTransitions[index + 1]
    ? -(structure.offsets[index + 1] ?? 0)
    : 0;
  const minStart = state.allowShrink
    ? (structure.effectiveMinStarts[index] ?? oldStartTick)
    : oldStartTick;
  const startTick =
    index === 0 ? oldStartTick : Math.max(minStart, (previousRange?.endTick ?? 0) + offset);
  const owned = state.ownedVoicesByMain.get(main.clipId) ?? [];
  const effectiveVoiceEndByClip = applyOwnedVoiceHoldbacks(
    owned,
    { oldStartTick, startTick },
    voiceHoldbackByTrack,
    state.voiceTargetStarts,
  );
  const endTick = computeClipTargetEnd(state, voiceHoldbackByTrack, {
    track: ctx.track,
    structure,
    index,
    main,
    startTick,
    oldDuration,
    inOverlap,
    outOverlap,
    owned,
    effectiveVoiceEndByClip,
  });
  if (!Number.isSafeInteger(endTick)) throw new Error(`主画顺延超出刻度范围 ${main.clipId}`);
  const nextRange = { startTick, endTick };
  assertTransitionOverlapPreserved(overlappingTransition, previousRange, nextRange, {
    inOverlap,
    earlierEndTick,
  });
  if (overlappingTransition && previousRange) {
    state.transitionOverlaps.set(main.clipId, {
      fromClipId: overlappingTransition.fromClipId,
      ticks: inOverlap,
    });
  }
  state.placements.push({ clipId: main.clipId, trackId: main.trackId, range: nextRange });
  return nextRange;
}

function planSingleMainTrack(track: readonly TimelineClip[], state: SharedPlanState): void {
  if (!trackHasSyncTrigger(track, state.ownedVoicesByMain, state.allowShrink)) return;
  const structure = analyzeTrackStructure(
    track,
    state.workBefore,
    state.ownedVoicesByMain,
    state.allowShrink,
  );
  const voiceHoldbackByTrack = new Map<string, number>();
  let previousRange: TickRange | undefined;
  let earlierEndTick = 0;

  for (let index = 0; index < track.length; index++) {
    const main = track[index];
    if (!main) continue;
    const nextRange = planTrackClipStep(state, voiceHoldbackByTrack, {
      track,
      structure,
      index,
      main,
      previousRange,
      earlierEndTick,
    });
    earlierEndTick = previousRange?.endTick ?? 0;
    previousRange = nextRange;
  }
}

/**
 * 规划每条受影响主画轨的最终起止区间，并在主画被最小时长钳位时同步计算后续旁白的回退目标：
 * - 变长时延展覆盖新句尾并顺延后续镜头；
 * - 变短且允许收缩时，保留原句尾留白与安全最小时长并前移收拢后续镜头；
 * - 若主画因最小时长安全边界被钳位，差值保留为该镜头内的尾部停顿，同时把后续旁白回退至与后续主画起点保持原相对关系，防止后续整片永久错位；
 * - 始终保留相邻间距与既有转场重叠量。
 */
export function planMainRanges(input: PlanMainRangesInput): PlannedMainRanges {
  const state: SharedPlanState = {
    workBefore: input.workBefore,
    allowShrink: input.allowShrink,
    clipsById: new Map(
      input.workBefore.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
    ),
    cueFloors: referencedCueFloorByClip(input.workBefore),
    opaquePrincipleIntervals: input.allowShrink
      ? collectOpaquePrincipleOverlayIntervals(input.workBefore, input.beforeClips)
      : [],
    ownedVoicesByMain: input.ownedVoicesByMain,
    placements: [],
    transitionOverlaps: new Map(),
    clampedMainClips: [],
    occlusionRelaxedMainClipIds: [],
    voiceTargetStarts: new Map(),
    clampEventsByVoiceTrack: new Map(),
  };

  for (const track of input.mainTracks) planSingleMainTrack(track, state);
  rollbackUnownedVoices(
    input.unownedVoices,
    state.clampEventsByVoiceTrack,
    state.voiceTargetStarts,
  );
  enforceMonotonicVoiceStarts(input.allVoicesByTrack, state.voiceTargetStarts);

  return {
    placements: state.placements,
    transitionOverlaps: state.transitionOverlaps,
    clampedMainClips: state.clampedMainClips,
    occlusionRelaxedMainClipIds: state.occlusionRelaxedMainClipIds,
    voiceMoves: [...state.voiceTargetStarts.values()],
  };
}
