import { isDeepStrictEqual as equal } from 'node:util';
import {
  clipVariableReferences,
  type Clip,
  type ModificationCard,
  type RationalFps,
  type ResolvedTimeline,
  type Track,
  type TransitionSpec,
  type WorkDocument,
} from '@linetest/contracts';
import {
  frameToTickRange,
  resolveTimeline,
  secToTicks,
  tickRangeToFrameBounds,
  ticksToSec,
} from '@linetest/core';
import type { WorkEditor } from '../editor/work-editor.js';
import { sessionCards, type ProposalBase } from './card-plans.js';

interface FrameSpan {
  startFrame: number;
  endFrame: number;
}

interface ClipSnapshot {
  readonly clip: Clip;
  readonly track: Track;
  readonly resolved: ResolvedTimeline['clips'][number];
  readonly signature: {
    readonly trackId: string;
    readonly trackKind: Track['kind'];
    readonly muted: boolean;
    readonly solo: boolean;
    readonly gainDb: number;
    readonly startTick: number;
    readonly endTick: number;
    readonly activeTakeId: string;
    readonly activePayload: Clip['takes'][number]['payload'] | undefined;
    readonly transform: Clip['transform'];
    readonly aspectOverrides: Clip['aspectOverrides'];
    readonly effects: Clip['effects'];
  };
}

function hasGlobalRenderChange(before: WorkDocument, after: WorkDocument): boolean {
  return (
    !equal(before.aspectRatio, after.aspectRatio) ||
    !equal(before.fps, after.fps) ||
    !equal(before.visualTheme, after.visualTheme) ||
    !equal(before.audioMix, after.audioMix)
  );
}

function indexClips(work: WorkDocument, timeline: ResolvedTimeline) {
  const resolvedById = new Map(timeline.clips.map((entry) => [entry.clipId, entry]));
  const snapshots = new Map<string, ClipSnapshot>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const resolved = resolvedById.get(clip.id);
      if (!resolved) continue;
      const activeTake = clip.takes.find((take) => take.id === clip.activeTakeId);
      snapshots.set(clip.id, {
        clip,
        track,
        resolved,
        signature: {
          trackId: track.id,
          trackKind: track.kind,
          muted: Boolean(track.muted),
          solo: Boolean(track.solo),
          gainDb: track.gainDb ?? 0,
          startTick: resolved.range.startTick,
          endTick: resolved.range.endTick,
          activeTakeId: clip.activeTakeId,
          activePayload: activeTake?.payload,
          transform: clip.transform,
          aspectOverrides: clip.aspectOverrides,
          effects: clip.effects,
        },
      });
    }
  }
  return snapshots;
}

function reorderedIds(before: readonly { id: string }[], after: readonly { id: string }[]) {
  const oldSet = new Set(before.map((item) => item.id));
  const nextSet = new Set(after.map((item) => item.id));
  const retained = before.filter((item) => nextSet.has(item.id));
  const changed = new Set<string>();
  after
    .filter((item) => oldSet.has(item.id))
    .forEach(({ id }, index) => {
      if (retained[index]?.id !== id) changed.add(id);
    });
  return changed;
}

function changedVariableIds(before: WorkDocument, after: WorkDocument) {
  const oldMap = new Map((before.variables ?? []).map((item) => [item.id, item]));
  const nextMap = new Map((after.variables ?? []).map((item) => [item.id, item]));
  const ids = new Set<string>();
  for (const id of new Set([...oldMap.keys(), ...nextMap.keys()])) {
    if (!equal(oldMap.get(id), nextMap.get(id))) ids.add(id);
  }
  return ids;
}

function usesChangedVariable(clip: Clip, changedVars: ReadonlySet<string>): boolean {
  if (!changedVars.size) return false;
  for (const ref of clipVariableReferences(clip)) {
    if (ref.takeId === clip.activeTakeId && changedVars.has(ref.id)) return true;
  }
  return false;
}

function pushClampedSpan(spans: FrameSpan[], start: number, end: number, total: number) {
  const s = Math.max(0, Math.min(total, start));
  const e = Math.max(0, Math.min(total, end));
  if (s < e) spans.push({ startFrame: s, endFrame: e });
}

function pushRemovedOrOldSpan(
  spans: FrameSpan[],
  start: number,
  end: number,
  limits: { total: number; pad: number },
) {
  if (start < limits.total) {
    pushClampedSpan(spans, start, end, limits.total);
    return;
  }
  // 片段从新时间轴尾部被裁掉时，保留新片尾一小段衔接窗，确保复查能核对新的收尾切点。
  pushClampedSpan(spans, Math.max(0, limits.total - limits.pad), limits.total, limits.total);
}

