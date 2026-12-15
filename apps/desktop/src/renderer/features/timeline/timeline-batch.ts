import type { TickRange, TrackKind, WorkCommand } from '@linetest/contracts';
import {
  resolveNonOverlappingStart,
  type ClipView,
  type TrackView,
  type WorkView,
} from '../../shared/model';
import type { CopiedClip } from './model/timeline-types';

export type { CopiedClip };
export { buildPasteCommands } from './model/timeline-paste';

/** 收集所选片段并按绝对入点排序，供复制与克隆使用。 */
export function copySelection(view: WorkView, selectedIds: ReadonlySet<string>): CopiedClip[] {
  const timings = new Map(view.timeline.clips.map((c) => [c.clipId, c]));
  const items: { trackId: string; trackKind: TrackKind; startTick: number; clip: ClipView }[] = [];
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      if (!selectedIds.has(clip.id)) continue;
      const t = timings.get(clip.id);
      if (!t) continue;
      items.push({ trackId: track.id, trackKind: track.kind, startTick: t.range.startTick, clip });
    }
  }
  if (!items.length) return [];
  items.sort((a, b) => a.startTick - b.startTick);
  const origin = items[0]?.startTick ?? 0;
  return items.map((item) => ({
    trackId: item.trackId,
    trackKind: item.trackKind,
    offsetTicks: item.startTick - origin,
    clip: item.clip,
  }));
}

/** 批量移动多选片段：整体保持相对时距，自动限制不早于 0 且避让同轨未选中片段。 */
export function buildBatchMoveCommands(
  view: WorkView,
  selectedIds: ReadonlySet<string>,
  rawDeltaTicks: number,
): WorkCommand[] {
  const delta = Math.round(rawDeltaTicks);
  if (delta === 0 || !selectedIds.size) return [];
  const timings = new Map(view.timeline.clips.map((c) => [c.clipId, c]));
  const movable: { clipId: string; trackId: string; range: TickRange }[] = [];
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      if (!selectedIds.has(clip.id) || clip.locks.locked) continue;
      const t = timings.get(clip.id);
      if (t) movable.push({ clipId: clip.id, trackId: track.id, range: t.range });
    }
  }
  if (!movable.length) return [];

  const minStart = Math.min(...movable.map((m) => m.range.startTick));
  const clampedDelta = Math.max(-minStart, delta);
  if (clampedDelta === 0) return [];

  const movableIds = new Set(movable.map((m) => m.clipId));
  const occupied = new Map<string, TickRange[]>(
    view.work.tracks.map((track) => [
      track.id,
      view.timeline.clips
        .filter((c) => c.trackId === track.id && !movableIds.has(c.clipId))
        .map((c) => ({ ...c.range })),
    ]),
  );

  // 按移动方向排序（向右移动先放右侧，向左移动先放左侧），保持组内相对顺序。
  const ordered = [...movable].sort((a, b) =>
    clampedDelta > 0
      ? b.range.startTick - a.range.startTick
      : a.range.startTick - b.range.startTick,
  );
  const commands: WorkCommand[] = [];
  for (const item of ordered) {
    const duration = item.range.endTick - item.range.startTick;
    const trackOccupied = occupied.get(item.trackId) ?? [];
    const resolved = resolveNonOverlappingStart(
      trackOccupied,
      item.range.startTick + clampedDelta,
      duration,
    );
    trackOccupied.push({ startTick: resolved, endTick: resolved + duration });
    if (resolved !== item.range.startTick) {
      commands.push({
        type: 'move_clip',
        clipId: item.clipId,
        trackId: item.trackId,
        startTick: resolved,
      });
    }
  }
  return commands;
}

/** 批量删除所选未锁定片段：按从后往前顺序移除，避免主画轨补位干扰前序片段。 */
export function buildBatchDeleteCommands(
  view: WorkView,
  selectedIds: ReadonlySet<string>,
): WorkCommand[] {
  const timings = new Map(view.timeline.clips.map((c) => [c.clipId, c]));
  const targets: { id: string; startTick: number }[] = [];
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      if (!selectedIds.has(clip.id) || clip.locks.locked) continue;
      targets.push({ id: clip.id, startTick: timings.get(clip.id)?.range.startTick ?? 0 });
    }
  }
  return targets
    .sort((a, b) => b.startTick - a.startTick)
    .map((item) => ({ type: 'remove_clip', clipId: item.id }));
}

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
