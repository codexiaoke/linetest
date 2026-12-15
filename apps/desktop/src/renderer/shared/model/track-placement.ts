import type { TickRange, TrackKind, WorkCommand } from '@linetest/contracts';
import { command, commands, type Send, type WorkView } from './workbench-view';

export const TRACK_KIND_TITLES: Record<TrackKind, string> = {
  main: '主画',
  overlay: '叠加',
  cue: '提示',
  voice: '旁白',
  audio: '音频',
};

/** 严格半开区间重叠判定：相邻片段首尾相接（a.endTick === b.startTick）不算重叠。 */
export function rangesOverlap(a: TickRange, b: TickRange): boolean {
  return a.startTick < b.endTick && b.startTick < a.endTick;
}

export function hasOverlap(
  ranges: readonly TickRange[],
  startTick: number,
  durationTicks: number,
): boolean {
  const probe = { startTick, endTick: startTick + durationTicks };
  return ranges.some((r) => rangesOverlap(probe, r));
}

/** 收集指定轨道上解析后的片段时间区间，可排除正在拖动的片段自身。 */
export function trackRanges(view: WorkView, trackId: string, excludeClipId?: string): TickRange[] {
  return view.timeline.clips
    .filter((c) => c.trackId === trackId && c.clipId !== excludeClipId)
    .map((c) => c.range)
    .sort((a, b) => a.startTick - b.startTick);
}

