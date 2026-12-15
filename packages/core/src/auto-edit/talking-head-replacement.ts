import type { Clip, TickRange, Track, WorkCommand, WorkDocument } from '@linetest/contracts';
import { clipAnchors } from '../timeline/clip-window.js';
import { overlapTicks } from '../narration/narration-follow-sync.js';
import { resolveClipRanges } from '../timeline/timeline-resolver.js';

function activePayload(clip: Clip) {
  return clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
}

function locked(clip: Clip) {
  return clip.locks.locked || clip.locks.elementIds.length > 0;
}

/** 给待审替换卡生成可比对的基线。被删除的候选和被改写的批注要完整保护；
 * 后续片段仅记录其身份、采用候选与排时依据，允许用户在等待时继续修改无关内容。 */
export function talkingHeadReplacementBaseline(work: WorkDocument, removedIds: readonly string[]) {
  const removed = new Set(removedIds);
  const { ranges, invalid } = resolveClipRanges(work);
  const source = removedIds[0] && ranges.get(removedIds[0]);
  if (!source) return;
  // 早于原片的片段也可以反向挂在后续词上；这类跟随段可能移入片头原本空闲的轨段。
  const hasEarlierFollower = work.tracks.some((track) =>
    track.clips.some(
      (clip) =>
        clip.anchor &&
        (ranges.get(clip.id)?.startTick ?? Infinity) < source.startTick &&
        (ranges.get(clip.anchor.targetClipId)?.endTick ?? 0) > source.startTick,
    ),
  );
  const affected = new Set<string>();
  const placements = [];
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const range = ranges.get(clip.id);
      if (!range) continue;
      const anchors = [...clipAnchors(clip)];
      if (
        !hasEarlierFollower &&
        range.endTick <= source.startTick &&
        !removed.has(clip.id) &&
        !anchors.some(
          ({ anchor }) =>
            removed.has(anchor.targetClipId) ||
            (ranges.get(anchor.targetClipId)?.endTick ?? 0) > source.startTick,
        )
      )
        continue;
      affected.add(clip.id);
      const take = activePayload(clip);
      placements.push({
        trackId: track.id,
        kind: track.kind,
        id: clip.id,
        range,
        resolved: !invalid.has(clip.id),
        activeTakeId: clip.activeTakeId,
        locks: clip.locks,
        anchors,
        // 原位编辑同一个 take 也可能把区间内片段变成应当一起移除的配套原声。
        media:
          take?.kind === 'media' && overlapTicks(range, source)
            ? [take.assetId, take.stream]
            : undefined,
        removedClip: removed.has(clip.id) ? clip : undefined,
      });
    }
  }
  return JSON.stringify({
    placements,
    transitions: work.transitions.filter(
      (t) => affected.has(t.fromClipId) || affected.has(t.toClipId),
    ),
    annotations: work.annotations.filter(
      (a) => a.atTick >= source.startTick || (a.clipId && affected.has(a.clipId)),
    ),
  });
}

/** 原片身份、源窗口和绝对落点均取自同一个已采用的候选。 */
export function replacementSource(
  main: Track,
  id: string,
  videoId: string,
  resolved: ReturnType<typeof resolveClipRanges>,
) {
  const clip = main.clips.find((item) => item.id === id);
  const range = resolved.ranges.get(id);
  if (!clip || !range) throw new Error('原片不在指定的主画面轨上：' + id);
  if (resolved.invalid.has(id)) throw new Error('原片挂靠位置已失效：' + id);
  const payload = activePayload(clip);
  if (payload?.kind !== 'media' || payload.assetId !== videoId || payload.stream !== 'visual')
    throw new Error('原片采用的候选不是本次精剪的视频画面：' + id);
  if (locked(clip)) throw new Error('原片已定稿，无法替换：' + id);
  const playback = payload.playback;
  if (playback && (playback.mode !== 'play' || playback.speed !== 1 || playback.reverse))
    throw new Error('替换原片需要正向、正常速度播放的视频：' + id);
  return { clip, range, payload, mainTrackId: main.id };
}

type Placement = { clip: Clip; track: Track; range: TickRange };

