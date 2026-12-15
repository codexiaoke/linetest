import type { NarrationWord } from '@linetest/contracts';
import { textEm } from '../core/geometry.js';
import {
  boundaryBreakTier,
  measureSpan,
  skipSeparators,
  visibleCharWeight,
  type BreakTier,
  type SubtitleAtom,
  type TextRange,
} from './tokenize.js';

/** 分配时间后的内部单屏结构，保留纯文本索引以便后续合并和双语对齐。 */
export interface SpanPage {
  readonly plainStart: number;
  readonly plainEnd: number;
  readonly startTick: number;
  readonly endTick: number;
}

interface MatchedWord {
  readonly plainStart: number;
  readonly plainEnd: number;
  readonly startTick: number;
  readonly endTick: number;
}

/** 切分优先级代价：显式换行 < 句末标点 < 句中标点 < 空白 < 字间硬切。 */
const BREAK_TIER_COST: Record<BreakTier, number> = {
  0: 0,
  1: 10,
  2: 120,
  3: 350,
  4: 900,
};
const SCREEN_BASE_COST = 300;
const UNDERFILL_WEIGHT = 60;

function clampTick(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function findLastContentIndex(atoms: readonly SubtitleAtom[], firstContent: number): number {
  let last = atoms.length - 1;
  while (last > firstContent && (atoms[last]?.isSpace || atoms[last]?.isNewline)) last--;
  return last;
}

interface PageDpState {
  readonly atoms: readonly SubtitleAtom[];
  readonly maxEmPerScreen: number;
  readonly maxLines: number;
  readonly dp: number[];
  readonly nextEnd: number[];
  readonly nextJump: number[];
}

function evaluatePageStart(state: PageDpState, i: number): void {
  const { atoms, maxEmPerScreen, maxLines, dp, nextEnd, nextJump } = state;
  const n = atoms.length;
  let em = 0;
  let lines = 1;
  let lastValidEnd = -1;
  for (let j = i; j < n; j++) {
    const atom = atoms[j];
    if (!atom) break;
    if (atom.isNewline) {
      lines++;
      if (lines > maxLines) break;
      continue;
    }
    em += atom.em;
    if (atom.isSpace) continue;
    // 单一不可切分原子即使超过宽度上限也允许独占一屏，确保英文单词与数字绝不被切断。
    if (lastValidEnd !== -1 && em > maxEmPerScreen) break;
    lastValidEnd = j;
    const jump = skipSeparators(atoms, j + 1);
    const tailCost = dp[jump] ?? Number.POSITIVE_INFINITY;
    if (!Number.isFinite(tailCost)) continue;
    const tierCost = jump >= n ? 0 : BREAK_TIER_COST[boundaryBreakTier(atoms, j, jump)];
    const fill = Math.min(1, em / Math.max(1, maxEmPerScreen));
    const underfill = (1 - fill) * (1 - fill) * UNDERFILL_WEIGHT;
    const total = SCREEN_BASE_COST + tierCost + underfill + tailCost;
    // 同代价时偏好前屏略饱满（经典字幕上宽下窄节奏，如 3 行切为 2+1 而非 1+2）。
    if (total <= (dp[i] ?? Number.POSITIVE_INFINITY) + 1e-9) {
      dp[i] = total;
      nextEnd[i] = j;
      nextJump[i] = jump;
    }
  }
}

function reconstructPageSpans(
  atoms: readonly SubtitleAtom[],
  firstContent: number,
  nextEnd: readonly number[],
  nextJump: readonly number[],
): TextRange[] {
  const n = atoms.length;
  const spans: TextRange[] = [];
  let cursor = firstContent;
  while (cursor < n) {
    const endIdx = nextEnd[cursor] ?? -1;
    const jump = nextJump[cursor] ?? n;
    if (endIdx < cursor) {
      const fallback = atoms[cursor];
      if (fallback && !fallback.isSpace && !fallback.isNewline) {
        spans.push({ start: fallback.start, end: fallback.end });
      }
      cursor = skipSeparators(atoms, cursor + 1);
      continue;
    }
    const head = atoms[cursor];
    const tail = atoms[endIdx];
    if (head && tail) spans.push({ start: head.start, end: tail.end });
    cursor = jump;
  }
  return spans;
}

/** 使用确定性动态规划将超出单屏预算的原子序列切分为若干屏，严格遵循标点优先级并均衡各屏字宽。 */
export function splitAtomsIntoPages(
  atoms: readonly SubtitleAtom[],
  maxEmPerScreen: number,
  maxLines: number,
): TextRange[] {
  const firstContent = skipSeparators(atoms, 0);
  if (firstContent >= atoms.length) return [];
  const lastContent = findLastContentIndex(atoms, firstContent);
  const whole = measureSpan(atoms, firstContent, lastContent);
  if (whole.em <= maxEmPerScreen && whole.lines <= maxLines) {
    const head = atoms[firstContent];
    const tail = atoms[lastContent];
    return head && tail ? [{ start: head.start, end: tail.end }] : [];
  }
  const n = atoms.length;
  const dp = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY);
  const nextEnd = new Array<number>(n + 1).fill(-1);
  const nextJump = new Array<number>(n + 1).fill(n);
  dp[n] = 0;
  const state: PageDpState = { atoms, maxEmPerScreen, maxLines, dp, nextEnd, nextJump };
  for (let i = n - 1; i >= 0; i--) {
    const startIdx = skipSeparators(atoms, i);
    if (startIdx >= n) {
      dp[i] = 0;
      nextJump[i] = n;
    } else if (startIdx !== i) {
      dp[i] = dp[startIdx] ?? Number.POSITIVE_INFINITY;
      nextEnd[i] = nextEnd[startIdx] ?? -1;
      nextJump[i] = nextJump[startIdx] ?? n;
    } else {
      evaluatePageStart(state, i);
    }
  }
  return reconstructPageSpans(atoms, firstContent, nextEnd, nextJump);
}