function collectClipSpans(
  before: WorkDocument,
  after: WorkDocument,
  maps: {
    beforeClips: ReadonlyMap<string, ClipSnapshot>;
    afterClips: ReadonlyMap<string, ClipSnapshot>;
  },
  limits: { total: number; pad: number },
): FrameSpan[] {
  const spans: FrameSpan[] = [];
  const reorderedTracks = reorderedIds(before.tracks, after.tracks);
  const changedVars = changedVariableIds(before, after);
  const reorderedTrackClips = new Set<string>();
  for (const track of after.tracks) {
    const prevTrack = before.tracks.find((item) => item.id === track.id);
    if (!prevTrack) continue;
    for (const id of reorderedIds(prevTrack.clips, track.clips)) reorderedTrackClips.add(id);
  }
  for (const [id, next] of maps.afterClips) {
    const prev = maps.beforeClips.get(id);
    const changed =
      !prev ||
      reorderedTracks.has(next.track.id) ||
      reorderedTrackClips.has(id) ||
      !equal(prev.signature, next.signature) ||
      usesChangedVariable(next.clip, changedVars);
    if (!changed) continue;
    pushClampedSpan(spans, next.resolved.startFrame, next.resolved.endFrame, limits.total);
    if (
      prev &&
      (prev.resolved.startFrame !== next.resolved.startFrame ||
        prev.resolved.endFrame !== next.resolved.endFrame)
    ) {
      pushRemovedOrOldSpan(spans, prev.resolved.startFrame, prev.resolved.endFrame, limits);
    }
  }
  for (const [id, prev] of maps.beforeClips) {
    if (!maps.afterClips.has(id)) {
      pushRemovedOrOldSpan(spans, prev.resolved.startFrame, prev.resolved.endFrame, limits);
    }
  }
  return spans;
}

function transitionSpan(
  transition: TransitionSpec,
  clips: ReadonlyMap<string, ClipSnapshot>,
  fallbackClips: ReadonlyMap<string, ClipSnapshot>,
  fps: RationalFps,
): FrameSpan | undefined {
  const from = clips.get(transition.fromClipId) ?? fallbackClips.get(transition.fromClipId);
  const to = clips.get(transition.toClipId) ?? fallbackClips.get(transition.toClipId);
  if (!from || !to) return undefined;
  const seamStart = Math.min(from.resolved.range.endTick, to.resolved.range.startTick);
  const seamEnd = Math.max(from.resolved.range.endTick, to.resolved.range.startTick);
  const startTick = Math.max(from.resolved.range.startTick, seamStart - transition.durationTicks);
  const endTick = Math.min(to.resolved.range.endTick, seamEnd + transition.durationTicks);
  if (startTick >= endTick) return undefined;
  return tickRangeToFrameBounds({ startTick, endTick }, fps);
}

function collectTransitionSpans(
  before: WorkDocument,
  after: WorkDocument,
  maps: {
    beforeClips: ReadonlyMap<string, ClipSnapshot>;
    afterClips: ReadonlyMap<string, ClipSnapshot>;
  },
  total: number,
): FrameSpan[] {
  const spans: FrameSpan[] = [];
  const oldMap = new Map(before.transitions.map((t) => [t.id, t]));
  const nextMap = new Map(after.transitions.map((t) => [t.id, t]));
  for (const id of new Set([...oldMap.keys(), ...nextMap.keys()])) {
    const prev = oldMap.get(id);
    const next = nextMap.get(id);
    if (equal(prev, next)) continue;
    const target = next ?? prev;
    if (!target) continue;
    const span = transitionSpan(target, maps.afterClips, maps.beforeClips, after.fps);
    if (span) pushClampedSpan(spans, span.startFrame, span.endFrame, total);
  }
  return spans;
}