/** 比较平移前后的同轨交集；原有叠放和转场可随两端等量移动。 */
function assertNoNewOverlap(
  track: Track,
  before: ReadonlyMap<string, TickRange>,
  after: ReadonlyMap<string, TickRange>,
) {
  const survivors = track.clips
    .flatMap((clip) => {
      const range = before.get(clip.id);
      const next = after.get(clip.id);
      return range && next ? [{ id: clip.id, range, next }] : [];
    })
    .sort((a, b) => a.next.startTick - b.next.startTick);
  for (const [i, a] of survivors.entries()) {
    for (let j = i + 1; j < survivors.length; j++) {
      const b = survivors[j];
      if (!b || b.next.startTick >= a.next.endTick) break;
      if (overlapTicks(a.next, b.next) > overlapTicks(a.range, b.range))
        throw new Error(`替换原片会造成同轨片段重叠：${a.id}、${b.id}`);
    }
  }
}

function isCompanionAudioClip(
  clip: Clip,
  track: Track,
  range: TickRange,
  source: ReturnType<typeof replacementSource>,
): boolean {
  if (
    track.id === source.mainTrackId ||
    range.startTick < source.range.startTick ||
    range.endTick > source.range.endTick
  ) {
    return false;
  }
  const payload = activePayload(clip);
  return (
    payload?.kind === 'media' &&
    payload.assetId === source.payload.assetId &&
    payload.stream === 'audio'
  );
}

/** 配套音频按原时间轴判断；删除前一次检查完整的跨片段引用链。 */
function collectReplacementClips(
  work: WorkDocument,
  source: ReturnType<typeof replacementSource>,
  resolved: ReturnType<typeof resolveClipRanges>,
) {
  const removed = new Set([source.clip.id]);
  const entries = new Map<string, Placement>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const range = resolved.ranges.get(clip.id) ?? clip.range;
      entries.set(clip.id, { clip, track, range });
      if (!isCompanionAudioClip(clip, track, range, source)) continue;
      if (locked(clip)) throw new Error('配套原声已定稿，无法移除：' + clip.id);
      removed.add(clip.id);
    }
  }
  // 上游挂靠链失效时，依赖其位置的片段、特效和备选动作也会失去原先的时间依据。
  const lostTargets = new Set(removed);
  for (const id of resolved.ranges.keys()) {
    const anchor = entries.get(id)?.clip.anchor;
    if (anchor && lostTargets.has(anchor.targetClipId)) lostTargets.add(id);
  }
  const dependents = [...entries.values()].filter(
    ({ clip }) =>
      !removed.has(clip.id) &&
      [...clipAnchors(clip)].some(({ anchor }) => lostTargets.has(anchor.targetClipId)),
  );
  if (dependents.length) {
    const names = dependents.map(({ clip }) => `${clip.title}（${clip.id}）`).join('、');
    throw new Error(`锚点依赖将被删除的片段：${names}。先移除或改挂这些片段，再替换原片`);
  }
  return { removed, entries };
}

function shiftClipRange(clip: Clip, range: TickRange, shiftDeltaTicks: number): TickRange {
  if (locked(clip)) throw new Error('原片之后有定稿片段，无法收拢空白：' + clip.id);
  const next = {
    startTick: range.startTick + shiftDeltaTicks,
    endTick: range.endTick + shiftDeltaTicks,
  };
  if (next.startTick < 0 || !Number.isSafeInteger(next.endTick)) {
    throw new Error('平移后片段超出时间轴范围：' + clip.id);
  }
  return next;
}

function shouldShiftClip(
  clip: Clip,
  following: boolean,
  invalid: ReadonlySet<string>,
  shifted: ReadonlySet<string>,
): boolean {
  if (!clip.anchor) return following;
  return !invalid.has(clip.id) && shifted.has(clip.anchor.targetClipId);
}

function planShiftedRanges(
  source: ReturnType<typeof replacementSource>,
  resolved: ReturnType<typeof resolveClipRanges>,
  selection: { removed: ReadonlySet<string>; entries: ReadonlyMap<string, Placement> },
  shiftDeltaTicks: number,
) {
  const { endTick } = source.range;
  const moves: Placement[] = [];
  const shifted = new Set<string>();
  const misalignedClipIds: string[] = [];
  const after = new Map<string, TickRange>();

  for (const [id, range] of resolved.ranges) {
    const entry = selection.entries.get(id);
    if (!entry || selection.removed.has(id)) continue;
    const { clip } = entry;
    const following = range.startTick >= endTick;
    if (following && shiftDeltaTicks && resolved.invalid.has(id)) {
      throw new Error('后续片段的锚点已失效，无法平移：' + id);
    }
    const shouldShift = shouldShiftClip(clip, following, resolved.invalid, shifted);
    if (overlapTicks(range, source.range) || (following && !shouldShift && shiftDeltaTicks)) {
      misalignedClipIds.push(id);
    }
    if (!shouldShift || !shiftDeltaTicks) {
      after.set(id, range);
      continue;
    }
    shifted.add(id);
    after.set(id, shiftClipRange(clip, range, shiftDeltaTicks));
    if (!clip.anchor) moves.push(entry);
  }
  return { moves, shifted, misalignedClipIds, after };
}

