import type { TickRange, TrackKind, WorkCommand } from '@linetest/contracts';
import {
  resolveNonOverlappingStart,
  TRACK_KIND_TITLES,
  type TrackView,
  type WorkView,
} from '../../../shared/model';

interface TrackEntry {
  id: string;
  kind: TrackKind;
  title: string;
}

interface OverlapState {
  batch: WorkCommand[];
  occupiedByTrack: Map<string, TickRange[]>;
  trackList: TrackEntry[];
}

function rangesCollide(list: readonly TickRange[], target: TickRange): boolean {
  return list.some((r) => target.startTick < r.endTick && r.startTick < target.endTick);
}

/** 为非主画轨中的冲突片段寻找同类型空闲轨道，全部占满则追加新轨道。 */
function findOrCreateFreeTrack(track: TrackView, range: TickRange, state: OverlapState): string {
  const existing = state.trackList.find(
    (candidate) =>
      candidate.kind === track.kind &&
      candidate.id !== track.id &&
      !rangesCollide(state.occupiedByTrack.get(candidate.id) ?? [], range),
  );
  if (existing) return existing.id;

  const id = 'track-' + crypto.randomUUID().slice(0, 8);
  const count = state.trackList.filter((t) => t.kind === track.kind).length + 1;
  const title = TRACK_KIND_TITLES[track.kind] + ' ' + count;
  const lastIdx = state.trackList.map((t) => t.kind).lastIndexOf(track.kind);
  const insertIdx = lastIdx >= 0 ? lastIdx + 1 : state.trackList.length;
  state.batch.push({
    type: 'add_track',
    track: { id, kind: track.kind, title },
    index: insertIdx,
  });
  state.trackList.splice(insertIdx, 0, { id, kind: track.kind, title });
  state.occupiedByTrack.set(id, []);
  return id;
}

function resolveSingleTrackOverlaps(
  track: TrackView,
  items: WorkView['timeline']['clips'],
  state: OverlapState,
): void {
  const sorted = items
    .filter((c) => c.trackId === track.id)
    .sort((a, b) => a.range.startTick - b.range.startTick || a.range.endTick - b.range.endTick);
  const list = state.occupiedByTrack.get(track.id) ?? [];

  for (const item of sorted) {
    if (!rangesCollide(list, item.range)) {
      list.push(item.range);
      continue;
    }
    const rawClip = track.clips.find((c) => c.id === item.clipId);
    if (!rawClip || rawClip.locks.locked) {
      list.push(item.range);
      continue;
    }
    if (track.kind === 'main') {
      const duration = item.range.endTick - item.range.startTick;
      const nextStart = resolveNonOverlappingStart(list, item.range.startTick, duration);
      state.batch.push({
        type: 'move_clip',
        clipId: item.clipId,
        trackId: track.id,
        startTick: nextStart,
      });
      list.push({ startTick: nextStart, endTick: nextStart + duration });
      continue;
    }
    const targetId = findOrCreateFreeTrack(track, item.range, state);
    state.batch.push({
      type: 'move_clip',
      clipId: item.clipId,
      trackId: targetId,
      startTick: item.range.startTick,
    });
    state.occupiedByTrack.get(targetId)?.push(item.range);
  }
}

/** 一键原子整理全部同轨重叠片段（生成单步撤销命令集合）。 */
export function buildResolveOverlapCommands(view: WorkView): WorkCommand[] {
  const state: OverlapState = {
    batch: [],
    occupiedByTrack: new Map(view.work.tracks.map((track) => [track.id, []])),
    trackList: view.work.tracks.map((t) => ({ id: t.id, kind: t.kind, title: t.title })),
  };
  for (const track of view.work.tracks) {
    resolveSingleTrackOverlaps(track, view.timeline.clips, state);
  }
  return state.batch;
}
