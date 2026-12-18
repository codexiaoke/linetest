import type { NarrationWord } from '@linetest/contracts';
import type { Ink } from '../core/frame-types.js';
import { parseHighlightMarkup } from './tokenize.js';

/** 字幕单段可见文字及其高亮属性。 */
export interface SubtitleRun {
  readonly text: string;
  readonly ink: Ink;
  readonly highlight?: true;
}

interface TextRange {
  start: number;
  end: number;
}

/** 按可见文本位置合并内联和词表高亮，重叠部分仅渲染一次。 */
function subtitleHighlights(text: string, ranges: TextRange[], keywords: readonly string[]) {
  for (const word of new Set(keywords)) {
    if (!word.trim()) continue;
    for (let start = text.indexOf(word); start !== -1; start = text.indexOf(word, start + 1)) {
      ranges.push({ start, end: start + word.length });
    }
  }
  const merged: TextRange[] = [];
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

function applyHighlights(
  text: string,
  runs: readonly SubtitleRun[],
  ranges: readonly TextRange[],
): SubtitleRun[] {
  if (!ranges.length) return [...runs];
  const result: SubtitleRun[] = [];
  let runIndex = 0;
  let runStart = 0;
  let cursor = 0;
  function advance(end: number, copy: boolean) {
    while (cursor < end) {
      const run = runs[runIndex];
      if (!run) break;
      const runEnd = runStart + run.text.length;
      const stop = Math.min(end, runEnd);
      if (copy) result.push({ text: text.slice(cursor, stop), ink: run.ink });
      cursor = stop;
      if (stop === runEnd) {
        runIndex++;
        runStart = stop;
      }
    }
  }
  for (const { start, end } of ranges) {
    advance(start, true);
    result.push({ text: text.slice(start, end), ink: 'accent', highlight: true });
    advance(end, false);
  }
  advance(text.length, true);
  return result;
}

/** `buildLineRuns` 的入参。 */
export interface BuildLineRunsInput {
  readonly lineText: string;
  readonly keywords: readonly string[];
  readonly wordAccent: 'bar' | 'kinetic_bold' | undefined;
  readonly words: readonly NarrationWord[];
  readonly wordState: { index: number };
  readonly relativeTick: number;
}

function timedWordRuns(plain: string, input: BuildLineRunsInput): SubtitleRun[] {
  const { words, wordState, relativeTick, wordAccent } = input;
  const runs: SubtitleRun[] = [];
  let offset = 0;
  while (wordState.index < words.length) {
    const word = words[wordState.index];
    if (!word) break;
    // 分屏和折行会去掉首尾空格，识别词保留的前导空格不能阻断整行匹配。
    const text = wordAccent === 'kinetic_bold' ? word.text.trim() : word.text;
    if (!text) {
      wordState.index++;
      continue;
    }
    const i = plain.indexOf(text, offset);
    if (i < 0) break;
    if (i > offset) runs.push({ text: plain.slice(offset, i), ink: 'foreground' });
    const active = relativeTick >= word.startTick && relativeTick < word.endTick;
    runs.push({
      text,
      ink: active ? 'accent' : 'foreground',
      ...(active && wordAccent === 'kinetic_bold' && { highlight: true }),
    });
    offset = i + text.length;
    wordState.index++;
  }
  if (offset < plain.length) runs.push({ text: plain.slice(offset), ink: 'foreground' });
  return runs;
}

/** 口播有词戳时只点亮当前词，经典底条保留静态关键词叠加。 */
export function buildLineRuns(input: BuildLineRunsInput): SubtitleRun[] {
  const { plain, highlights } = parseHighlightMarkup(input.lineText);
  if (!plain) return [];
  const timed = input.wordAccent && input.words.length > 0;
  const runs: SubtitleRun[] = timed
    ? timedWordRuns(plain, input)
    : [{ text: plain, ink: 'foreground' }];
  if (timed && input.wordAccent === 'kinetic_bold') return runs;
  return applyHighlights(plain, runs, subtitleHighlights(plain, [...highlights], input.keywords));
}