/** 在单条轨道上寻找离 proposedStart 最近的无重叠合法起点（>= 0）。 */
export function resolveNonOverlappingStart(
  ranges: readonly TickRange[],
  proposedStart: number,
  durationTicks: number,
): number {
  const target = Math.max(0, Math.round(proposedStart));
  if (!hasOverlap(ranges, target, durationTicks)) return target;
  const sorted = [...ranges].sort((a, b) => a.startTick - b.startTick);
  const candidates = new Set<number>([0]);
  for (const r of sorted) {
    if (r.startTick - durationTicks >= 0) candidates.add(r.startTick - durationTicks);
    candidates.add(r.endTick);
  }
  let best = sorted.reduce((end, r) => Math.max(end, r.endTick), target);
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    if (candidate < 0 || hasOverlap(sorted, candidate, durationTicks)) continue;
    const distance = Math.abs(candidate - target);
    if (distance < bestDistance || (distance === bestDistance && candidate > best)) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** 修剪左右边缘时限制不能穿透相邻片段，保证同轨永不重叠。 */
export function clampTrimRange(
  ranges: readonly TickRange[],
  mode: 'left' | 'right',
  original: TickRange,
  proposed: TickRange,
): TickRange {
  if (mode === 'left') {
    const leftBarrier = ranges.reduce(
      (max, r) => (r.endTick <= original.startTick ? Math.max(max, r.endTick) : max),
      0,
    );
    return {
      startTick: Math.min(proposed.endTick - 1, Math.max(leftBarrier, proposed.startTick)),
      endTick: proposed.endTick,
    };
  }
  const rightBarrier = ranges.reduce(
    (min, r) => (r.startTick >= original.endTick ? Math.min(min, r.startTick) : min),
    Infinity,
  );
  return {
    startTick: proposed.startTick,
    endTick: Math.max(proposed.startTick + 1, Math.min(rightBarrier, proposed.endTick)),
  };
}

/** 生成新轨道的唯一 ID、可读标题和建议插入位置（紧贴同类轨道旁）。 */
export function nextTrackMeta(
  tracks: WorkView['work']['tracks'],
  kind: TrackKind,
  id: string,
): { id: string; kind: TrackKind; title: string; index: number } {
  const sameKindCount = tracks.filter((t) => t.kind === kind).length;
  const lastSameKind = tracks.map((t) => t.kind).lastIndexOf(kind);
  const index = lastSameKind >= 0 ? lastSameKind + 1 : tracks.length;
  const title = TRACK_KIND_TITLES[kind] + ' ' + (sameKindCount + 1);
  return { id, kind, title, index };
}

export interface ClipInsertionPlan {
  trackId: string;
  startTick: number;
  createTrack?: { id: string; kind: TrackKind; title: string; index: number };
}

export type InsertionPlan = ClipInsertionPlan;

export interface PlanClipInsertionInput {
  view: WorkView;
  preferredKind: TrackKind;
  startTick: number;
  durationTicks: number;
  preferredTrackId?: string | undefined;
  createTrackId?: (() => string) | undefined;
}

export interface InsertClipNonOverlappingInput {
  view: WorkView;
  send: Send;
  preferredKind: TrackKind;
  startTick: number;
  durationTicks: number;
  buildClip: (resolvedStartTick: number) => Extract<WorkCommand, { type: 'add_clip' }>['clip'];
  preferredTrackId?: string | undefined;
}

/**
 * 规划无重叠落轨方案：
 * - 若目标轨道该时刻空闲，直接落入；
 * - 若主画轨冲突，自动顺延到紧邻无重叠空位；
 * - 若非主画轨冲突，先找同类型其他空闲轨道，全部占满则自动新建一条同类型轨道。
 */
export function planClipInsertion(input: PlanClipInsertionInput): ClipInsertionPlan {
  const { view, preferredKind, startTick, durationTicks, preferredTrackId, createTrackId } = input;
  const targetTick = Math.max(0, Math.round(startTick));
  const tracks = view.work.tracks;
  const explicit = preferredTrackId ? tracks.find((t) => t.id === preferredTrackId) : undefined;
  const effectiveKind = explicit?.kind ?? preferredKind;
  const primary = explicit ?? tracks.find((t) => t.kind === effectiveKind);

  if (primary && !hasOverlap(trackRanges(view, primary.id), targetTick, durationTicks)) {
    return { trackId: primary.id, startTick: targetTick };
  }

  if (effectiveKind === 'main' && primary) {
    const resolved = resolveNonOverlappingStart(
      trackRanges(view, primary.id),
      targetTick,
      durationTicks,
    );
    return { trackId: primary.id, startTick: resolved };
  }

  // 非主画轨冲突时，优先复用同类型其他空闲轨道。
  for (const track of tracks) {
    if (track.kind !== effectiveKind || track.id === primary?.id) continue;
    if (!hasOverlap(trackRanges(view, track.id), targetTick, durationTicks)) {
      return { trackId: track.id, startTick: targetTick };
    }
  }

  // 同类轨道均被占用（或尚不存在该类轨道），自动开辟新轨道实现无限多轨。
  const nextId = createTrackId ? createTrackId() : 'track-' + crypto.randomUUID().slice(0, 8);
  const created = nextTrackMeta(tracks, effectiveKind, nextId);
  return { trackId: created.id, startTick: targetTick, createTrack: created };
}

/** 原子化执行无重叠插片：如需自动建轨则与插片合并为单步撤销提交。 */
export async function insertClipNonOverlapping(
  input: InsertClipNonOverlappingInput,
): Promise<boolean> {
  const { view, send, preferredKind, startTick, durationTicks, buildClip, preferredTrackId } =
    input;
  const plan = planClipInsertion({
    view,
    preferredKind,
    startTick,
    durationTicks,
    preferredTrackId,
  });
  const addClipCmd: WorkCommand = {
    type: 'add_clip',
    trackId: plan.trackId,
    clip: buildClip(plan.startTick),
  };
  if (plan.createTrack) {
    return send(
      commands([
        {
          type: 'add_track',
          track: {
            id: plan.createTrack.id,
            kind: plan.createTrack.kind,
            title: plan.createTrack.title,
          },
          index: plan.createTrack.index,
        },
        addClipCmd,
      ]),
    );
  }
  return send(command(addClipCmd));
}

/** 检测当前时间轴中存在同轨重叠的片段列表，供一键整理历史重叠使用。 */
export function findTrackOverlaps(
  view: WorkView,
): { trackId: string; trackKind: TrackKind; clipId: string; range: TickRange }[] {
  const overlaps: { trackId: string; trackKind: TrackKind; clipId: string; range: TickRange }[] =
    [];
  for (const track of view.work.tracks) {
    const items = view.timeline.clips
      .filter((c) => c.trackId === track.id)
      .sort((a, b) => a.range.startTick - b.range.startTick || a.range.endTick - b.range.endTick);
    let maxEnd = -1;
    for (const item of items) {
      if (item.range.startTick < maxEnd) {
        overlaps.push({
          trackId: track.id,
          trackKind: track.kind,
          clipId: item.clipId,
          range: item.range,
        });
      }
      maxEnd = Math.max(maxEnd, item.range.endTick);
    }
  }
  return overlaps;
}
