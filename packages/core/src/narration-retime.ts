import {
  ProposedCommandSchema,
  type NarrationRetimeStrategy,
  type PronunciationRule,
  type ProposedCommand,
  type ResolvedTimeline,
  type TickRange,
  type TransitionSpec,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { applyCommandToCopy } from './command-draft.js';
import { commandLockConflicts } from './command-locks.js';
import { resolveClipRanges, resolveTimeline } from './timeline-resolver.js';
import { locateClip } from './work-lookup.js';

export { effectiveTrackGainDb, isTrackAudible } from './command-locks.js';

/** 只去掉包住单行非空关键词的双星号，保留普通星号与不成对的标记。 */
export function stripSubtitleHighlightMarkers(text: string): string {
  return text.replace(/(?<!\*)\*\*([^*\n]+)\*\*(?!\*)/g, (markup: string, keyword: string) =>
    keyword.trim() ? keyword : markup,
  );
}

/** 从原文左到右匹配字面术语，同一位置最长优先，同长度按表序；写入的读音不会再参与匹配。 */
export function applyPronunciationDict(text: string, rules?: readonly PronunciationRule[]): string {
  if (!rules?.length) return text;
  const ordered = rules.toSorted((a, b) => b.term.length - a.term.length);
  const alternatives = ordered.map(({ term, caseSensitive }) => {
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return caseSensitive ? `(${literal})` : `((?i:${literal}))`;
  });
  return text.replace(
    new RegExp(alternatives.join('|'), 'gu'),
    (term: string, ...matches: unknown[]) => {
      const index = matches.findIndex((match) => match !== undefined);
      return ordered[index]?.reading ?? term;
    },
  );
}

/**
 * 规划同轨后续片段的绝对位置，目标仍由调用方调整时长。totalDeltaTicks 是目标时长差。
 * 与定稿冲突时整组移位为空并列出阻挡片段；无效时长或无法保留本轨既有入点时抛错。
 */
export function planNarrationRetime(
  work: WorkDocument,
  clipId: string,
  newDurationTicks: number,
  strategy: NarrationRetimeStrategy,
): { commands: WorkCommand[]; blockedByLockedClipIds: string[]; totalDeltaTicks: number } {
  if (!Number.isSafeInteger(newDurationTicks) || newDurationTicks <= 0)
    throw new Error('旁白新时长必须为正整数刻度');
  const { clip, track } = locateClip(work, clipId);
  if (clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload.kind !== 'narration')
    throw new Error(`目标片段没有采用旁白候选 ${clipId}`);

  const ordered = resolveTimeline(work)
    .clips.filter(({ trackId }) => trackId === track.id)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const target = ordered.find((entry) => entry.clipId === clipId);
  if (!target) throw new Error(`时间轴缺少旁白片段 ${clipId}`);
  const { startTick, endTick } = target.range;
  const totalDeltaTicks = newDurationTicks - (endTick - startTick);
  const noMoves = (blockedByLockedClipIds: string[] = []) => ({
    commands: [],
    blockedByLockedClipIds,
    totalDeltaTicks,
  });
  if (clip.locks.locked && totalDeltaTicks !== 0) return noMoves([clipId]);
  if (totalDeltaTicks <= 0) return noMoves();

  let nextEnd = startTick + newDurationTicks;
  if (!Number.isSafeInteger(nextEnd)) throw new Error(`旁白新时长超出时间轴范围 ${clipId}`);
  let previousEnd = endTick;
  const following = ordered.filter(
    (entry) => entry.clipId !== clipId && entry.range.startTick >= startTick,
  );
  const ripple =
    strategy === 'ripple' && following.some((entry) => entry.range.startTick < nextEnd);
  const starts = new Map(ordered.map((entry) => [entry.clipId, entry.range.startTick]));
  for (const entry of following) {
    const range = entry.range;
    // 顺延保留原有停顿；压缩策略逐段用空白抵消新增时长，允许两段首尾相接。
    const gap = ripple ? Math.max(0, range.startTick - previousEnd) : 0;
    const nextStart = Math.max(range.startTick, nextEnd + gap);
    nextEnd = nextStart + (range.endTick - range.startTick);
    if (!Number.isSafeInteger(nextEnd)) throw new Error(`旁白顺延超出时间轴范围 ${entry.clipId}`);
    previousEnd = range.endTick;
    starts.set(entry.clipId, nextStart);
  }
  if (ordered.some((entry) => entry.range.startTick < startTick && entry.range.endTick > startTick))
    throw new Error(`重配旁白与同轨此前的片段重叠 ${clipId}`);

  const commands: WorkCommand[] = [];
  const original = resolveClipRanges(work);
  let current = original;
  let draft = work;
  // 先移动被挂靠的片段，再按最新绝对位置补齐跟随段的偏移，避免同一位移叠加两次。
  for (const id of original.ranges.keys()) {
    const desired = starts.get(id);
    if (desired === undefined || desired < startTick || id === clipId) continue;
    if (current.ranges.get(id)?.startTick === desired) continue;
    const command = {
      type: 'move_clip',
      clipId: id,
      trackId: track.id,
      startTick: desired,
    } as const;
    const next = applyCommandToCopy(draft, command);
    const locks = commandLockConflicts(draft, command, next);
    // 移动一个词锚可能连带改变其他轨道的定稿片段及其中的元素。
    if (locks.length) return noMoves([...new Set(locks.map((lock) => lock.clipId))]);
    commands.push(command);
    draft = next;
    current = resolveClipRanges(draft);
  }
  for (const [id, desired] of starts) {
    if (
      current.ranges.get(id)?.startTick !== desired ||
      (current.invalid.has(id) && !original.invalid.has(id))
    )
      throw new Error(`旁白重配无法维持片段的挂靠位置 ${id}`);
  }
  return { commands, blockedByLockedClipIds: [], totalDeltaTicks };
}

/** 批量配音完成后的主画排时提案。 */
export interface VisualSyncPlan {
  /** 在已完成旁白排时的作品上依次应用的移动和延长命令。 */
  commands: ProposedCommand[];
  /** 拦下整批排时的定稿片段，含跨轨挂靠的定稿元素所在片段。 */
  blockedByLockedClipIds: string[];
  /** 实际延长时长的主画片段。 */
  extendedMainClipIds: string[];
}

type TimelineClip = ResolvedTimeline['clips'][number];
type MainPlacement = Pick<TimelineClip, 'clipId' | 'trackId' | 'range'>;
type TransitionOverlap = { fromClipId: string; ticks: number };

function overlapTicks(a?: TickRange, b?: TickRange) {
  return a && b
    ? Math.max(0, Math.min(a.endTick, b.endTick) - Math.max(a.startTick, b.startTick))
    : 0;
}

/** 一句旁白只归属一次，优先选含中点的片段，再比较重叠；同分保留时间轴原序。 */
function findMainOwner(range: TickRange, orderedMain: readonly TimelineClip[]) {
  const middle = range.startTick + Math.floor((range.endTick - range.startTick) / 2);
  let best: TimelineClip | undefined;
  let bestOverlapTicks = 0;
  let bestContainsMiddle = false;
  for (const main of orderedMain) {
    const { startTick, endTick } = main.range;
    if (startTick >= range.endTick) break;
    const overlap = overlapTicks(range, main.range);
    const containsMiddle = startTick <= middle && middle < endTick;
    if (!overlap || (bestContainsMiddle && !containsMiddle)) continue;
    if (containsMiddle === bestContainsMiddle && overlap <= bestOverlapTicks) continue;
    best = main;
    bestOverlapTicks = overlap;
    bestContainsMiddle = containsMiddle;
  }
  return best;
}

/** 只延展仍需覆盖的新句尾，保留相邻间距及已有转场的重叠量。 */
function planMainRanges(
  mainTracks: readonly TimelineClip[][],
  voicesByMain: ReadonlyMap<string, TimelineClip[]>,
  transitions: readonly TransitionSpec[],
) {
  const placements: MainPlacement[] = [];
  const transitionOverlaps = new Map<string, TransitionOverlap>();
  for (const track of mainTracks) {
    if (!track.some(({ clipId }) => voicesByMain.has(clipId))) continue;
    let previousRange: TickRange | undefined;
    let earlierEndTick = 0;
    for (const [index, main] of track.entries()) {
      const { startTick: oldStartTick, endTick: oldEndTick } = main.range;
      const previous = track[index - 1];
      const oldOffset = oldStartTick - (previous?.range.endTick ?? 0);
      const overlappingTransition =
        previous &&
        oldOffset < 0 &&
        transitions.find(
          ({ fromClipId, toClipId }) => fromClipId === previous.clipId && toClipId === main.clipId,
        );
      const offset = overlappingTransition ? oldOffset : Math.max(0, oldOffset);
      const startTick = Math.max(oldStartTick, (previousRange?.endTick ?? 0) + offset);
      let endTick = startTick + (oldEndTick - oldStartTick);
      for (const voice of voicesByMain.get(main.clipId) ?? [])
        endTick = Math.max(endTick, voice.range.endTick);
      if (!Number.isSafeInteger(endTick)) throw new Error(`主画顺延超出刻度范围 ${main.clipId}`);
      if (overlappingTransition && previousRange) {
        if (
          startTick < previousRange.startTick ||
          previousRange.endTick - startTick !== -oldOffset ||
          endTick <= previousRange.endTick ||
          startTick < earlierEndTick
        )
          throw new Error(`主画顺延无法保留转场重叠 ${overlappingTransition.id}`);
        transitionOverlaps.set(main.clipId, {
          fromClipId: overlappingTransition.fromClipId,
          ticks: -oldOffset,
        });
      }
      placements.push({
        clipId: main.clipId,
        trackId: main.trackId,
        range: { startTick, endTick },
      });
      earlierEndTick = previousRange?.endTick ?? 0;
      previousRange = { startTick, endTick };
    }
  }
  return { placements, transitionOverlaps };
}

function planMainMoves(
  work: WorkDocument,
  placements: readonly MainPlacement[],
  current: ReturnType<typeof resolveClipRanges>,
) {
  const targetStarts = new Map(placements.map(({ clipId, range }) => [clipId, range.startTick]));
  const anchors = new Map(
    work.tracks.flatMap(({ clips }) => clips.map(({ id, anchor }) => [id, anchor?.targetClipId])),
  );
  const shifts = new Map<string, number>();
  const offsets = new Map<string, number>();
  // 解析区间已按挂靠先后排列。只写入扣除继承位移后的差值，避免同一次顺延叠加两次。
  for (const [clipId, range] of current.ranges) {
    const parentId = anchors.get(clipId);
    const inherited = parentId && !current.invalid.has(clipId) ? (shifts.get(parentId) ?? 0) : 0;
    const target = targetStarts.get(clipId);
    const shift = target === undefined ? inherited : target - range.startTick;
    shifts.set(clipId, shift);
    if (shift !== inherited) offsets.set(clipId, shift - inherited);
  }
  return placements.toReversed().flatMap(({ clipId, trackId }) => {
    const offsetTicks = offsets.get(clipId);
    return offsetTicks === undefined ? [] : [{ clipId, trackId, offsetTicks }];
  });
}

function addsMainOverlap(
  tracks: readonly TimelineClip[][],
  current: ReadonlyMap<string, TickRange>,
  next: ReadonlyMap<string, TickRange>,
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>,
) {
  return tracks.some((track) =>
    track.some(({ clipId }) => {
      const before = current.get(clipId);
      const after = next.get(clipId);
      if (before?.startTick === after?.startTick && before?.endTick === after?.endTick)
        return false;
      // 分步移动可能先拉开转场；之后只允许恢复原先规划的重叠量。
      return track.some(({ clipId: otherId }) => {
        if (otherId === clipId) return false;
        const intoClip = transitionOverlaps.get(clipId);
        const intoOther = transitionOverlaps.get(otherId);
        const allowed = intoClip?.fromClipId === otherId ? intoClip.ticks : 0;
        const reverseAllowed = intoOther?.fromClipId === clipId ? intoOther.ticks : 0;
        return (
          overlapTicks(after, next.get(otherId)) >
          Math.max(overlapTicks(before, current.get(otherId)), allowed, reverseAllowed)
        );
      });
    }),
  );
}

/**
 * 为同一作品旁白排时前后的快照规划绝对刻度命令，可按原旁白 ID 限定同步范围。
 * 只响应后延的句尾。画面保留原有时长、空白与转场重叠，定稿冲突会撤回整批命令。
 * 刻度越界或挂靠关系无法排出合法时间轴时抛错，输入快照始终不变。
 */
export function planVisualSyncToNarration(
  workBeforeVoiceRetime: WorkDocument,
  workAfterVoiceRetime: WorkDocument,
  affectedVoiceClipIds?: readonly string[],
): VisualSyncPlan {
  const before = resolveTimeline(workBeforeVoiceRetime).clips;
  const after = resolveTimeline(workAfterVoiceRetime).clips;
  const tracksAfter = new Map(workAfterVoiceRetime.tracks.map(({ id, kind }) => [id, kind]));
  const voicesAfter = new Map(
    after
      .filter(({ trackId }) => tracksAfter.get(trackId) === 'voice')
      .map((clip) => [clip.clipId, clip]),
  );
  const affected = affectedVoiceClipIds && new Set(affectedVoiceClipIds);
  const voiceTracks = new Set(
    workBeforeVoiceRetime.tracks.filter(({ kind }) => kind === 'voice').map(({ id }) => id),
  );
  const mainTracks = workBeforeVoiceRetime.tracks
    .filter(({ kind }) => kind === 'main')
    .map(({ id }) => before.filter(({ trackId }) => trackId === id).sort(byStartTick));
  const orderedMain = mainTracks.flat().sort(byStartTick);
  const voicesByMain = new Map<string, TimelineClip[]>();
  for (const voice of before) {
    if (!voiceTracks.has(voice.trackId) || (affected && !affected.has(voice.clipId))) continue;
    const updated = voicesAfter.get(voice.clipId);
    if (!updated || updated.range.endTick <= voice.range.endTick) continue;
    const owner = findMainOwner(voice.range, orderedMain);
    if (!owner) continue;
    const voices = voicesByMain.get(owner.clipId);
    if (voices) voices.push(updated);
    else voicesByMain.set(owner.clipId, [updated]);
  }
  const { placements, transitionOverlaps } = planMainRanges(
    mainTracks,
    voicesByMain,
    workBeforeVoiceRetime.transitions,
  );
  return applyVisualSyncPlan(
    workAfterVoiceRetime,
    mainTracks,
    placements,
    voicesByMain,
    transitionOverlaps,
  );
}

function byStartTick(a: TimelineClip, b: TimelineClip) {
  return a.range.startTick - b.range.startTick;
}

function applyVisualSyncPlan(
  work: WorkDocument,
  mainTracks: readonly TimelineClip[][],
  placements: readonly MainPlacement[],
  voicesByMain: ReadonlyMap<string, TimelineClip[]>,
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>,
): VisualSyncPlan {
  const commands: ProposedCommand[] = [];
  const blockedByLockedClipIds: string[] = [];
  const extendedMainClipIds: string[] = [];
  const result = { commands, blockedByLockedClipIds, extendedMainClipIds };
  if (!placements.length) return result;

  let draft = work;
  let current = resolveClipRanges(draft);
  function tryCommand(command: ProposedCommand): boolean {
    const checked = ProposedCommandSchema.parse(command);
    const next = applyCommandToCopy(draft, checked);
    const resolved = resolveClipRanges(next);
    if (addsMainOverlap(mainTracks, current.ranges, resolved.ranges, transitionOverlaps))
      return false;
    const locks = commandLockConflicts(draft, checked, next);
    // 连带移动其他轨道的定稿元素也撤回整组提案。
    if (locks.length) {
      blockedByLockedClipIds.push(...new Set(locks.map(({ clipId }) => clipId)));
      return true;
    }
    if ([...resolved.invalid].some((id) => !current.invalid.has(id))) return false;
    commands.push(checked);
    draft = next;
    current = resolved;
    return true;
  }

  // 优先从右侧腾空后再扩展；挂靠带动的多段移动若会占道，先尝试其他可落位的片段。
  const moves = planMainMoves(draft, placements, current);
  while (moves.length) {
    const moved = moves.findIndex(({ clipId, trackId, offsetTicks }) => {
      const range = current.ranges.get(clipId);
      if (!range) throw new Error(`缺少待同步的主画片段 ${clipId}`);
      const startTick = range.startTick + offsetTicks;
      if (startTick < 0 || !Number.isSafeInteger(range.endTick + offsetTicks)) return false;
      return tryCommand({ type: 'move_clip', clipId, trackId, startTick });
    });
    if (blockedByLockedClipIds.length) return { ...result, commands: [], extendedMainClipIds: [] };
    if (moved === -1) throw new Error('主画顺延无法在保留挂靠的同时避开重叠');
    moves.splice(moved, 1);
  }
  for (const { clipId, range } of placements) {
    const actual = current.ranges.get(clipId);
    if (actual?.startTick !== range.startTick || actual.endTick > range.endTick)
      throw new Error(`无法保留主画片段的计划入点或时长 ${clipId}`);
    if (actual.endTick === range.endTick) continue;
    if (!tryCommand({ type: 'trim_clip', clipId, range }))
      throw new Error(`延长主画会引起重叠或使挂靠失效 ${clipId}`);
    if (blockedByLockedClipIds.length) return { ...result, commands: [], extendedMainClipIds: [] };
    extendedMainClipIds.push(clipId);
  }
  const finalRanges = new Map(
    resolveTimeline(draft).clips.map(({ clipId, range }) => [clipId, range]),
  );
  for (const { clipId, range } of placements) {
    const final = finalRanges.get(clipId);
    if (final?.startTick !== range.startTick || final.endTick !== range.endTick)
      throw new Error(`主画同步结果偏离计划区间 ${clipId}`);
    for (const voice of voicesByMain.get(clipId) ?? []) {
      if ((finalRanges.get(voice.clipId)?.endTick ?? voice.range.endTick) > final.endTick)
        throw new Error(`主画顺延导致挂靠的旁白超出镜头尾点 ${voice.clipId}`);
    }
  }
  return result;
}
