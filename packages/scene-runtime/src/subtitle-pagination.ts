import { TICKS_PER_SECOND, type AspectRatio, type NarrationWord } from '@linetest/contracts';
import { textEm } from './geometry.js';

/** 不同画幅下的默认字幕分屏预算：以中文字宽 1 em 计，确保 1080p 下字号保持可读不压扁。 */
export const SUBTITLE_PAGINATION_LIMITS = {
  /** 16:9 横屏每屏约 24 个中文字宽，最多 2 行；1080p 安全区内可保持 48.6px 影院字号。 */
  '16:9': { maxEmPerScreen: 24, maxLines: 2 },
  /** 9:16 竖屏安全区约为横屏一半（885.6 / 1728），每屏约 13 个中文字宽，最多 2 行。 */
  '9:16': { maxEmPerScreen: 13, maxLines: 2 },
} as const;

/** 单屏最短停留时长（0.8 秒 = 48,000 ticks），短于此阈值的屏会与相邻屏合并以避免闪屏。 */
export const MIN_SUBTITLE_PAGE_DURATION_TICKS = Math.round(0.8 * TICKS_PER_SECOND);

/** 1080p 基准下的最小可读字号比例（40px / 1080px），横竖屏均按画幅短边等比换算。 */
export const SUBTITLE_MIN_FONT_RATIO = 40 / 1080;

/** 单屏字幕分屏结果，保留行内 `**高亮**` 标记并在绝对刻度区间内左闭右开生效。 */
export interface SubtitlePage {
  /** 本屏主字幕文本，被跨屏拆开的 `**高亮**` 会在两屏分别闭合。 */
  readonly text: string;
  /** 可选双语副文，仅输入提供非空 `secondaryText` 且本屏分得内容时存在。 */
  readonly secondaryText?: string;
  /** 本屏起始绝对刻度（包含）。 */
  readonly startTick: number;
  /** 本屏结束绝对刻度（不含）。 */
  readonly endTick: number;
}

/** 字幕分屏纯函数入参；所有刻度均为整数 Tick，词级时间戳相对于片段起点 `startTick`。 */
export interface PaginateSubtitleInput {
  /** 旁白主文本，可含 `**关键词**` 行内高亮标记与显式换行。 */
  readonly text: string;
  /** 可选双语副文，会按主文本屏数与标点或字数比例同步切分。 */
  readonly secondaryText?: string | undefined;
  /** 可选词级时间戳列表，刻度相对于本片段的 `startTick`。 */
  readonly words?: readonly NarrationWord[] | undefined;
  /** 片段在时间轴上的起始绝对刻度。 */
  readonly startTick: number;
  /** 片段在时间轴上的结束绝对刻度。 */
  readonly endTick: number;
  /** 目标画幅，决定每屏宽度上限。 */
  readonly aspectRatio: AspectRatio;
  /** 可选覆盖每屏最大折算字宽（em）。 */
  readonly maxEmPerScreen?: number | undefined;
  /** 可选覆盖每屏最大行数。 */
  readonly maxLines?: number | undefined;
  /** 可选覆盖单屏最短停留时长（ticks）。 */
  readonly minPageDurationTicks?: number | undefined;
}

interface TextRange {
  readonly start: number;
  readonly end: number;
}

interface ParsedMarkup {
  readonly plain: string;
  readonly highlights: readonly TextRange[];
}

type BreakTier = 0 | 1 | 2 | 3 | 4;

interface Atom {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly em: number;
  readonly isNewline: boolean;
  readonly isSpace: boolean;
  readonly breakTier: BreakTier;
}

interface SpanPage {
  readonly plainStart: number;
  readonly plainEnd: number;
  readonly startTick: number;
  readonly endTick: number;
}