function matchWordsToPlain(
  plain: string,
  words: readonly NarrationWord[] | undefined,
  clipStart: number,
  clipEnd: number,
): MatchedWord[] {
  if (!words?.length) return [];
  const matched: MatchedWord[] = [];
  let cursor = 0;
  for (const word of words) {
    const token = word.text;
    let pos = plain.indexOf(token, cursor);
    let len = token.length;
    if (pos < 0) {
      const trimmed = token.trim();
      if (trimmed) {
        pos = plain.indexOf(trimmed, cursor);
        len = trimmed.length;
      }
    }
    if (pos < 0) continue;
    const startTick = clampTick(clipStart + word.startTick, clipStart, clipEnd);
    const endTick = clampTick(clipStart + word.endTick, startTick, clipEnd);
    matched.push({ plainStart: pos, plainEnd: pos + len, startTick, endTick });
    cursor = pos + len;
  }
  return matched;
}

/** 通过词级锚点在纯文本偏移处求取单调绝对刻度，未覆盖标点或尾部区间做分段线性插值。 */
function tickAtPlainOffset(
  offset: number,
  plainLength: number,
  matchedWords: readonly MatchedWord[],
  clipEnd: number,
): number {
  for (const word of matchedWords) {
    if (offset >= word.plainStart && offset < word.plainEnd) {
      const span = Math.max(1, word.plainEnd - word.plainStart);
      const ratio = (offset - word.plainStart) / span;
      return Math.round(word.startTick + (word.endTick - word.startTick) * ratio);
    }
    if (word.plainStart >= offset) return word.startTick;
  }
  const last = matchedWords.at(-1);
  if (!last || last.plainEnd >= plainLength) return clipEnd;
  const ratio = (offset - last.plainEnd) / Math.max(1, plainLength - last.plainEnd);
  return Math.round(last.endTick + (clipEnd - last.endTick) * clampTick(ratio, 0, 1));
}

function wordBoundaryTick(
  plainLength: number,
  nextSpan: TextRange,
  matchedWords: readonly MatchedWord[],
  safeEnd: number,
): number {
  const firstInNext = matchedWords.find((w) => w.plainStart >= nextSpan.start);
  const spanningWord = matchedWords.find(
    (w) => w.plainStart < nextSpan.start && w.plainEnd > nextSpan.start,
  );
  if (spanningWord) {
    const ratio =
      (nextSpan.start - spanningWord.plainStart) /
      Math.max(1, spanningWord.plainEnd - spanningWord.plainStart);
    return Math.round(
      spanningWord.startTick + (spanningWord.endTick - spanningWord.startTick) * ratio,
    );
  }
  if (firstInNext && firstInNext.plainStart < nextSpan.end) return firstInNext.startTick;
  return tickAtPlainOffset(nextSpan.start, plainLength, matchedWords, safeEnd);
}

/** `assignPageTimings` 的入参。 */
export interface AssignPageTimingsInput {
  readonly plain: string;
  readonly spans: readonly TextRange[];
  readonly words: readonly NarrationWord[] | undefined;
  readonly clipStart: number;
  readonly clipEnd: number;
}

