import type { NarrationWord } from '@linetest/contracts';
import type { Ink } from '../core/frame-types.js';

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

/** 先去掉成对标记，再按可见文本位置合并内联和词表高亮，重叠部分仅渲染一次。 */
function subtitleHighlights(input: string, keywords: readonly string[]) {
  let text = '';
  let cursor = 0;
  const ranges: TextRange[] = [];
  for (const match of input.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    const [markup, value] = match;
    if (!value?.trim()) continue;
    text += input.slice(cursor, match.index);
    ranges.push({ start: text.length, end: text.length + value.length });
    text += value;
    cursor = match.index + markup.length;
  }
  text += input.slice(cursor);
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
  return { text, ranges: merged };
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
  readonly useWordAccent: boolean;
  readonly words: readonly NarrationWord[];
  readonly wordState: { index: number };
  readonly relativeTick: number;
}

/** 为单行文本构建高亮分片；经典 `bar` 样式在无强行覆写时保留当前朗读词变色。 */
export function buildLineRuns(input: BuildLineRunsInput): SubtitleRun[] {
  const { lineText, keywords, useWordAccent, words, wordState, relativeTick } = input;
  const main = subtitleHighlights(lineText, keywords);
  if (!main.text) return [];
  const runs: SubtitleRun[] = [];
  if (!useWordAccent || !words.length) {
    runs.push({ text: main.text, ink: 'foreground' });
  } else {
    let offset = 0;
    while (wordState.index < words.length) {
      const word = words[wordState.index];
      if (!word) break;
      const i = main.text.indexOf(word.text, offset);
      if (i < 0) break;
      if (i > offset) runs.push({ text: main.text.slice(offset, i), ink: 'foreground' });
      runs.push({
        text: word.text,
        ink:
          relativeTick >= word.startTick && relativeTick < word.endTick ? 'accent' : 'foreground',
      });
      offset = i + word.text.length;
      wordState.index++;
    }
    if (offset < main.text.length) runs.push({ text: main.text.slice(offset), ink: 'foreground' });
  }
  return applyHighlights(main.text, runs, main.ranges);
}
