import type { Clip, TickRange, WorkDocument } from '@linetest/contracts';
import type { MainPlacement, TimelineClip } from './narration-follow-sync.js';
import { isRangeCoveredByIntervals, minSafeMainDuration } from './visual-sync-bounds.js';
import {
  ticksToSeconds,
  type ClampEvent,
  type ClampedMainClip,
  type OwnedVoice,
  type TransitionOverlap,
  type VoiceMove,
  type VoicePair,
} from './visual-sync-types.js';

export interface SharedPlanState {
  workBefore: WorkDocument;
  allowShrink: boolean;
  clipsById: ReadonlyMap<string, Clip>;
  cueFloors: ReadonlyMap<string, number>;
  opaquePrincipleIntervals: readonly TickRange[];
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>;
  placements: MainPlacement[];
  transitionOverlaps: Map<string, TransitionOverlap>;
  clampedMainClips: ClampedMainClip[];
  occlusionRelaxedMainClipIds: string[];
  voiceTargetStarts: Map<string, VoiceMove>;
  clampEventsByVoiceTrack: Map<string, ClampEvent[]>;
}

export interface ShrinkStepContext {
  main: TimelineClip;
  startTick: number;
  baseEnd: number;
  oldDuration: number;
  inOverlap: number;
  outOverlap: number;
  nextFloorEnd: number;
  owned: readonly OwnedVoice[];
  affectedOwned: readonly OwnedVoice[];
  effectiveVoiceEndByClip: ReadonlyMap<string, number>;
}

/** 将前序主画因钳位产生的回退量应用到本镜头的归属旁白，保证主画起点与首条旁白的原相对关系不变。 */
export function applyOwnedVoiceHoldbacks(
  owned: readonly OwnedVoice[],
  bounds: { oldStartTick: number; startTick: number },
  voiceHoldbackByTrack: ReadonlyMap<string, number>,
  voiceTargetStarts: Map<string, VoiceMove>,
): Map<string, number> {
  const effectiveVoiceEndByClip = new Map<string, number>();
  const ownedByVoiceTrack = new Map<string, OwnedVoice[]>();
  for (const entry of owned) {
    const list = ownedByVoiceTrack.get(entry.after.trackId);
    if (list) list.push(entry);
    else ownedByVoiceTrack.set(entry.after.trackId, [entry]);
  }
  for (const [vTrackId, entries] of ownedByVoiceTrack) {
    entries.sort((a, b) => a.before.range.startTick - b.before.range.startTick);
    const holdback = voiceHoldbackByTrack.get(vTrackId) ?? 0;
    const first = entries[0];
    let appliedShift = 0;
    if (holdback > 0 && first) {
      const desiredFirstStart = Math.max(
        0,
        bounds.startTick + (first.before.range.startTick - bounds.oldStartTick),
      );
      appliedShift = Math.min(
        holdback,
        Math.max(0, desiredFirstStart - first.after.range.startTick),
      );
    }
    for (const entry of entries) {
      effectiveVoiceEndByClip.set(entry.after.clipId, entry.after.range.endTick + appliedShift);
      if (appliedShift <= 0) continue;
      voiceTargetStarts.set(entry.after.clipId, {
        clipId: entry.after.clipId,
        trackId: vTrackId,
        startTick: entry.after.range.startTick + appliedShift,
      });
    }
  }
  return effectiveVoiceEndByClip;
}

function recordClampHoldback(
  state: SharedPlanState,
  voiceHoldbackByTrack: Map<string, number>,
  detail: {
    owned: readonly OwnedVoice[];
    affectedOwned: readonly OwnedVoice[];
    effectiveVoiceEndByClip: ReadonlyMap<string, number>;
    clampDelta: number;
  },
): void {
  // 只把差值累加到驱动本次收缩的人声轨，使后续旁白只能前移主画实际收缩的量。
  const shrunkTracks = new Set<string>();
  for (const entry of detail.affectedOwned) {
    const end = detail.effectiveVoiceEndByClip.get(entry.after.clipId) ?? entry.after.range.endTick;
    if (end < entry.before.range.endTick) shrunkTracks.add(entry.after.trackId);
  }
  if (shrunkTracks.size === 0) {
    for (const entry of detail.affectedOwned) shrunkTracks.add(entry.after.trackId);
  }
  for (const vTrackId of shrunkTracks) {
    voiceHoldbackByTrack.set(
      vTrackId,
      (voiceHoldbackByTrack.get(vTrackId) ?? 0) + detail.clampDelta,
    );
    const maxBeforeStart = Math.max(
      ...detail.owned
        .filter((entry) => entry.after.trackId === vTrackId)
        .map((entry) => entry.before.range.startTick),
    );
    const events = state.clampEventsByVoiceTrack.get(vTrackId);
    const event = { afterBeforeStartTick: maxBeforeStart, deltaTicks: detail.clampDelta };
    if (events) events.push(event);
    else state.clampEventsByVoiceTrack.set(vTrackId, [event]);
  }
}