/** 为各屏分配连续且无重叠的绝对时间区间：优先对齐词级时间戳，无词表时按字数比例分配。 */
export function assignPageTimings(input: AssignPageTimingsInput): SpanPage[] {
  const { plain, spans, words, clipStart, clipEnd } = input;
  if (!spans.length) return [];
  const safeEnd = Math.max(clipStart + 1, clipEnd);
  if (spans.length === 1) {
    const only = spans[0];
    return only
      ? [{ plainStart: only.start, plainEnd: only.end, startTick: clipStart, endTick: safeEnd }]
      : [];
  }
  const matchedWords = matchWordsToPlain(plain, words, clipStart, safeEnd);
  const boundaries: number[] = [clipStart];
  if (matchedWords.length > 0) {
    for (let i = 1; i < spans.length; i++) {
      const nextSpan = spans[i];
      if (!nextSpan) continue;
      const tick = wordBoundaryTick(plain.length, nextSpan, matchedWords, safeEnd);
      boundaries.push(clampTick(tick, clipStart, safeEnd));
    }
  } else {
    const weights = spans.map((s) => visibleCharWeight(plain, s.start, s.end));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let cumulative = 0;
    for (let i = 0; i < spans.length - 1; i++) {
      cumulative += weights[i] ?? 1;
      const tick = clipStart + Math.round(((safeEnd - clipStart) * cumulative) / totalWeight);
      boundaries.push(clampTick(tick, clipStart, safeEnd));
    }
  }
  boundaries.push(safeEnd);
  // 保证时间边界单调不减，每屏尽量保有至少 1 tick 时长。
  const duration = safeEnd - clipStart;
  for (let i = 1; i < boundaries.length - 1; i++) {
    const prev = boundaries[i - 1] ?? clipStart;
    const remaining = boundaries.length - 1 - i;
    const minAllowed = duration >= spans.length ? prev + 1 : prev;
    const maxAllowed = duration >= spans.length ? safeEnd - remaining : safeEnd;
    boundaries[i] = clampTick(boundaries[i] ?? prev, minAllowed, Math.max(minAllowed, maxAllowed));
  }
  return spans.map((span, index) => ({
    plainStart: span.start,
    plainEnd: span.end,
    startTick: boundaries[index] ?? clipStart,
    endTick: boundaries[index + 1] ?? safeEnd,
  }));
}

function findShortestPageIndex(pages: readonly SpanPage[], minDurationTicks: number): number {
  let shortestIndex = -1;
  let shortestDuration = minDurationTicks;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page) continue;
    const duration = page.endTick - page.startTick;
    if (duration < shortestDuration) {
      shortestDuration = duration;
      shortestIndex = i;
    }
  }
  return shortestIndex;
}

function shouldMergeWithLeft(
  plain: string,
  current: SpanPage,
  left: SpanPage | undefined,
  right: SpanPage | undefined,
): boolean {
  if (!left || !right) return left !== undefined;
  const leftEm = textEm(plain.slice(left.plainStart, current.plainEnd));
  const rightEm = textEm(plain.slice(current.plainStart, right.plainEnd));
  if (Math.abs(leftEm - rightEm) > 1e-6) return leftEm <= rightEm;
  return left.endTick - left.startTick <= right.endTick - right.startTick;
}

/** 将短于最短停留时长的屏合并到相邻更紧凑的屏，避免快速闪屏。 */
export function mergeShortPages(
  plain: string,
  pages: readonly SpanPage[],
  minDurationTicks: number,
): SpanPage[] {
  if (pages.length <= 1 || minDurationTicks <= 0) return [...pages];
  const result: SpanPage[] = [...pages];
  while (result.length > 1) {
    const shortestIndex = findShortestPageIndex(result, minDurationTicks);
    const current = shortestIndex >= 0 ? result[shortestIndex] : undefined;
    if (!current) break;
    const left = shortestIndex > 0 ? result[shortestIndex - 1] : undefined;
    const right = shortestIndex < result.length - 1 ? result[shortestIndex + 1] : undefined;
    if (shouldMergeWithLeft(plain, current, left, right) && left) {
      result.splice(shortestIndex - 1, 2, {
        plainStart: left.plainStart,
        plainEnd: current.plainEnd,
        startTick: left.startTick,
        endTick: current.endTick,
      });
    } else if (right) {
      result.splice(shortestIndex, 2, {
        plainStart: current.plainStart,
        plainEnd: right.plainEnd,
        startTick: current.startTick,
        endTick: right.endTick,
      });
    } else {
      break;
    }
  }
  return result;
}
