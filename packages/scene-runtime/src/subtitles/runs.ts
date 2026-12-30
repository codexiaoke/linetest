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
}

/** 字幕仅保留文本内 `**关键词**` 与词表静态高亮，所有样式均不做逐词变色闪烁。 */
export function buildLineRuns(input: BuildLineRunsInput): SubtitleRun[] {
  const { plain, highlights } = parseHighlightMarkup(input.lineText);
  if (!plain) return [];
  return applyHighlights(
    plain,
    [{ text: plain, ink: 'foreground' }],
    subtitleHighlights(plain, [...highlights], input.keywords),
  );
}
