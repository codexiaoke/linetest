import type {
  NarrationRetimeStrategy,
  PronunciationRule,
  Track,
  WorkCommand,
  WorkDocument,
} from '@linetest/contracts';
import { applyCommandToCopy } from './command-draft.js';
import { commandLockConflicts } from './command-locks.js';
import { resolveClipRanges, resolveTimeline } from './timeline-resolver.js';
import { locateClip } from './work-lookup.js';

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

type AudioTrack = Pick<Track, 'id' | 'kind' | 'muted' | 'solo'>;

/** 只有人声和音频轨参与混音，已静音的独奏轨仍会屏蔽其他非独奏轨。 */
export function isTrackAudible(tracks: readonly AudioTrack[], trackId: string): boolean {
  const audioTracks = tracks.filter(({ kind }) => kind === 'voice' || kind === 'audio');
  const track = audioTracks.find(({ id }) => id === trackId);
  return !!track && !track.muted && (track.solo === true || !audioTracks.some(({ solo }) => solo));
}

/** 返回发声轨道的增益（dB），不存在、非音轨或不发声时返回 null。 */
export function effectiveTrackGainDb(
  tracks: readonly (AudioTrack & Pick<Track, 'gainDb'>)[],
  trackId: string,
): number | null {
  return isTrackAudible(tracks, trackId)
    ? (tracks.find(({ id }) => id === trackId)?.gainDb ?? 0)
    : null;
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
