import type { TickRange, TrackKind, WorkCommand } from '@linetest/contracts';
import {
  hasOverlap,
  resolveNonOverlappingStart,
  TRACK_KIND_TITLES,
  type ClipView,
  type TrackView,
  type WorkView,
} from '../../shared/model';

/** 剪贴板中的单条片段副本，记录相对整组起点的偏移与原轨道语义。 */
export interface CopiedClip {
  readonly trackId: string;
  readonly trackKind: TrackKind;
  readonly offsetTicks: number;
  readonly clip: ClipView;
}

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

/** 构建整组粘贴或克隆的原子命令列表，自动生成新 ID、保持相对时序并避免同轨重叠。 */
export function buildPasteCommands(
  view: WorkView,
  copied: readonly CopiedClip[],
  pasteStartTick: number,
  makeId: () => string = () => crypto.randomUUID(),
): { commands: WorkCommand[]; createdIds: string[] } {
  if (!copied.length) return { commands: [], createdIds: [] };
  const baseStart = Math.max(0, Math.round(pasteStartTick));
  const idMap = new Map<string, string>();
  for (const item of copied) idMap.set(item.clip.id, makeId());

  const trackList = view.work.tracks.map((t) => ({ id: t.id, kind: t.kind, title: t.title }));
  const occupied = new Map<string, TickRange[]>();
  for (const track of view.work.tracks) {
    occupied.set(
      track.id,
      view.timeline.clips.filter((c) => c.trackId === track.id).map((c) => ({ ...c.range })),
    );
  }

  const list: WorkCommand[] = [];
  const createdIds: string[] = [];

  for (const item of copied) {
    const newClipId = idMap.get(item.clip.id) ?? makeId();
    const duration = item.clip.range.endTick - item.clip.range.startTick;
    const proposedStart = baseStart + item.offsetTicks;
    const preferred =
      trackList.find((t) => t.id === item.trackId) ??
      trackList.find((t) => t.kind === item.trackKind);

    let targetTrackId: string | undefined;
    let resolvedStart = proposedStart;

    if (preferred && !hasOverlap(occupied.get(preferred.id) ?? [], proposedStart, duration)) {
      targetTrackId = preferred.id;
    } else if (item.trackKind === 'main' && preferred) {
      targetTrackId = preferred.id;
      resolvedStart = resolveNonOverlappingStart(
        occupied.get(preferred.id) ?? [],
        proposedStart,
        duration,
      );
    } else {
      for (const track of trackList) {
        if (track.kind !== item.trackKind || track.id === preferred?.id) continue;
        if (!hasOverlap(occupied.get(track.id) ?? [], proposedStart, duration)) {
          targetTrackId = track.id;
          break;
        }
      }
      if (!targetTrackId) {
        const newTrackId = 'track-' + makeId().slice(0, 8);
        const count = trackList.filter((t) => t.kind === item.trackKind).length + 1;
        const title = TRACK_KIND_TITLES[item.trackKind] + ' ' + count;
        const lastSame = trackList.map((t) => t.kind).lastIndexOf(item.trackKind);
        const insertIdx = lastSame >= 0 ? lastSame + 1 : trackList.length;
        list.push({
          type: 'add_track',
          track: { id: newTrackId, kind: item.trackKind, title },
          index: insertIdx,
        });
        trackList.splice(insertIdx, 0, { id: newTrackId, kind: item.trackKind, title });
        occupied.set(newTrackId, []);
        targetTrackId = newTrackId;
      }
    }

    const cloned = structuredClone(item.clip) as Extract<WorkCommand, { type: 'add_clip' }>['clip'];
    cloned.id = newClipId;
    cloned.range = { startTick: resolvedStart, endTick: resolvedStart + duration };
    cloned.locks = { locked: false, elementIds: [] };
    if (cloned.anchor) {
      const remappedTarget = idMap.get(cloned.anchor.targetClipId);
      if (remappedTarget) cloned.anchor = { ...cloned.anchor, targetClipId: remappedTarget };
      else delete cloned.anchor;
    }
    const takeIdMap = new Map<string, string>();
    cloned.takes = cloned.takes.map((take) => {
      const nextTakeId = makeId();
      takeIdMap.set(take.id, nextTakeId);
      return { ...take, id: nextTakeId };
    });
    cloned.activeTakeId = takeIdMap.get(cloned.activeTakeId) ?? cloned.takes[0]?.id ?? makeId();
    cloned.effects = cloned.effects.map((effect) => ({ ...effect, id: makeId() }));
    cloned.provenance = cloned.provenance.map((entry) => ({ ...entry, id: makeId() }));

    list.push({ type: 'add_clip', trackId: targetTrackId, clip: cloned });
    occupied.get(targetTrackId)?.push(cloned.range);
    createdIds.push(newClipId);
  }
  return { commands: list, createdIds };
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
  const occupied = new Map<string, TickRange[]>();
  for (const track of view.work.tracks) {
    occupied.set(
      track.id,
      view.timeline.clips
        .filter((c) => c.trackId === track.id && !movableIds.has(c.clipId))
        .map((c) => ({ ...c.range })),
    );
  }

  // 按移动方向排序（向右移动先放右侧，向左移动先放左侧），保持组内相对顺序。
  const ordered = [...movable].sort((a, b) =>
    clampedDelta > 0
      ? b.range.startTick - a.range.startTick
      : a.range.startTick - b.range.startTick,
  );
  const commands: WorkCommand[] = [];
  for (const item of ordered) {
    const duration = item.range.endTick - item.range.startTick;
    const targetStart = item.range.startTick + clampedDelta;
    const trackOccupied = occupied.get(item.trackId) ?? [];
    const resolved = resolveNonOverlappingStart(trackOccupied, targetStart, duration);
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
