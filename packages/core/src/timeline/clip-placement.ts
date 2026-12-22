import {
  ClipSchema,
  type Clip,
  type TickRange,
  type Track,
  type WorkCommand,
} from '@linetest/contracts';
import { cropClipWindow, splitAnchorMoves, visibleRange } from './clip-window.js';
import { resolveClipRanges, type ProjectedWork } from './timeline-resolver.js';

function moveRange(range: TickRange, startTick: number): TickRange {
  return { startTick, endTick: startTick + (range.endTick - range.startTick) };
}

/** 编辑时间轴使用可见的绝对位置；挂靠片段通过调整偏移继续跟随原节点。 */
function placeClip(work: ProjectedWork, clip: Clip, range: TickRange): void {
  if (clip.anchor) {
    const currentStart = visibleRange(work, clip).startTick;
    clip.anchor.offsetTicks += range.startTick - currentStart;
  }
  clip.range = range;
}

function removeClipTransitions(work: ProjectedWork, clipId: string): void {
  work.transitions = work.transitions.filter(
    (t) => t.fromClipId !== clipId && t.toClipId !== clipId,
  );
}

export interface MoveClipInput {
  clip: Clip;
  from: Track;
  to: Track;
  startTick: number;
}

/** 原轨转场只连接同轨镜头；片段离轨时释放两侧关联。 */
export function moveClip(work: ProjectedWork, input: MoveClipInput): void {
  const { clip, from, to, startTick } = input;
  placeClip(work, clip, moveRange(clip.range, startTick));
  if (from !== to) {
    removeClipTransitions(work, clip.id);
    from.clips.splice(from.clips.indexOf(clip), 1);
    to.clips.push(clip);
  }
}

// 只对主画轨直接补位。先冻结编辑前的可见时间，其他轨仍由原锚点解算跟随。
function rippleRanges(work: ProjectedWork, track: Track, enabled = false) {
  return enabled && track.kind === 'main' ? resolveClipRanges(work).ranges : undefined;
}

/** 裁剪与删除复用补位规则，起点不动时尾点差即播放时长差。 */
export function trimClip(
  work: ProjectedWork,
  clip: Clip,
  track: Track,
  command: Extract<WorkCommand, { type: 'trim_clip' }>,
): void {
  const ranges = rippleRanges(work, track, command.closeGap);
  const old = ranges?.get(clip.id) ?? visibleRange(work, clip);
  cropClipWindow(work, clip, old, command.range);
  if (!ranges || old.endTick === command.range.endTick) return;
  ranges.set(clip.id, command.range);
  rippleFollowing(work, track, ranges, {
    fromTick: old.endTick,
    deltaTicks: command.range.endTick - old.endTick,
  });
}

/** 删除关联转场，保留作品绝对时刻上的批注以及失去目标的语义锚点，供创作者复核。 */
export function removeClip(work: ProjectedWork, clip: Clip, track: Track, closeGap = true): void {
  const ranges = rippleRanges(work, track, closeGap);
  track.clips.splice(track.clips.indexOf(clip), 1);
  removeClipTransitions(work, clip.id);
  for (const note of work.annotations) if (note.clipId === clip.id) delete note.clipId;
  const removed = ranges?.get(clip.id);
  if (!ranges || !removed) return;
  rippleFollowing(work, track, ranges, {
    fromTick: removed.endTick,
    deltaTicks: removed.startTick - removed.endTick,
  });
}

function rippleFollowing(
  work: ProjectedWork,
  track: Track,
  ranges: ReadonlyMap<string, TickRange>,
  { fromTick, deltaTicks }: { fromTick: number; deltaTicks: number },
): void {
  const placements = track.clips.map((next) => ({
    clip: next,
    range: ranges.get(next.id) ?? next.range,
  }));
  const planned = new Map<string, { clip: Clip; range: TickRange }>();
  let occupiedUntil = 0;
  // 先按可见时间补位，锁定镜头以及补位后占用的区间都会限制后续片段的移动。
  for (const item of placements.sort((a, b) => a.range.startTick - b.range.startTick)) {
    let range = item.range;
    // 后移挤到定稿片段时，草稿必须反映所需位移，让既有间接锁检查阻止整卡覆盖定稿。
    const pushed = deltaTicks > 0 && occupiedUntil > range.startTick;
    if (range.startTick >= fromTick && (!item.clip.locks.locked || pushed)) {
      const desired = range.startTick + deltaTicks;
      const start =
        deltaTicks < 0 ? Math.min(range.startTick, Math.max(occupiedUntil, desired)) : desired;
      range = moveRange(range, start);
      planned.set(item.clip.id, { clip: item.clip, range });
    }
    occupiedUntil = Math.max(occupiedUntil, range.endTick);
  }
  // 锚点可能挂在时间位置更晚的目标上，按拓扑顺序落位避免目标移完又带着片段多移一次。
  for (const id of ranges.keys()) {
    const placement = planned.get(id);
    if (placement) placeClip(work, placement.clip, placement.range);
  }
}

export interface SplitClipInput {
  clip: Clip;
  track: Track;
  atTick: number;
  id: string;
}

/** 分割时间轴区间并保留全部候选；右段保持同一挂靠且增加切点偏移。 */
export function splitClip(work: ProjectedWork, input: SplitClipInput): void {
  const { clip, track, atTick, id } = input;
  const range = visibleRange(work, clip);
  if (atTick <= range.startTick || atTick >= range.endTick) throw new Error('切点必须位于片段内部');
  const moves = splitAnchorMoves(work, {
    type: 'split_clip',
    clipId: clip.id,
    atTick,
    newClipId: id,
  });
  for (const { anchor } of moves) anchor.targetClipId = id;
  for (const transition of work.transitions)
    if (transition.fromClipId === clip.id) transition.fromClipId = id;
  for (const note of work.annotations)
    if (note.clipId === clip.id && note.atTick >= atTick) note.clipId = id;
  const right = ClipSchema.parse(clip);
  right.id = id;
  cropClipWindow(work, right, range, { startTick: atTick, endTick: range.endTick });
  for (const { marker } of moves) {
    if (!marker || right.cues.some((cue) => cue.id === marker.id)) continue;
    // 非旁白候选会把节点标题当字幕，同名词也会被节点遮蔽。不能为保留时刻改变其他候选的语义。
    if (
      right.takes.some(
        ({ payload }) =>
          payload.kind !== 'narration' || payload.words.some((w) => w.id === marker.id),
      )
    )
      throw new Error('切分后无法保留标点锚点，请先将引用移至相邻正文词');
    right.cues.push({
      id: marker.id,
      label: '标点「' + marker.text.trim() + '」',
      atTick: marker.startTick - (atTick - range.startTick),
    });
  }
  cropClipWindow(work, clip, range, { startTick: range.startTick, endTick: atTick });
  track.clips.splice(track.clips.indexOf(clip) + 1, 0, right);
}
