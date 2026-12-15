import {
  ProposedCommandSchema,
  type ProposedCommand,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';
import { applyCommandToCopy } from '../commands/command-draft.js';
import { commandLockConflicts } from '../commands/command-locks.js';
import { resolveClipRanges, resolveTimeline } from '../timeline/timeline-resolver.js';
import type { AudioFollowEdit } from './narration-follow-audio.js';
import {
  overlapTicks,
  type MainPlacement,
  type OverlayFollowEdit,
  type TimelineClip,
} from './narration-follow-sync.js';
import { buildBeatsNeedRealignDetails } from './visual-sync-bounds.js';
import type {
  OwnedVoice,
  TransitionOverlap,
  VisualSyncApplyContext,
  VisualSyncPlan,
  VoiceMove,
} from './visual-sync-types.js';

interface PlannedMove {
  clipId: string;
  trackId: string;
  offsetTicks: number;
  currentStart: number;
}

interface SyncExecutionState {
  draft: WorkDocument;
  current: ReturnType<typeof resolveClipRanges>;
  nonOverlapTracks: readonly TimelineClip[][];
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>;
  commands: ProposedCommand[];
  blockedByLockedClipIds: string[];
}

function planTrackMoves(
  work: WorkDocument,
  mainPlacements: readonly MainPlacement[],
  voiceMoves: readonly VoiceMove[],
  current: ReturnType<typeof resolveClipRanges>,
): PlannedMove[] {
  const targetStarts = new Map<string, number>();
  const trackByClip = new Map<string, string>();
  for (const { clipId, trackId, range } of mainPlacements) {
    targetStarts.set(clipId, range.startTick);
    trackByClip.set(clipId, trackId);
  }
  for (const { clipId, trackId, startTick } of voiceMoves) {
    targetStarts.set(clipId, startTick);
    trackByClip.set(clipId, trackId);
  }

  const anchors = new Map(
    work.tracks.flatMap(({ clips }) => clips.map(({ id, anchor }) => [id, anchor?.targetClipId])),
  );
  const shifts = new Map<string, number>();
  const offsets = new Map<string, number>();
  // 解析区间已按挂靠先后排列。只写入扣除继承位移后的差值，避免同一次排时叠加两次。
  for (const [clipId, range] of current.ranges) {
    const parentId = anchors.get(clipId);
    const inherited = parentId && !current.invalid.has(clipId) ? (shifts.get(parentId) ?? 0) : 0;
    const target = targetStarts.get(clipId);
    const shift = target === undefined ? inherited : target - range.startTick;
    shifts.set(clipId, shift);
    if (shift !== inherited) offsets.set(clipId, shift - inherited);
  }

  // 右移优先从右往左腾空，左移优先从左往右收拢，降低冲突重试并保持命令顺序稳定。
  const rightMoves: PlannedMove[] = [];
  const leftMoves: PlannedMove[] = [];
  for (const [clipId, offsetTicks] of offsets) {
    const trackId = trackByClip.get(clipId);
    if (!trackId) continue;
    const currentStart = current.ranges.get(clipId)?.startTick ?? 0;
    if (offsetTicks > 0) rightMoves.push({ clipId, trackId, offsetTicks, currentStart });
    else if (offsetTicks < 0) leftMoves.push({ clipId, trackId, offsetTicks, currentStart });
  }
  rightMoves.sort((a, b) => b.currentStart - a.currentStart);
  leftMoves.sort((a, b) => a.currentStart - b.currentStart);
  return [...rightMoves, ...leftMoves];
}

function addsTrackOverlap(
  tracks: readonly TimelineClip[][],
  current: ReadonlyMap<string, TickRange>,
  next: ReadonlyMap<string, TickRange>,
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>,
): boolean {
  return tracks.some((track) =>
    track.some(({ clipId }) => {
      const before = current.get(clipId);
      const after = next.get(clipId);
      if (before?.startTick === after?.startTick && before?.endTick === after?.endTick)
        return false;
      // 分步移动可能先拉开转场；之后只允许恢复原先规划的重叠量。
      return track.some(({ clipId: otherId }) => {
        if (otherId === clipId) return false;
        const intoClip = transitionOverlaps.get(clipId);
        const intoOther = transitionOverlaps.get(otherId);
        const allowed = intoClip?.fromClipId === otherId ? intoClip.ticks : 0;
        const reverseAllowed = intoOther?.fromClipId === clipId ? intoOther.ticks : 0;
        return (
          overlapTicks(after, next.get(otherId)) >
          Math.max(overlapTicks(before, current.get(otherId)), allowed, reverseAllowed)
        );
      });
    }),
  );
}

function tryApplyCommand(state: SyncExecutionState, command: ProposedCommand): boolean {
  const checked = ProposedCommandSchema.parse(command);
  const next = applyCommandToCopy(state.draft, checked) as WorkDocument;
  const resolved = resolveClipRanges(next);
  if (
    addsTrackOverlap(
      state.nonOverlapTracks,
      state.current.ranges,
      resolved.ranges,
      state.transitionOverlaps,
    )
  ) {
    return false;
  }
  const locks = commandLockConflicts(state.draft, checked, next);
  // 连带移动其他轨道的定稿元素也撤回整组提案。
  if (locks.length) {
    state.blockedByLockedClipIds.push(...new Set(locks.map(({ clipId }) => clipId)));
    return true;
  }
  if ([...resolved.invalid].some((id) => !state.current.invalid.has(id))) return false;
  state.commands.push(checked);
  state.draft = next;
  state.current = resolved;
  return true;
}

/** 第一阶段：先原地缩短变短的主画片段，腾出右侧空间供后续片段左移且不引发重叠。 */
function runShrinkPhase(
  state: SyncExecutionState,
  placements: readonly MainPlacement[],
  shrunkMainClipIds: string[],
): boolean {
  for (const { clipId, range } of placements) {
    const actual = state.current.ranges.get(clipId);
    if (!actual) throw new Error(`缺少待同步的主画片段 ${clipId}`);
    const targetDuration = range.endTick - range.startTick;
    if (targetDuration >= actual.endTick - actual.startTick) continue;
    const shrunkRange = { startTick: actual.startTick, endTick: actual.startTick + targetDuration };
    if (!tryApplyCommand(state, { type: 'trim_clip', clipId, range: shrunkRange })) {
      throw new Error(`缩短主画会引起重叠或使挂靠失效 ${clipId}`);
    }
    if (state.blockedByLockedClipIds.length) return false;
    shrunkMainClipIds.push(clipId);
  }
  return true;
}

/** 第二阶段：联合移动主画片段与因钳位需要回退的旁白片段，统一按挂靠拓扑扣除继承位移。 */
function runMovePhase(
  state: SyncExecutionState,
  placements: readonly MainPlacement[],
  voiceMoves: readonly VoiceMove[],
): boolean {
  const moves = planTrackMoves(state.draft, placements, voiceMoves, state.current);
  while (moves.length) {
    const moved = moves.findIndex(({ clipId, trackId, offsetTicks }) => {
      const range = state.current.ranges.get(clipId);
      if (!range) throw new Error(`缺少待同步的片段 ${clipId}`);
      const startTick = range.startTick + offsetTicks;
      if (startTick < 0 || !Number.isSafeInteger(range.endTick + offsetTicks)) return false;
      return tryApplyCommand(state, { type: 'move_clip', clipId, trackId, startTick });
    });
    if (state.blockedByLockedClipIds.length) return false;
    if (moved === -1) throw new Error('主画顺延无法在保留挂靠的同时避开重叠');
    moves.splice(moved, 1);
  }
  return true;
}

/** 第三阶段：在已腾空的新位置上延长变长的主画片段。 */
function runExtendPhase(
  state: SyncExecutionState,
  placements: readonly MainPlacement[],
  extendedMainClipIds: string[],
): boolean {
  for (const { clipId, range } of placements) {
    const actual = state.current.ranges.get(clipId);
    if (actual?.startTick !== range.startTick || actual.endTick > range.endTick) {
      throw new Error(`无法保留主画片段的计划入点或时长 ${clipId}`);
    }
    if (actual.endTick === range.endTick) continue;
    if (!tryApplyCommand(state, { type: 'trim_clip', clipId, range })) {
      throw new Error(`延长主画会引起重叠或使挂靠失效 ${clipId}`);
    }
    if (state.blockedByLockedClipIds.length) return false;
    extendedMainClipIds.push(clipId);
  }
  return true;
}

/** 第四阶段：同步叠加轨（先 move_clip 平移入点保留局部坐标，再按需 trim_clip 调整尾点）。 */
function runOverlayPhase(
  state: SyncExecutionState,
  overlayEdits: readonly OverlayFollowEdit[],
): boolean {
  for (const { clipId, trackId, newRange } of overlayEdits) {
    const actual = state.current.ranges.get(clipId);
    if (!actual) continue;
    if (actual.startTick !== newRange.startTick) {
      if (
        !tryApplyCommand(state, {
          type: 'move_clip',
          clipId,
          trackId,
          startTick: newRange.startTick,
        })
      ) {
        throw new Error(`主画同步无法跟随移动叠加轨片段 ${clipId}`);
      }
      if (state.blockedByLockedClipIds.length) return false;
    }
    const afterMove = state.current.ranges.get(clipId);
    if (afterMove && afterMove.endTick !== newRange.endTick) {
      if (!tryApplyCommand(state, { type: 'trim_clip', clipId, range: newRange })) {
        throw new Error(`主画同步无法调整叠加轨片段时长 ${clipId}`);
      }
      if (state.blockedByLockedClipIds.length) return false;
    }
  }
  return true;
}

/** 第五阶段：同步音频轨（点状音效跟随平移；铺满全片底乐先保尾部淡出窗再裁至新片尾）。 */
function runAudioPhase(state: SyncExecutionState, audioEdits: readonly AudioFollowEdit[]): boolean {
  for (const { clipId, trackId, newRange, tailFadeUpdates } of audioEdits) {
    const actual = state.current.ranges.get(clipId);
    if (!actual) continue;
    for (const effect of tailFadeUpdates) {
      if (!tryApplyCommand(state, { type: 'update_effect', clipId, effect })) {
        throw new Error(`主画同步无法保留底乐淡出效果 ${clipId}`);
      }
      if (state.blockedByLockedClipIds.length) return false;
    }
    if (actual.startTick !== newRange.startTick) {
      if (
        !tryApplyCommand(state, {
          type: 'move_clip',
          clipId,
          trackId,
          startTick: newRange.startTick,
        })
      ) {
        throw new Error(`主画同步无法跟随移动音频片段 ${clipId}`);
      }
      if (state.blockedByLockedClipIds.length) return false;
    }
    const afterMove = state.current.ranges.get(clipId);
    if (afterMove && afterMove.endTick !== newRange.endTick) {
      if (!tryApplyCommand(state, { type: 'trim_clip', clipId, range: newRange })) {
        throw new Error(`主画同步无法裁切音频片段至新片尾 ${clipId}`);
      }
      if (state.blockedByLockedClipIds.length) return false;
    }
  }
  return true;
}

function verifyFinalSyncRanges(
  finalRanges: ReadonlyMap<string, TickRange>,
  placements: readonly MainPlacement[],
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
): void {
  for (const { clipId, range } of placements) {
    const final = finalRanges.get(clipId);
    if (final?.startTick !== range.startTick || final.endTick !== range.endTick) {
      throw new Error(`主画同步结果偏离计划区间 ${clipId}`);
    }
    for (const { after, isAffected } of ownedVoicesByMain.get(clipId) ?? []) {
      if (!isAffected) continue;
      if ((finalRanges.get(after.clipId)?.endTick ?? after.range.endTick) > final.endTick) {
        throw new Error(`主画顺延导致挂靠的旁白超出镜头尾点 ${after.clipId}`);
      }
    }
  }
}

function abortedPlan(blockedByLockedClipIds: string[]): VisualSyncPlan {
  return {
    commands: [],
    blockedByLockedClipIds,
    extendedMainClipIds: [],
    shrunkMainClipIds: [],
    clampedMainClips: [],
    beatsNeedRealign: [],
    beatsNeedRealignDetails: [],
    occlusionRelaxedMainClipIds: [],
  };
}

/** 按五阶段顺序在草稿上落位主画、回退旁白、叠加轨和音频轨，并校验最终不变量。 */
export function applyVisualSyncPlan(
  work: WorkDocument,
  ctx: VisualSyncApplyContext,
): VisualSyncPlan {
  const extendedMainClipIds: string[] = [];
  const shrunkMainClipIds: string[] = [];
  const result: VisualSyncPlan = {
    commands: [],
    blockedByLockedClipIds: [],
    extendedMainClipIds,
    shrunkMainClipIds,
    clampedMainClips: [...ctx.clampedMainClips],
    beatsNeedRealign: [...ctx.beatsNeedRealign],
    beatsNeedRealignDetails: [],
    occlusionRelaxedMainClipIds: [...ctx.occlusionRelaxedMainClipIds],
  };
  if (!ctx.placements.length) return result;

  const state: SyncExecutionState = {
    draft: work,
    current: resolveClipRanges(work),
    nonOverlapTracks: [...ctx.mainTracks, ...ctx.voiceTracks],
    transitionOverlaps: ctx.transitionOverlaps,
    commands: result.commands,
    blockedByLockedClipIds: result.blockedByLockedClipIds,
  };

  if (
    !runShrinkPhase(state, ctx.placements, shrunkMainClipIds) ||
    !runMovePhase(state, ctx.placements, ctx.voiceMoves) ||
    !runExtendPhase(state, ctx.placements, extendedMainClipIds) ||
    !runOverlayPhase(state, ctx.overlayEdits) ||
    !runAudioPhase(state, ctx.audioEdits)
  ) {
    return abortedPlan(state.blockedByLockedClipIds);
  }

  const finalRanges = new Map(
    resolveTimeline(state.draft).clips.map(({ clipId, range }) => [clipId, range]),
  );
  verifyFinalSyncRanges(finalRanges, ctx.placements, ctx.ownedVoicesByMain);
  result.beatsNeedRealignDetails = buildBeatsNeedRealignDetails(
    state.draft,
    finalRanges,
    ctx.beatsNeedRealign,
  );
  return result;
}
