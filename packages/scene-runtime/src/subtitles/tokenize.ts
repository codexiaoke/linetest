import { textEm } from '../core/geometry.js';
import { segmentHanWords } from './zh-segment.js';

/** 纯文本半开区间 `[start, end)`。 */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** 归一化后的可见纯文本与行内高亮区间。 */
export interface ParsedMarkup {
  readonly plain: string;
  readonly highlights: readonly TextRange[];
}

/** 切分优先级档位：显式换行 < 句末标点 < 句中标点 < 空白 < 字间硬切。 */
export type BreakTier = 0 | 1 | 2 | 3 | 4;

/** 字幕分屏与折行共用的不可切分最小原子。 */
export interface SubtitleAtom {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly em: number;
  readonly isNewline: boolean;
  readonly isSpace: boolean;
  readonly breakTier: BreakTier;
}

const SENTENCE_END_PUNCT_RE = /^[。！？；.!?;]$/;
const CLAUSE_PUNCT_RE = /^[，、：,:—–]$/;
const CLOSING_PUNCT_RE = /^[。！？；，、：.,!?;:）)】》」』”’\]}>…%]$/;
const OPENING_PUNCT_RE = /^[（(【《「『“‘[{<]$/;
// 英文单词、数字（含小数、千分位、比值、百分比、连字符与缩写）与中文词组视作不可切分原子，避免拦腰截词。
const ATOM_TOKEN_RE =
  /\n|[ \t]+|[A-Za-z0-9]+(?:(?:[._:/,'’-]|:\/\/)[A-Za-z0-9]+)*%?|——|[\p{Script=Han}]+|[\s\S]/gu;
const HAN_RUN_RE = /^[\p{Script=Han}]+$/u;
const WRAP_TIER_PENALTY: Record<BreakTier, number> = { 0: 0, 1: 0.5, 2: 2, 3: 6, 4: 18 };

/** 归一化换行并解析成对 `**高亮**` 区间，保留可见纯文本与高亮偏移以便无损重闭合。 */
export function parseHighlightMarkup(raw: string): ParsedMarkup {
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

function reconstructLineHighlights(
  plain: string,
  highlights: readonly TextRange[],
  trimmed: TextRange,
): string {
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
  return out + plain.slice(cursor, trimmed.end);
}

/** 按纯文本区间重建 `**高亮**` 标记，跨行或跨屏的高亮在每行每屏内独立闭合。 */
export function reconstructHighlightMarkup(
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
      lines.push(reconstructLineHighlights(plain, highlights, trimmed));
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

function isContentAtom(atom: SubtitleAtom | undefined): atom is SubtitleAtom {
  return Boolean(atom && !atom.isNewline && !atom.isSpace);
}

function bindClosingPunctuation(raw: readonly SubtitleAtom[]): SubtitleAtom[] {
  // 将后置闭标点粘附到前一个正文原子，并保留更强的断句标点优先级（如 `。”` 继承 `。` 的句末优先级）。
  const out: SubtitleAtom[] = [];
  for (const atom of raw) {
    const prev = out.at(-1);
    if (isContentAtom(prev) && isContentAtom(atom) && CLOSING_PUNCT_RE.test(atom.text)) {
      out[out.length - 1] = {
        start: prev.start,
        end: atom.end,
        text: prev.text + atom.text,
        em: prev.em + atom.em,
        isNewline: false,
        isSpace: false,
        breakTier: Math.min(prev.breakTier, atom.breakTier) as BreakTier,
      };
    } else {
      out.push(atom);
    }
  }
  return out;
}

function bindOpeningPunctuation(atoms: readonly SubtitleAtom[]): SubtitleAtom[] {
  // 将前置开括号/引号粘附到后一个正文原子，避免屏尾悬挂孤立开括号。
  const merged: SubtitleAtom[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    if (!atom) continue;
    const next = atoms[i + 1];
    if (OPENING_PUNCT_RE.test(atom.text) && isContentAtom(next)) {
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
    merged.push(atom);
  }
  return merged;
}

function pushHanWordAtoms(raw: SubtitleAtom[], run: string, baseStart: number): void {
  for (const unit of segmentHanWords(run)) {
    const start = baseStart + unit.offset;
    raw.push({
      start,
      end: start + unit.text.length,
      text: unit.text,
      em: textEm(unit.text),
      isNewline: false,
      isSpace: false,
      breakTier: 4,
    });
  }
}

/** 将纯文本切分为不可拆原子，并绑定前置开括号与后置闭标点，避免行首/行尾孤立标点及中文腰斩断词。 */
export function tokenizePlainText(plain: string): SubtitleAtom[] {
  const raw: SubtitleAtom[] = [];
  for (const match of plain.matchAll(ATOM_TOKEN_RE)) {
    const token = match[0];
    const start = match.index;
    if (HAN_RUN_RE.test(token)) {
      pushHanWordAtoms(raw, token, start);
      continue;
    }
    const isNewline = token === '\n';
    const isSpace = !isNewline && /^[ \t]+$/.test(token);
    raw.push({
      start,
      end: start + token.length,
      text: token,
      em: isNewline ? 0 : textEm(token),
      isNewline,
      isSpace,
      breakTier: classifyTokenBreakTier(token),
    });
  }
  return bindOpeningPunctuation(bindClosingPunctuation(raw));
}

export function skipSeparators(atoms: readonly SubtitleAtom[], from: number): number {
  let index = from;
  while (index < atoms.length && (atoms[index]?.isSpace || atoms[index]?.isNewline)) index++;
  return index;
}

export function collectContentIndices(atoms: readonly SubtitleAtom[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < atoms.length; i++) {
    if (isContentAtom(atoms[i])) indices.push(i);
  }
  return indices;
}

export function boundaryBreakTier(
  atoms: readonly SubtitleAtom[],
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
  return sawSpace ? 3 : 4;
}

/** 计算区间内折算宽度与显式行数；不含首尾空白。 */
export function measureSpan(atoms: readonly SubtitleAtom[], startIdx: number, endIdx: number) {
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

export function visibleCharWeight(plain: string, start: number, end: number): number {
  let count = 0;
  for (const ch of plain.slice(start, end)) {
    if (!/\s/.test(ch)) count++;
  }
  return Math.max(1, count);
}

/** 将超出允许行数的显式换行安全折并为指定行数，绝不丢弃任何可见字符。 */
export function collapseExcessLines(text: string, maxLines: number): string {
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

function wrapExplicitLines(parsed: ParsedMarkup): string[] {
  const lines: string[] = [];
  let offset = 0;
  for (const line of parsed.plain.split('\n')) {
    const reconstructed = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      offset,
      offset + line.length,
    );
    if (reconstructed) lines.push(reconstructed);
    offset += line.length + 1;
  }
  return collapseExcessLines(lines.join('\n'), 2).split('\n').filter(Boolean);
}

function findBestTwoLineSplit(
  plain: string,
  atoms: readonly SubtitleAtom[],
  contentIndices: readonly number[],
  maxLineEm: number,
): number {
  const halfEm = textEm(plain) / 2;
  const firstHead = atoms[contentIndices[0] ?? 0];
  const lastTail = atoms[contentIndices[contentIndices.length - 1] ?? 0];
  if (!firstHead || !lastTail) return -1;
  let bestSplit = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let k = 1; k < contentIndices.length; k++) {
    const endIdx = contentIndices[k - 1];
    const nextIdx = contentIndices[k];
    const leftTail = endIdx !== undefined ? atoms[endIdx] : undefined;
    const rightHead = nextIdx !== undefined ? atoms[nextIdx] : undefined;
    if (endIdx === undefined || nextIdx === undefined || !leftTail || !rightHead) continue;
    const leftEm = textEm(plain.slice(firstHead.start, leftTail.end));
    const rightEm = textEm(plain.slice(rightHead.start, lastTail.end));
    const overflow = Math.max(0, leftEm - maxLineEm) + Math.max(0, rightEm - maxLineEm);
    const tier = boundaryBreakTier(atoms, endIdx, nextIdx);
    const score = overflow * 100 + WRAP_TIER_PENALTY[tier] + Math.abs(leftEm - halfEm);
    if (score < bestScore) {
      bestScore = score;
      bestSplit = k;
    }
  }
  return bestSplit;
}

/**
 * 将单行字幕文本按标点/词边界均衡折为最多 2 行（保留并闭合 `**高亮**` 标记）。
 * 仅供渲染层在极少数合并短屏或窄图层场景下保持最小字号而不截断英文单词与数字。
 */
export function wrapSubtitleToTwoLines(text: string, maxLineEm: number): string[] {
  const parsed = parseHighlightMarkup(text);
  if (!parsed.plain) return [];
  if (parsed.plain.includes('\n')) return wrapExplicitLines(parsed);
  const singleLine = () => {
    const single = reconstructHighlightMarkup(
      parsed.plain,
      parsed.highlights,
      0,
      parsed.plain.length,
    );
    return single ? [single] : [];
  };
  if (textEm(parsed.plain) <= maxLineEm) return singleLine();
  const atoms = tokenizePlainText(parsed.plain);
  const contentIndices = collectContentIndices(atoms);
  if (contentIndices.length <= 1) return singleLine();
  const bestSplit = findBestTwoLineSplit(parsed.plain, atoms, contentIndices, maxLineEm);
  if (bestSplit <= 0) return singleLine();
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
