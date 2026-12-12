import type { WorkCommand } from '@linetest/contracts';
import type { TrackView, WorkView } from '../../shared/model';

/** 批量定稿锁定或解锁所选片段。 */
export function buildBatchLockCommands(
  view: WorkView,
  selectedIds: ReadonlySet<string>,
  lock: boolean,
): WorkCommand[] {
  const list: WorkCommand[] = [];
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      if (!selectedIds.has(clip.id)) continue;
      if (lock && !clip.locks.locked) list.push({ type: 'lock_clip', clipId: clip.id });
      if (!lock && clip.locks.locked) list.push({ type: 'unlock_clip', clipId: clip.id });
    }
  }
  return list;
}

/** Shift+点击范围连选：选中两片段时间跨度与轨道跨度内的全部片段。 */
export function rangeSelectClipIds(
  displayTracks: readonly TrackView[],
  view: WorkView,
  anchorId: string,
  targetId: string,
): string[] {
  const timings = new Map(view.timeline.clips.map((c) => [c.clipId, c]));
  const aTime = timings.get(anchorId);
  const bTime = timings.get(targetId);
  if (!aTime || !bTime) return [targetId];
  const aTrack = displayTracks.findIndex((t) => t.id === aTime.trackId);
  const bTrack = displayTracks.findIndex((t) => t.id === bTime.trackId);
  const minTrack = Math.min(aTrack, bTrack);
  const maxTrack = Math.max(aTrack, bTrack);
  const minTick = Math.min(aTime.range.startTick, bTime.range.startTick);
  const maxTick = Math.max(aTime.range.endTick, bTime.range.endTick);
  const ids: string[] = [];
  for (let i = Math.max(0, minTrack); i <= Math.min(displayTracks.length - 1, maxTrack); i++) {
    const track = displayTracks[i];
    if (!track) continue;
    for (const clip of track.clips) {
      const t = timings.get(clip.id);
      if (t && t.range.startTick < maxTick && t.range.endTick > minTick) ids.push(clip.id);
    }
  }
  return ids.length ? ids : [targetId];
}