function mergeFrameSpans(spans: readonly FrameSpan[], mergeGapFrames: number): FrameSpan[] {
  if (!spans.length) return [];
  const sorted = [...spans].sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);
  const merged: FrameSpan[] = [];
  for (const span of sorted) {
    const last = merged.at(-1);
    if (last && span.startFrame <= last.endFrame + mergeGapFrames) {
      last.endFrame = Math.max(last.endFrame, span.endFrame);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/** 保持输出秒数在任意有理帧率下回算帧号完全不变，绝不产生会被 recheckWindow 拒收的越界或空帧区间。 */
function frameSpanToRecheckSec(span: FrameSpan, fps: RationalFps): [number, number] {
  const startTick = frameToTickRange(span.startFrame, fps).startTick;
  const endTick = frameToTickRange(span.endFrame - 1, fps).endTick;
  const rawStart = ticksToSec(startTick);
  const rawEnd = ticksToSec(endTick);
  const roundedStart = Number(rawStart.toFixed(3));
  const roundedEnd = Number(rawEnd.toFixed(3));
  if (roundedStart < roundedEnd) {
    const check = tickRangeToFrameBounds(
      { startTick: secToTicks(roundedStart), endTick: secToTicks(roundedEnd) },
      fps,
    );
    if (check.startFrame === span.startFrame && check.endFrame === span.endFrame) {
      return [roundedStart, roundedEnd];
    }
  }
  return [rawStart, rawEnd];
}

/**
 * 对比修改卡应用前后的解析时间轴，算出受影响的新版作品时段（秒）。
 * 全局画幅、视觉主题、帧率或全局混音变更时返回 undefined，提示主导演扩大复查范围而非窄窗口复查。
 */
export function diffChangedRangesSec(
  before: WorkDocument,
  after: WorkDocument,
): [number, number][] | undefined {
  if (hasGlobalRenderChange(before, after)) return undefined;
  const beforeTimeline = resolveTimeline(before);
  const afterTimeline = resolveTimeline(after);
  const total = afterTimeline.clips.reduce((max, clip) => Math.max(max, clip.endFrame), 0);
  if (total <= 0) return undefined;
  const pad = Math.max(1, Math.ceil(after.fps.numerator / (4 * after.fps.denominator)));
  const maps = {
    beforeClips: indexClips(before, beforeTimeline),
    afterClips: indexClips(after, afterTimeline),
  };
  const spans = [
    ...collectClipSpans(before, after, maps, { total, pad }),
    ...collectTransitionSpans(before, after, maps, total),
  ];
  const merged = mergeFrameSpans(spans, pad * 2);
  return merged.length ? merged.map((span) => frameSpanToRecheckSec(span, after.fps)) : undefined;
}

function resolvePendingPlanWorks(editor: WorkEditor, base: ProposalBase, card: ModificationCard) {
  const cards = sessionCards(editor.log.state.messages);
  const pendingDeps = (card.plan?.dependsOn ?? []).filter(
    (id) => cards.find((item) => item.cardId === id)?.status === 'pending',
  );
  if (pendingDeps.length === 0) {
    return {
      before: base.accepted,
      after: editor.previewProjection({ cardId: card.cardId }).work,
    };
  }
  if (pendingDeps.length === 1 && pendingDeps[0]) {
    return {
      before: editor.previewProjection({ cardId: pendingDeps[0] }).work,
      after: editor.previewProjection({ cardId: card.cardId }).work,
    };
  }
  const planId = card.plan?.id;
  const cardIndex = card.plan?.index ?? 0;
  const hasBlockedPrefix = cards.some(
    (item) =>
      item.plan?.id === planId &&
      (item.plan?.index ?? 0) < cardIndex &&
      (item.status === 'blocked_by_lock' || Boolean(item.planError)),
  );
  const isTail = !cards.some(
    (item) =>
      item.plan?.id === planId && item.status === 'pending' && (item.plan?.index ?? 0) > cardIndex,
  );
  if (planId && isTail && !hasBlockedPrefix) {
    return { before: base.work, after: editor.previewProjection({ planId }).work };
  }
  return {
    before: base.accepted,
    after: editor.previewProjection({ cardId: card.cardId }).work,
  };
}

/** 计算新提交修改卡在新版时间轴上的改动时段；受锁或投影不可用时省略，不阻断制卡主流程。 */
export function cardChangedRangesSec(
  editor: WorkEditor,
  base: ProposalBase,
  card: ModificationCard,
): [number, number][] | undefined {
  if (card.status === 'accepted') return diffChangedRangesSec(base.accepted, editor.repo.work);
  if (card.status !== 'pending') return undefined;
  try {
    const pair = card.plan
      ? resolvePendingPlanWorks(editor, base, card)
      : { before: base.accepted, after: editor.previewProjection({ cardId: card.cardId }).work };
    return diffChangedRangesSec(pair.before, pair.after);
  } catch {
    return undefined;
  }
}