function auditTransitionsAfterShift(
  work: WorkDocument,
  entries: ReadonlyMap<string, Placement>,
  removed: ReadonlySet<string>,
  shifted: ReadonlySet<string>,
): string[] {
  const removedTransitionIds: string[] = [];
  for (const { id, fromClipId, toClipId } of work.transitions) {
    if (removed.has(fromClipId) || removed.has(toClipId)) {
      removedTransitionIds.push(id);
      continue;
    }
    if (shifted.has(fromClipId) !== shifted.has(toClipId)) {
      const from = entries.get(fromClipId)?.clip.title ?? fromClipId;
      const to = entries.get(toClipId)?.clip.title ?? toClipId;
      throw new Error(
        `转场 ${id} 两端「${from}」与「${to}」位移不一致，先移除这个转场或调整两端片段，再替换原片`,
      );
    }
  }
  return removedTransitionIds;
}

function planAnnotationShifts(
  work: WorkDocument,
  sourceRange: TickRange,
  state: { removed: ReadonlySet<string>; shifted: ReadonlySet<string>; shiftDeltaTicks: number },
  commands: WorkCommand[],
): string[] {
  const annotationIdsToCheck: string[] = [];
  for (const note of work.annotations) {
    const insideRemoved =
      (note.clipId && state.removed.has(note.clipId)) ||
      (sourceRange.startTick <= note.atTick && note.atTick < sourceRange.endTick);
    if (insideRemoved) {
      annotationIdsToCheck.push(note.id);
      continue;
    }
    const shouldMove =
      state.shiftDeltaTicks !== 0 &&
      (note.clipId ? state.shifted.has(note.clipId) : note.atTick >= sourceRange.endTick);
    if (!shouldMove) continue;
    const atTick = note.atTick + state.shiftDeltaTicks;
    if (atTick < 0 || !Number.isSafeInteger(atTick)) {
      throw new Error('平移后批注超出时间轴范围：' + note.id);
    }
    commands.push({ type: 'update_annotation', annotation: { ...note, atTick } });
  }
  return annotationIdsToCheck;
}

/** 先以原作品的解析坐标确定删除集合，再以锚点依赖顺序推导最终位置。
 * 所有平移均在删除后显式执行；删除主画时关闭默认补位，避免二次移动。 */
export function planReplacementPlacement(
  work: WorkDocument,
  source: ReturnType<typeof replacementSource>,
  resolved: ReturnType<typeof resolveClipRanges>,
  editedDurationTicks: number,
) {
  const shiftDeltaTicks = editedDurationTicks - (source.range.endTick - source.range.startTick);
  const { removed, entries } = collectReplacementClips(work, source, resolved);
  const commands: WorkCommand[] = [...removed].map((clipId) => ({
    type: 'remove_clip',
    clipId,
    closeGap: false,
  }));
  const { moves, shifted, misalignedClipIds, after } = planShiftedRanges(
    source,
    resolved,
    { removed, entries },
    shiftDeltaTicks,
  );
  const removedTransitionIds = auditTransitionsAfterShift(work, entries, removed, shifted);
  for (const track of work.tracks) assertNoNewOverlap(track, resolved.ranges, after);
  moves.sort((a, b) =>
    shiftDeltaTicks < 0
      ? a.range.startTick - b.range.startTick
      : b.range.startTick - a.range.startTick,
  );
  for (const { clip, track, range } of moves) {
    commands.push({
      type: 'move_clip',
      clipId: clip.id,
      trackId: track.id,
      startTick: range.startTick + shiftDeltaTicks,
    });
  }
  const annotationIdsToCheck = planAnnotationShifts(
    work,
    source.range,
    { removed, shifted, shiftDeltaTicks },
    commands,
  );
  return {
    commands,
    ranges: after,
    summary: {
      replacedClipIds: [...removed],
      shiftedClipCount: moves.length,
      shiftDeltaTicks,
      misalignedClipIds,
      removedTransitionIds,
      annotationIdsToCheck,
    },
  };
}
