import {
  type NarrationRetimeStrategy,
  type PronunciationRule,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { applyCommandToCopy } from '../commands/command-draft.js';
import { commandLockConflicts } from '../commands/command-locks.js';
import { resolveClipRanges, resolveTimeline } from '../timeline/timeline-resolver.js';
import { locateClip } from '../timeline/work-lookup.js';

export { effectiveTrackGainDb, isTrackAudible } from '../commands/command-locks.js';
export {
  MIN_MAIN_CLIP_DURATION_TICKS,
  POINT_SFX_MAX_DURATION_TICKS,
  planVisualSyncToNarration,
  type BeatsNeedRealignDetail,
  type ClampedMainClip,
  type VisualSyncOptions,
  type VisualSyncPlan,
} from './narration-visual-sync.js';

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

interface RetimeEntry {
  clipId: string;
  range: { startTick: number; endTick: number };
}

function computeRetimeStarts(
  ordered: readonly RetimeEntry[],
  target: RetimeEntry,
  newDurationTicks: number,
  strategy: NarrationRetimeStrategy,
): Map<string, number> {
  const { startTick, endTick } = target.range;
  const totalDeltaTicks = newDurationTicks - (endTick - startTick);
  let nextEnd = startTick + newDurationTicks;
  if (!Number.isSafeInteger(nextEnd)) throw new Error(`旁白新时长超出时间轴范围 ${target.clipId}`);
  let previousEnd = endTick;
  const following = ordered.filter(
    (entry) => entry.clipId !== target.clipId && entry.range.startTick >= startTick,
  );
  const isShrink = totalDeltaTicks < 0;
  const ripple =
    strategy === 'ripple' &&
    (isShrink || following.some((entry) => entry.range.startTick < nextEnd));
  const starts = new Map(ordered.map((entry) => [entry.clipId, entry.range.startTick]));
  for (const entry of following) {
    const range = entry.range;
    const nextStart = isShrink
      ? range.startTick < previousEnd
        ? Math.max(range.startTick, nextEnd)
        : nextEnd + (range.startTick - previousEnd)
      : Math.max(
          range.startTick,
          nextEnd + (ripple ? Math.max(0, range.startTick - previousEnd) : 0),
        );
    nextEnd = nextStart + (range.endTick - range.startTick);
    if (!Number.isSafeInteger(nextEnd)) throw new Error(`旁白顺延超出时间轴范围 ${entry.clipId}`);
    previousEnd = range.endTick;
    starts.set(entry.clipId, nextStart);
  }
  return starts;
}

function buildRetimeMoveCommands(
  work: WorkDocument,
  params: { trackId: string; clipId: string; startTick: number },
  starts: ReadonlyMap<string, number>,
): { commands: WorkCommand[]; blockedByLockedClipIds: string[] } {
  const commands: WorkCommand[] = [];
  const original = resolveClipRanges(work);
  let current = original;
  let draft = work;
  // 先移动被挂靠的片段，再按最新绝对位置补齐跟随段的偏移，避免同一位移叠加两次。
  for (const id of original.ranges.keys()) {
    const desired = starts.get(id);
    if (desired === undefined || desired < params.startTick || id === params.clipId) continue;
    if (current.ranges.get(id)?.startTick === desired) continue;
    const command = {
      type: 'move_clip',
      clipId: id,
      trackId: params.trackId,
      startTick: desired,
    } as const;
    const next = applyCommandToCopy(draft, command);
    const locks = commandLockConflicts(draft, command, next);
    // 移动一个词锚可能连带改变其他轨道的定稿片段及其中的元素。
    if (locks.length) {
      return {
        commands: [],
        blockedByLockedClipIds: [...new Set(locks.map((lock) => lock.clipId))],
      };
    }
    commands.push(command);
    draft = next;
    current = resolveClipRanges(draft);
  }
  for (const [id, desired] of starts) {
    const lostAnchor = current.invalid.has(id) && !original.invalid.has(id);
    if (current.ranges.get(id)?.startTick !== desired || lostAnchor) {
      throw new Error(`旁白重配无法维持片段的挂靠位置 ${id}`);
    }
  }
  return { commands, blockedByLockedClipIds: [] };
}

/**
 * 规划同轨后续片段的绝对位置，目标仍由调用方调整时长。`totalDeltaTicks` 是目标时长差。
 * - 变长时：`ripple` 顺延并保留原有句间停顿，`compress_gaps` 先吃掉空白再顺延溢出量；
 * - 变短时：`ripple` 整体前移收拢多出空白并保留原有句间停顿，`compress_gaps` 不前移以维持总长；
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
  if (clip.locks.locked && totalDeltaTicks !== 0) {
    return { commands: [], blockedByLockedClipIds: [clipId], totalDeltaTicks };
  }
  // 保持总长的 compress_gaps 策略在变短时不前移后段，多出的空白留在句尾。
  if (totalDeltaTicks === 0 || (totalDeltaTicks < 0 && strategy === 'compress_gaps')) {
    return { commands: [], blockedByLockedClipIds: [], totalDeltaTicks };
  }
  const starts = computeRetimeStarts(ordered, target, newDurationTicks, strategy);
  if (ordered.some((entry) => entry.range.startTick < startTick && entry.range.endTick > startTick))
    throw new Error(`重配旁白与同轨此前的片段重叠 ${clipId}`);

  const moved = buildRetimeMoveCommands(work, { trackId: track.id, clipId, startTick }, starts);
  return { ...moved, totalDeltaTicks };
}
