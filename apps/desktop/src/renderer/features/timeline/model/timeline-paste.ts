import type { TickRange, TrackKind, WorkCommand } from '@linetest/contracts';
import {
  hasOverlap,
  resolveNonOverlappingStart,
  TRACK_KIND_TITLES,
  type ClipView,
  type WorkView,
} from '../../../shared/model';
import type { CopiedClip } from './timeline-types';

interface TrackSummary {
  id: string;
  kind: TrackKind;
  title: string;
}

interface PastePlannerState {
  trackList: TrackSummary[];
  occupied: Map<string, TickRange[]>;
  makeId: () => string;
}

/** 当同类轨道均冲突时，自动追加一条新轨道并登记空占用列表。 */
function allocatePasteTrack(
  kind: TrackKind,
  state: PastePlannerState,
): { trackId: string; addTrack: WorkCommand } {
  const id = 'track-' + state.makeId().slice(0, 8);
  const count = state.trackList.filter((t) => t.kind === kind).length + 1;
  const title = TRACK_KIND_TITLES[kind] + ' ' + count;
  const lastSame = state.trackList.map((t) => t.kind).lastIndexOf(kind);
  const index = lastSame >= 0 ? lastSame + 1 : state.trackList.length;
  state.trackList.splice(index, 0, { id, kind, title });
  state.occupied.set(id, []);
  return { trackId: id, addTrack: { type: 'add_track', track: { id, kind, title }, index } };
}

/** 为粘贴片段寻找目标轨道与无重叠起点；非主画轨冲突时优先复用空闲同类型轨道。 */
function resolvePastePlacement(
  item: CopiedClip,
  proposedStart: number,
  duration: number,
  state: PastePlannerState,
): { trackId: string; startTick: number; addTrack?: WorkCommand } {
  const preferred =
    state.trackList.find((t) => t.id === item.trackId) ??
    state.trackList.find((t) => t.kind === item.trackKind);
  if (preferred && !hasOverlap(state.occupied.get(preferred.id) ?? [], proposedStart, duration)) {
    return { trackId: preferred.id, startTick: proposedStart };
  }
  if (item.trackKind === 'main' && preferred) {
    const startTick = resolveNonOverlappingStart(
      state.occupied.get(preferred.id) ?? [],
      proposedStart,
      duration,
    );
    return { trackId: preferred.id, startTick };
  }
  const sibling = state.trackList.find(
    (track) =>
      track.kind === item.trackKind &&
      track.id !== preferred?.id &&
      !hasOverlap(state.occupied.get(track.id) ?? [], proposedStart, duration),
  );
  if (sibling) return { trackId: sibling.id, startTick: proposedStart };
  const created = allocatePasteTrack(item.trackKind, state);
  return { trackId: created.trackId, startTick: proposedStart, addTrack: created.addTrack };
}

/** 深拷贝片段并重映射全部内部 ID、清除定稿锁与悬空锚点。 */
function cloneClipForPaste(input: {
  clip: ClipView;
  newClipId: string;
  resolvedStart: number;
  idMap: ReadonlyMap<string, string>;
  makeId: () => string;
}): Extract<WorkCommand, { type: 'add_clip' }>['clip'] {
  const { clip, newClipId, resolvedStart, idMap, makeId } = input;
  const duration = clip.range.endTick - clip.range.startTick;
  const cloned = structuredClone(clip) as Extract<WorkCommand, { type: 'add_clip' }>['clip'];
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
  return cloned;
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
  const idMap = new Map<string, string>(copied.map((item) => [item.clip.id, makeId()]));
  const occupied = new Map<string, TickRange[]>(
    view.work.tracks.map((track) => [
      track.id,
      view.timeline.clips.filter((c) => c.trackId === track.id).map((c) => ({ ...c.range })),
    ]),
  );
  const state: PastePlannerState = {
    trackList: view.work.tracks.map((t) => ({ id: t.id, kind: t.kind, title: t.title })),
    occupied,
    makeId,
  };
  const list: WorkCommand[] = [];
  const createdIds: string[] = [];
  for (const item of copied) {
    const newClipId = idMap.get(item.clip.id) ?? makeId();
    const duration = item.clip.range.endTick - item.clip.range.startTick;
    const placement = resolvePastePlacement(item, baseStart + item.offsetTicks, duration, state);
    if (placement.addTrack) list.push(placement.addTrack);
    const cloned = cloneClipForPaste({
      clip: item.clip,
      newClipId,
      resolvedStart: placement.startTick,
      idMap,
      makeId,
    });
    list.push({ type: 'add_clip', trackId: placement.trackId, clip: cloned });
    occupied.get(placement.trackId)?.push(cloned.range);
    createdIds.push(newClipId);
  }
  return { commands: list, createdIds };
}