/** 计算变短主画受最小时长、遮挡放开与后续下限共同约束后的最终尾点，并记录钳位回退。 */
export function resolveShrunkMainEnd(
  state: SharedPlanState,
  voiceHoldbackByTrack: Map<string, number>,
  step: ShrinkStepContext,
): number {
  const effectiveEnd = (entry: OwnedVoice) =>
    step.effectiveVoiceEndByClip.get(entry.after.clipId) ?? entry.after.range.endTick;
  const origMaxVoiceEnd = Math.max(...step.owned.map(({ before }) => before.range.endTick));
  const afterMaxVoiceEnd = Math.max(...step.owned.map(effectiveEnd));
  const desiredEnd = afterMaxVoiceEnd + Math.max(0, step.main.range.endTick - origMaxVoiceEnd);
  if (desiredEnd >= step.baseEnd) return step.baseEnd;

  const mainClip = state.clipsById.get(step.main.clipId);
  const cueFloor = state.cueFloors.get(step.main.clipId) ?? 0;
  // 变更前被叠加轨满幅不透明原理模板完全遮挡的主画画面不可见，放开动画时长下限但仍守护结构下限。
  const isOccluded = isRangeCoveredByIntervals(step.main.range, state.opaquePrincipleIntervals);
  const baseMinInput = {
    clip: mainClip,
    oldDuration: step.oldDuration,
    inOverlap: step.inOverlap,
    outOverlap: step.outOverlap,
    work: state.workBefore,
    cueFloor,
  };
  const minSafe = minSafeMainDuration({ ...baseMinInput, ignoreAnimationFloor: isOccluded });
  const unclampedEnd = Math.min(
    step.baseEnd,
    Math.max(afterMaxVoiceEnd, desiredEnd, step.nextFloorEnd),
  );
  const endTick = Math.min(step.baseEnd, Math.max(step.startTick + minSafe.ticks, unclampedEnd));

  if (isOccluded) {
    const withAnim = minSafeMainDuration({ ...baseMinInput, ignoreAnimationFloor: false });
    const endWithAnim = Math.min(
      step.baseEnd,
      Math.max(step.startTick + withAnim.ticks, unclampedEnd),
    );
    // 仅当放开动画下限确实让该主画比原先多收缩了时，才列入 occlusionRelaxedMainClipIds。
    if (endTick < endWithAnim) state.occlusionRelaxedMainClipIds.push(step.main.clipId);
  }

  const clampDelta = endTick - unclampedEnd;
  if (clampDelta > 0) {
    state.clampedMainClips.push({
      clipId: step.main.clipId,
      title: mainClip?.title ?? '',
      requestedTicks: step.baseEnd - unclampedEnd,
      appliedTicks: step.baseEnd - endTick,
      unappliedSeconds: ticksToSeconds(clampDelta),
      reason: minSafe.reason,
    });
    recordClampHoldback(state, voiceHoldbackByTrack, {
      owned: step.owned,
      affectedOwned: step.affectedOwned,
      effectiveVoiceEndByClip: step.effectiveVoiceEndByClip,
      clampDelta,
    });
  }
  return endTick;
}

/** 主画区间外的未归属旁白（如片尾或幕间旁白）若曾因 ripple 前移，同样按前序钳位量回退。 */
export function rollbackUnownedVoices(
  unownedVoices: readonly VoicePair[],
  clampEventsByVoiceTrack: ReadonlyMap<string, ClampEvent[]>,
  voiceTargetStarts: Map<string, VoiceMove>,
): void {
  for (const { before, after } of unownedVoices) {
    const events = clampEventsByVoiceTrack.get(after.trackId);
    if (!events?.length) continue;
    const totalDelta = events.reduce(
      (sum, event) =>
        event.afterBeforeStartTick < before.range.startTick ? sum + event.deltaTicks : sum,
      0,
    );
    if (totalDelta <= 0 || after.range.startTick >= before.range.startTick) continue;
    const shift = Math.min(totalDelta, before.range.startTick - after.range.startTick);
    if (shift <= 0) continue;
    voiceTargetStarts.set(after.clipId, {
      clipId: after.clipId,
      trackId: after.trackId,
      startTick: after.range.startTick + shift,
    });
  }
}

/** 保障同轨人声回退后仍严格单调无重叠。 */
export function enforceMonotonicVoiceStarts(
  allVoicesByTrack: ReadonlyMap<string, readonly VoicePair[]>,
  voiceTargetStarts: Map<string, VoiceMove>,
): void {
  for (const [vTrackId, entries] of allVoicesByTrack) {
    if (!entries.some(({ after }) => voiceTargetStarts.has(after.clipId))) continue;
    const ordered = [...entries].sort((a, b) => a.after.range.startTick - b.after.range.startTick);
    let prevEnd = 0;
    for (const { after } of ordered) {
      const currentStart = voiceTargetStarts.get(after.clipId)?.startTick ?? after.range.startTick;
      const safeStart = Math.max(currentStart, prevEnd);
      if (safeStart !== after.range.startTick) {
        voiceTargetStarts.set(after.clipId, {
          clipId: after.clipId,
          trackId: vTrackId,
          startTick: safeStart,
        });
      }
      prevEnd = safeStart + (after.range.endTick - after.range.startTick);
    }
  }
}