const SENTENCE_END_PUNCT_RE = /^[。！？；.!?;]$/;
const CLAUSE_PUNCT_RE = /^[，、：,:—–]$/;
const CLOSING_PUNCT_RE = /^[。！？；，、：.,!?;:）)】》」』”’\]}>…%]$/;
const OPENING_PUNCT_RE = /^[（(【《「『“‘[{<]$/;
// 英文单词、数字（含小数、千分位、比值、百分比、连字符与缩写）视作不可切分原子。
const ATOM_TOKEN_RE = /\n|[ \t]+|[A-Za-z0-9]+(?:(?:[._:/,'’-]|:\/\/)[A-Za-z0-9]+)*%?|——|[\s\S]/gu;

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

/** 归一化换行并解析成对 `**高亮**` 区间，保留可见纯文本与高亮偏移以便无损重闭合。 */
function parseHighlightMarkup(raw: string): ParsedMarkup {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/\n[ \t]*\n+/g, '\n');
  let plain = '';
  let cursor = 0;
  const highlights: TextRange[] = [];
  for (const match of normalized.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    const [markup, value] = match;
    if (!value?.trim()) continue;
    plain += normalized.slice(cursor, match.index);
    highlights.push({ start: plain.length, end: plain.length + value.length });
    plain += value;
    cursor = match.index + markup.length;
  }
  plain += normalized.slice(cursor);
  return { plain, highlights };
}

function trimSliceBounds(text: string, start: number, end: number): TextRange {
  let left = start;
  let right = end;
  while (left < right && (text[left] === ' ' || text[left] === '\t' || text[left] === '\n')) left++;
  while (
    right > left &&
    (text[right - 1] === ' ' || text[right - 1] === '\t' || text[right - 1] === '\n')
  )
    right--;
  return { start: left, end: right };
}

function trimHorizontalBounds(text: string, start: number, end: number): TextRange {
  let left = start;
  let right = end;
  while (left < right && (text[left] === ' ' || text[left] === '\t')) left++;
  while (right > left && (text[right - 1] === ' ' || text[right - 1] === '\t')) right--;
  return { start: left, end: right };
}

/** 按纯文本区间重建 `**高亮**` 标记，跨行或跨屏的高亮在每行每屏内独立闭合。 */
function reconstructHighlightMarkup(
  plain: string,
  highlights: readonly TextRange[],
  start: number,
  end: number,
): string {
  const outer = trimSliceBounds(plain, start, end);
  if (outer.start >= outer.end) return '';
  const lines: string[] = [];
  let lineStart = outer.start;
  while (lineStart <= outer.end) {
    const nl = plain.indexOf('\n', lineStart);
    const lineEnd = nl === -1 || nl > outer.end ? outer.end : nl;
    const trimmed = trimHorizontalBounds(plain, lineStart, lineEnd);
    if (trimmed.start < trimmed.end) {
      let out = '';
      let cursor = trimmed.start;
      for (const h of highlights) {
        if (h.end <= cursor) continue;
        if (h.start >= trimmed.end) break;
        const inner = trimHorizontalBounds(
          plain,
          Math.max(trimmed.start, h.start),
          Math.min(trimmed.end, h.end),
        );
        if (inner.start >= inner.end) continue;
        out += plain.slice(cursor, inner.start);
        out += '**' + plain.slice(inner.start, inner.end) + '**';
        cursor = inner.end;
      }
      out += plain.slice(cursor, trimmed.end);
      lines.push(out);
    }
    if (nl === -1 || nl >= outer.end) break;
    lineStart = nl + 1;
  }
  return lines.join('\n');
}

function classifyTokenBreakTier(token: string): BreakTier {
  if (token === '\n') return 0;
  if (SENTENCE_END_PUNCT_RE.test(token)) return 1;
  if (CLAUSE_PUNCT_RE.test(token) || token === '——') return 2;
  if (/^[ \t]+$/.test(token)) return 3;
  return 4;
}

/** 将纯文本切分为不可拆原子，并绑定前置开括号与后置闭标点，避免行首/行尾出现孤立标点。 */
function tokenizePlainText(plain: string): Atom[] {
  const raw: Atom[] = [];
  for (const match of plain.matchAll(ATOM_TOKEN_RE)) {
    const token = match[0];
    const start = match.index;
    const end = start + token.length;
    const isNewline = token === '\n';
    const isSpace = !isNewline && /^[ \t]+$/.test(token);
    raw.push({
      start,
      end,
      text: token,
      em: isNewline ? 0 : textEm(token),
      isNewline,
      isSpace,
      breakTier: classifyTokenBreakTier(token),
    });
  }
  // 将后置闭标点粘附到前一个正文原子，并保留更强的断句标点优先级（如 `。”` 继承 `。` 的句末优先级）。
  const afterClosing: Atom[] = [];
  for (const atom of raw) {
    const prev = afterClosing.at(-1);
    if (
      prev &&
      !prev.isNewline &&
      !prev.isSpace &&
      !atom.isNewline &&
      !atom.isSpace &&
      CLOSING_PUNCT_RE.test(atom.text)
    ) {
      afterClosing[afterClosing.length - 1] = {
        start: prev.start,
        end: atom.end,
        text: prev.text + atom.text,
        em: prev.em + atom.em,
        isNewline: false,
        isSpace: false,
        breakTier: Math.min(prev.breakTier, atom.breakTier) as BreakTier,
      };
    } else {
      afterClosing.push(atom);
    }
  }
  // 将前置开括号/引号粘附到后一个正文原子，避免屏尾悬挂孤立开括号。
  const merged: Atom[] = [];
  for (let i = 0; i < afterClosing.length; i++) {
    const atom = afterClosing[i];
    if (!atom) continue;
    if (OPENING_PUNCT_RE.test(atom.text)) {
      const next = afterClosing[i + 1];
      if (next && !next.isNewline && !next.isSpace) {
        merged.push({
          start: atom.start,
          end: next.end,
          text: atom.text + next.text,
          em: atom.em + next.em,
          isNewline: false,
          isSpace: false,
          breakTier: next.breakTier,
        });
        i++;
        continue;
      }
    }
    merged.push(atom);
  }
  return merged;
}

function skipSeparators(atoms: readonly Atom[], from: number): number {
  let index = from;
  while (index < atoms.length && (atoms[index]?.isSpace || atoms[index]?.isNewline)) index++;
  return index;
}

function boundaryBreakTier(
  atoms: readonly Atom[],
  endAtomIndex: number,
  nextStart: number,
): BreakTier {
  let sawNewline = false;
  let sawSpace = false;
  for (let k = endAtomIndex + 1; k < nextStart; k++) {
    const sep = atoms[k];
    if (sep?.isNewline) sawNewline = true;
    else if (sep?.isSpace) sawSpace = true;
  }
  if (sawNewline) return 0;
  const endTier = atoms[endAtomIndex]?.breakTier ?? 4;
  if (endTier <= 2) return endTier;
  if (sawSpace) return 3;
  return 4;
}

/** 计算区间内折算宽度与显式行数；不含首尾空白。 */
function measureSpan(atoms: readonly Atom[], startIdx: number, endIdx: number) {
  let em = 0;
  let lines = 1;
  for (let k = startIdx; k <= endIdx; k++) {
    const atom = atoms[k];
    if (!atom) continue;
    if (atom.isNewline) lines++;
    else em += atom.em;
  }
  return { em, lines };
}

/** 使用确定性动态规划将超出单屏预算的原子序列切分为若干屏，严格遵循标点优先级并均衡各屏字宽。 */
function splitAtomsIntoPages(
  atoms: readonly Atom[],
  maxEmPerScreen: number,
  maxLines: number,
): TextRange[] {
  const firstContent = skipSeparators(atoms, 0);
  if (firstContent >= atoms.length) return [];
  let lastContent = atoms.length - 1;
  while (
    lastContent > firstContent &&
    (atoms[lastContent]?.isSpace || atoms[lastContent]?.isNewline)
  )
    lastContent--;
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

  for (let i = n - 1; i >= 0; i--) {
    const startIdx = skipSeparators(atoms, i);
    if (startIdx >= n) {
      dp[i] = 0;
      nextJump[i] = n;
      continue;
    }
    if (startIdx !== i) {
      dp[i] = dp[startIdx] ?? Number.POSITIVE_INFINITY;
      nextEnd[i] = nextEnd[startIdx] ?? -1;
      nextJump[i] = nextJump[startIdx] ?? n;
      continue;
    }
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

  const spans: TextRange[] = [];
  let cursor = firstContent;
  while (cursor < n) {
    const endIdx = nextEnd[cursor] ?? -1;
    const jump = nextJump[cursor] ?? n;
    if (endIdx < cursor) {
      const fallback = atoms[cursor];
      if (fallback && !fallback.isSpace && !fallback.isNewline)
        spans.push({ start: fallback.start, end: fallback.end });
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

function visibleCharWeight(plain: string, start: number, end: number): number {
  let count = 0;
  for (const ch of plain.slice(start, end)) {
    if (!/\s/.test(ch)) count++;
  }
  return Math.max(1, count);
}

interface MatchedWord {
  readonly plainStart: number;
  readonly plainEnd: number;
  readonly startTick: number;
  readonly endTick: number;
}

function clampTick(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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
  // 若切点正好落在一词之后且下一词从该处或之后开始，直接对齐到下一词起点避免切屏过早或闪空。
  for (const word of matchedWords) {
    if (offset >= word.plainStart && offset < word.plainEnd) {
      const span = Math.max(1, word.plainEnd - word.plainStart);
      const ratio = (offset - word.plainStart) / span;
      return Math.round(word.startTick + (word.endTick - word.startTick) * ratio);
    }
    if (word.plainStart >= offset) {
      // 检查上一词与当前词之间是否仅隔标点或空白，若是则直接对齐到当前词起播时刻。
      return word.startTick;
    }
  }
  const last = matchedWords.at(-1);
  if (!last || last.plainEnd >= plainLength) return clipEnd;
  const ratio = (offset - last.plainEnd) / Math.max(1, plainLength - last.plainEnd);
  return Math.round(last.endTick + (clipEnd - last.endTick) * clampTick(ratio, 0, 1));
}

/** 为各屏分配连续且无重叠的绝对时间区间：优先对齐词级时间戳，无词表时按字数比例分配。 */
function assignPageTimings(
  plain: string,
  spans: readonly TextRange[],
  words: readonly NarrationWord[] | undefined,
  clipStart: number,
  clipEnd: number,
): SpanPage[] {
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
      const prevSpan = spans[i - 1];
      if (!nextSpan || !prevSpan) continue;
      // 查找第一个落入下一屏的词；若两屏均有词且词间存在短停顿，边界对齐到下一屏首词起点。
      const firstInNext = matchedWords.find((w) => w.plainStart >= nextSpan.start);
      const spanningWord = matchedWords.find(
        (w) => w.plainStart < nextSpan.start && w.plainEnd > nextSpan.start,
      );
      let tick: number;
      if (spanningWord) {
        const ratio =
          (nextSpan.start - spanningWord.plainStart) /
          Math.max(1, spanningWord.plainEnd - spanningWord.plainStart);
        tick = Math.round(
          spanningWord.startTick + (spanningWord.endTick - spanningWord.startTick) * ratio,
        );
      } else if (firstInNext && firstInNext.plainStart < nextSpan.end) {
        tick = firstInNext.startTick;
      } else {
        tick = tickAtPlainOffset(nextSpan.start, plain.length, matchedWords, safeEnd);
      }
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

/** 将短于最短停留时长的屏合并到相邻更紧凑的屏，避免快速闪屏。 */
function mergeShortPages(
  plain: string,
  pages: readonly SpanPage[],
  minDurationTicks: number,
): SpanPage[] {
  if (pages.length <= 1 || minDurationTicks <= 0) return [...pages];
  const result: SpanPage[] = [...pages];
  while (result.length > 1) {
    let shortestIndex = -1;
    let shortestDuration = minDurationTicks;
    for (let i = 0; i < result.length; i++) {
      const page = result[i];
      if (!page) continue;
      const duration = page.endTick - page.startTick;
      if (duration < shortestDuration) {
        shortestDuration = duration;
        shortestIndex = i;
      }
    }
    if (shortestIndex === -1) break;
    const current = result[shortestIndex];
    if (!current) break;
    const left = shortestIndex > 0 ? result[shortestIndex - 1] : undefined;
    const right = shortestIndex < result.length - 1 ? result[shortestIndex + 1] : undefined;
    let mergeWithLeft: boolean;
    if (left && right) {
      const leftEm = textEm(plain.slice(left.plainStart, current.plainEnd));
      const rightEm = textEm(plain.slice(current.plainStart, right.plainEnd));
      if (Math.abs(leftEm - rightEm) > 1e-6) mergeWithLeft = leftEm <= rightEm;
      else mergeWithLeft = left.endTick - left.startTick <= right.endTick - right.startTick;
    } else {
      mergeWithLeft = left !== undefined;
    }
    if (mergeWithLeft && left) {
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

function splitClausesByTier(atoms: readonly Atom[], maxTier: BreakTier): TextRange[] | undefined {
  const first = skipSeparators(atoms, 0);
  if (first >= atoms.length) return undefined;
  const clauses: TextRange[] = [];
  let start = first;
  for (let i = first; i < atoms.length; i++) {
    const atom = atoms[i];
    if (!atom || atom.isSpace || atom.isNewline) continue;
    const next = skipSeparators(atoms, i + 1);
    const tier = next >= atoms.length ? 0 : boundaryBreakTier(atoms, i, next);
    if (next >= atoms.length || tier <= maxTier) {
      const head = atoms[start];
      if (head) clauses.push({ start: head.start, end: atom.end });
      start = next;
    }
  }
  return clauses;
}

/** 按主字幕的屏数与字数比例同步切分双语副文：标点子句数恰好对齐时直接对齐，否则按比例择优切分。 */
function splitSecondaryText(
  secondaryText: string,
  pageWeights: readonly number[],
): (string | undefined)[] {
  const count = pageWeights.length;
  if (count <= 0) return [];
  const parsed = parseHighlightMarkup(secondaryText);
  if (!parsed.plain) return new Array<string | undefined>(count).fill(undefined);
  if (count === 1) {
    const text = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      0,
      parsed.plain.length,
    );
    return [text || undefined];
  }

  const atoms = tokenizePlainText(parsed.plain);
  const contentIndices: number[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    if (atom && !atom.isSpace && !atom.isNewline) contentIndices.push(i);
  }
  if (!contentIndices.length) return new Array<string | undefined>(count).fill(undefined);

  // 优先检查句末标点或句中标点切出的子句数是否恰好与主字幕屏数一致。
  for (const tier of [1, 2] as const) {
    const clauses = splitClausesByTier(atoms, tier);
    if (clauses && clauses.length === count) {
      return clauses.map(
        (c) =>
          reconstructHighlightMarkup(parsed.plain, parsed.highlights, c.start, c.end) || undefined,
      );
    }
  }

  // 若副文原子数少于屏数，绝不拦腰切断英文单词，将剩余屏置空。
  if (contentIndices.length <= count) {
    return Array.from({ length: count }, (_, idx) => {
      const atomIdx = contentIndices[idx];
      const atom = atomIdx !== undefined ? atoms[atomIdx] : undefined;
      if (!atom) return undefined;
      return (
        reconstructHighlightMarkup(parsed.plain, parsed.highlights, atom.start, atom.end) ||
        undefined
      );
    });
  }

  const totalWeight = pageWeights.reduce((sum, w) => sum + w, 0) || 1;
  const targetRatios: number[] = [];
  let acc = 0;
  for (let i = 0; i < count - 1; i++) {
    acc += pageWeights[i] ?? 1;
    targetRatios.push(acc / totalWeight);
  }

  // 用小规模动态规划选择 count - 1 个递增原子切点，兼顾目标比例与标点/词边界优先级。
  const m = contentIndices.length;
  const secondaryTierPenalty: Record<BreakTier, number> = { 0: 0, 1: 2, 2: 8, 3: 20, 4: 60 };
  const dp: number[][] = Array.from({ length: count }, () =>
    new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY),
  );
  const prevSplit: number[][] = Array.from({ length: count }, () =>
    new Array<number>(m + 1).fill(-1),
  );
  const row0 = dp[0];
  if (row0) row0[0] = 0;

  for (let k = 1; k < count; k++) {
    const prevRow = dp[k - 1];
    const currRow = dp[k];
    const prevChoice = prevSplit[k];
    const targetRatio = targetRatios[k - 1] ?? k / count;
    if (!prevRow || !currRow || !prevChoice) continue;
    for (let j = k; j <= m - (count - k); j++) {
      const endAtomIdx = contentIndices[j - 1];
      const nextAtomIdx = contentIndices[j];
      if (endAtomIdx === undefined || nextAtomIdx === undefined) continue;
      const endAtom = atoms[endAtomIdx];
      if (!endAtom) continue;
      const ratio = endAtom.end / Math.max(1, parsed.plain.length);
      const tier = boundaryBreakTier(atoms, endAtomIdx, nextAtomIdx);
      const cutCost = Math.abs(ratio - targetRatio) * 100 + secondaryTierPenalty[tier];
      for (let i = k - 1; i < j; i++) {
        const base = prevRow[i] ?? Number.POSITIVE_INFINITY;
        if (!Number.isFinite(base)) continue;
        const candidate = base + cutCost;
        if (candidate < (currRow[j] ?? Number.POSITIVE_INFINITY)) {
          currRow[j] = candidate;
          prevChoice[j] = i;
        }
      }
    }
  }

  let bestLast = count - 1;
  let bestTotal = Number.POSITIVE_INFINITY;
  const lastRow = dp[count - 1];
  if (lastRow) {
    for (let j = count - 1; j <= m - 1; j++) {
      const val = lastRow[j] ?? Number.POSITIVE_INFINITY;
      if (val < bestTotal) {
        bestTotal = val;
        bestLast = j;
      }
    }
  }

  const cuts = new Array<number>(count + 1).fill(0);
  cuts[count] = m;
  cuts[count - 1] = bestLast;
  for (let k = count - 1; k >= 2; k--) {
    cuts[k - 1] = prevSplit[k]?.[cuts[k] ?? 0] ?? k - 1;
  }

  return Array.from({ length: count }, (_, idx) => {
    const startPos = cuts[idx] ?? 0;
    const endPos = cuts[idx + 1] ?? m;
    const firstAtomIdx = contentIndices[startPos];
    const lastAtomIdx = contentIndices[endPos - 1];
    const head = firstAtomIdx !== undefined ? atoms[firstAtomIdx] : undefined;
    const tail = lastAtomIdx !== undefined ? atoms[lastAtomIdx] : undefined;
    if (!head || !tail) return undefined;
    return (
      reconstructHighlightMarkup(parsed.plain, parsed.highlights, head.start, tail.end) || undefined
    );
  });
}

/** 将超出允许行数的显式换行安全折并为指定行数，绝不丢弃任何可见字符。 */
function collapseExcessLines(text: string, maxLines: number): string {
  const lines = text.split('\n').filter((line) => line.length > 0);
  if (lines.length <= maxLines) return lines.join('\n');
  const keep = Math.max(1, maxLines);
  const head = lines.slice(0, keep - 1);
  const tail = lines.slice(keep - 1).reduce((acc, part) => {
    if (!acc) return part;
    const needsSpace = /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(part);
    return acc + (needsSpace ? ' ' : '') + part;
  }, '');
  return [...head, tail].join('\n');
}

/**
 * 将单行字幕文本按标点/词边界均衡折为最多 2 行（保留并闭合 `**高亮**` 标记）。
 * 仅供渲染层在极少数合并短屏或窄图层场景下保持最小字号而不截断英文单词与数字。
 */
export function wrapSubtitleToTwoLines(text: string, maxLineEm: number): string[] {
  const parsed = parseHighlightMarkup(text);
  if (!parsed.plain) return [];
  if (parsed.plain.includes('\n')) {
    const rawLines = parsed.plain.split('\n').reduce<{ offset: number; lines: string[] }>(
      (acc, line) => {
        const reconstructed = reconstructHighlightMarkup(
          parsed.plain,
          parsed.highlights,
          acc.offset,
          acc.offset + line.length,
        );
        if (reconstructed) acc.lines.push(reconstructed);
        acc.offset += line.length + 1;
        return acc;
      },
      { offset: 0, lines: [] },
    ).lines;
    return collapseExcessLines(rawLines.join('\n'), 2).split('\n').filter(Boolean);
  }
  if (textEm(parsed.plain) <= maxLineEm) {
    const single = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      0,
      parsed.plain.length,
    );
    return single ? [single] : [];
  }
  const atoms = tokenizePlainText(parsed.plain);
  const contentIndices: number[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    if (atom && !atom.isSpace && !atom.isNewline) contentIndices.push(i);
  }
  if (contentIndices.length <= 1) {
    const single = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      0,
      parsed.plain.length,
    );
    return single ? [single] : [];
  }
  const totalEm = textEm(parsed.plain);
  const halfEm = totalEm / 2;
  let bestSplit = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let k = 1; k < contentIndices.length; k++) {
    const endIdx = contentIndices[k - 1];
    const nextIdx = contentIndices[k];
    if (endIdx === undefined || nextIdx === undefined) continue;
    const leftHead = atoms[contentIndices[0] ?? 0];
    const leftTail = atoms[endIdx];
    const rightHead = atoms[nextIdx];
    const rightTail = atoms[contentIndices[contentIndices.length - 1] ?? 0];
    if (!leftHead || !leftTail || !rightHead || !rightTail) continue;
    const leftEm = textEm(parsed.plain.slice(leftHead.start, leftTail.end));
    const rightEm = textEm(parsed.plain.slice(rightHead.start, rightTail.end));
    const overflow = Math.max(0, leftEm - maxLineEm) + Math.max(0, rightEm - maxLineEm);
    const tier = boundaryBreakTier(atoms, endIdx, nextIdx);
    const tierPenalty = tier === 0 ? 0 : tier === 1 ? 0.5 : tier === 2 ? 2 : tier === 3 ? 6 : 18;
    const balance = Math.abs(leftEm - halfEm);
    const score = overflow * 100 + tierPenalty + balance;
    if (score < bestScore) {
      bestScore = score;
      bestSplit = k;
    }
  }
  if (bestSplit <= 0) {
    const single = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      0,
      parsed.plain.length,
    );
    return single ? [single] : [];
  }
  const firstHead = atoms[contentIndices[0] ?? 0];
  const firstTail = atoms[contentIndices[bestSplit - 1] ?? 0];
  const secondHead = atoms[contentIndices[bestSplit] ?? 0];
  const secondTail = atoms[contentIndices[contentIndices.length - 1] ?? 0];
  if (!firstHead || !firstTail || !secondHead || !secondTail) return [text];
  const line1 = reconstructHighlightMarkup(
    parsed.plain,
    parsed.highlights,
    firstHead.start,
    firstTail.end,
  );
  const line2 = reconstructHighlightMarkup(
    parsed.plain,
    parsed.highlights,
    secondHead.start,
    secondTail.end,
  );
  return [line1, line2].filter(Boolean);
}

/**
 * 纯函数字幕分屏器：供 `prepareWorkScenes` 与 SRT/VTT 导出共用，确保画面分屏与外挂字幕逐屏一致。
 *
 * 规则与不变量：
 * 1. 纯确定性函数，无随机数、无挂钟时间、无副作用，相同输入永远产出完全一致的分屏表；
 * 2. 切分优先级为「显式换行 > 句末标点（。！？；.!?;）> 句中标点（，、：,:）> 空白 > 字间硬切」，
 *    英文单词与数字作为不可切分原子绝不被拦腰截断；
 * 3. 横屏默认上限 24 em、竖屏 13 em，每屏最多 2 行；跨屏拆开的 `**高亮**` 在两屏分别闭合；
 * 4. 存在词级时间戳时按词边界对齐每屏时间，否则按各屏可见字数比例连续切分片段时长；
 * 5. 短于 0.8 秒（48,000 ticks）的屏会与相邻更紧凑的屏合并，避免快速闪屏；全片段不足 0.8 秒时至少保留 1 屏；
 * 6. 双语副文按主字幕屏数同步切分，标点子句数一致时按标点对齐，否则按字数比例与词边界切分。
 */
export function paginateSubtitle(input: PaginateSubtitleInput): SubtitlePage[] {
  const parsed = parseHighlightMarkup(input.text);
  const defaults = SUBTITLE_PAGINATION_LIMITS[input.aspectRatio];
  const maxEmPerScreen = input.maxEmPerScreen ?? defaults.maxEmPerScreen;
  const maxLines = input.maxLines ?? defaults.maxLines;
  const minPageDurationTicks = input.minPageDurationTicks ?? MIN_SUBTITLE_PAGE_DURATION_TICKS;

  if (!parsed.plain) {
    const secondary = input.secondaryText?.trim();
    if (!secondary) return [];
    const secParsed = parseHighlightMarkup(secondary);
    if (!secParsed.plain) return [];
    return [
      {
        text: '',
        secondaryText: collapseExcessLines(
          reconstructHighlightMarkup(
            secParsed.plain,
            secParsed.highlights,
            0,
            secParsed.plain.length,
          ),
          maxLines,
        ),
        startTick: input.startTick,
        endTick: Math.max(input.startTick + 1, input.endTick),
      },
    ];
  }

  const atoms = tokenizePlainText(parsed.plain);
  const rawSpans = splitAtomsIntoPages(atoms, maxEmPerScreen, maxLines);
  if (!rawSpans.length) return [];

  const timed = assignPageTimings(
    parsed.plain,
    rawSpans,
    input.words,
    input.startTick,
    input.endTick,
  );
  const merged = mergeShortPages(parsed.plain, timed, minPageDurationTicks);
  const weights = merged.map((page) =>
    visibleCharWeight(parsed.plain, page.plainStart, page.plainEnd),
  );
  const secondaryPages = input.secondaryText?.trim()
    ? splitSecondaryText(input.secondaryText, weights)
    : undefined;

  return merged.map((page, index) => {
    const text = collapseExcessLines(
      reconstructHighlightMarkup(parsed.plain, parsed.highlights, page.plainStart, page.plainEnd),
      maxLines,
    );
    const secondary = secondaryPages?.[index];
    return {
      text,
      ...(secondary ? { secondaryText: collapseExcessLines(secondary, maxLines) } : {}),
      startTick: page.startTick,
      endTick: page.endTick,
    };
  });
}
