import type { NarrationWord } from '@linetest/contracts';
import type {
  EvaluatedFrame,
  FrameElement,
  FrameViewport,
  PreparedClip,
  Box,
  Ink,
} from './frame-types.js';
import { relativeBox, safeArea, textEm } from './geometry.js';
import { textPart, panel } from './primitives/parts.js';
import {
  SUBTITLE_MIN_FONT_RATIO,
  wrapSubtitleToTwoLines,
  type SubtitlePage,
} from './subtitle-pagination.js';

type Run = { text: string; ink: Ink; highlight?: true };
type TextRange = { start: number; end: number };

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

function applyHighlights(text: string, runs: Run[], ranges: TextRange[]): Run[] {
  if (!ranges.length) return runs;
  const result: Run[] = [];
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

/** 按帧对应绝对刻度从准备期固化的分屏表中查出当前屏；纯查表、无状态、左闭右开。 */
function lookupSubtitlePage(
  pages: readonly SubtitlePage[],
  tick: number,
): SubtitlePage | undefined {
  if (!pages.length) return undefined;
  for (const page of pages) {
    if (tick >= page.startTick && tick < page.endTick) return page;
  }
  const first = pages[0];
  if (first && tick < first.startTick) return first;
  return pages.at(-1);
}

/** 为单行文本构建高亮分片；经典 `bar` 样式在无强行覆写时保留当前朗读词变色。 */
function buildLineRuns(
  lineText: string,
  keywords: readonly string[],
  useWordAccent: boolean,
  words: readonly NarrationWord[],
  wordState: { index: number },
  relativeTick: number,
): Run[] {
  const main = subtitleHighlights(lineText, keywords);
  if (!main.text) return [];
  const runs: Run[] = [];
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

/** 抽帧阶段纯函数求值字幕元素：消费准备期固化的分屏表，按最小可读字号布局最多 2 行主/副字幕。 */
export function evaluateSubtitle(
  clip: PreparedClip,
  tick: number,
  layer: Box,
  view: FrameViewport,
  bottomOffset: number,
  theme: EvaluatedFrame['theme'],
): FrameElement[] {
  const clipStart = clip.timing.range.startTick;
  const relative = tick - clipStart;
  const payload = clip.payload;
  const pill = theme.subtitleStyle === 'pill';
  const cinema = theme.subtitleStyle === 'cinema';
  const safe = safeArea(view);
  const band = relativeBox(layer, {
    x: safe.x / view.widthPx,
    y: safe.y / view.heightPx,
    width: safe.width / view.widthPx,
    height: safe.height / view.heightPx,
  });
  const shortSide = Math.min(view.widthPx, view.heightPx);
  const baseFont = Math.min(shortSide * (pill ? 0.04 : 0.045), band.height * 0.14);
  // 最小可读字号在 1080p 下不低于 40px（按短边等比换算），且不超过样式基准字号。
  const minFont = Math.min(baseFont, shortSide * SUBTITLE_MIN_FONT_RATIO);
  const usableWidth = band.width * 0.92;
  const padEm = pill ? 1.4 : 1;
  const maxLineEmAtMinFont = Math.max(1, (usableWidth / Math.max(1, minFont) - padEm) / 1.06);

  const mainRows: Run[][] = [];
  const secondaryRows: Run[][] = [];
  let id = clip.id;

  if (payload.kind === 'narration') {
    const page = lookupSubtitlePage(payload.pages[view.aspectRatio], tick);
    if (!page) return [];
    const keywords = payload.highlights ?? [];
    const pageRelStart = page.startTick - clipStart;
    const pageRelEnd = page.endTick - clipStart;
    const pageWords = payload.words.filter(
      (word) => word.endTick > pageRelStart && word.startTick < pageRelEnd,
    );
    const useWordAccent = !pill && !cinema && pageWords.length > 0;
    const wordState = { index: 0 };
    if (page.text.trim()) {
      for (const lineText of wrapSubtitleToTwoLines(page.text, maxLineEmAtMinFont)) {
        const lineRuns = buildLineRuns(
          lineText,
          keywords,
          useWordAccent,
          pageWords,
          wordState,
          relative,
        );
        if (lineRuns.length) mainRows.push(lineRuns);
      }
    }
    if (page.secondaryText?.trim()) {
      const secRatioForWrap = mainRows.length ? (pill ? 0.8 : 0.72) : 1;
      const maxSecLineEm = maxLineEmAtMinFont / secRatioForWrap;
      for (const lineText of wrapSubtitleToTwoLines(page.secondaryText, maxSecLineEm)) {
        const lineRuns = buildLineRuns(lineText, keywords, false, [], { index: 0 }, relative);
        if (lineRuns.length) secondaryRows.push(lineRuns);
      }
    }
  } else {
    const cue = clip.cues
      .filter((c) => c.atTick <= relative)
      .sort((a, b) => b.atTick - a.atTick)[0];
    if (!cue) return [];
    id = cue.id;
    mainRows.push([{ text: cue.label, ink: 'foreground' }]);
  }

  if (!mainRows.length && !secondaryRows.length) return [];

  const mainRowEms = mainRows.map((row) => row.reduce((w, r) => w + textEm(r.text), 0));
  const secondaryRatio = mainRows.length ? (pill ? 0.8 : 0.72) : 1;
  const secondaryRowEms = secondaryRows.map(
    (row) => row.reduce((w, r) => w + textEm(r.text), 0) * secondaryRatio,
  );
  const totalEm = Math.max(0, ...mainRowEms, ...secondaryRowEms);
  const fittedFont = Math.min(baseFont, usableWidth / Math.max(1, totalEm * 1.06 + padEm));
  const font = Math.max(minFont, fittedFont);

  const singleMainHeight = font * (pill ? 1.56 : 1.6);
  const mainLineStep = font * 1.28;
  const mainHeight =
    mainRows.length <= 1
      ? singleMainHeight
      : singleMainHeight + (mainRows.length - 1) * mainLineStep;
  const secFont = font * secondaryRatio;
  const secSingleHeight = font * (secondaryRatio * 1.25 + 0.04);
  const secLineStep = secFont * 1.28;
  const secHeight =
    secondaryRows.length === 0 ? 0 : secSingleHeight + (secondaryRows.length - 1) * secLineStep;
  const stacked = mainRows.length > 0 && secondaryRows.length > 0;
  const height = mainHeight + (stacked ? secHeight : 0);
  const padX = font * (pill ? 0.72 : 0.5);
  const width = cinema ? band.width : Math.min(band.width, totalEm * 1.04 * font + padX * 2);
  const box = {
    x: band.x + (band.width - width) / 2,
    y: band.y + band.height - height - bottomOffset,
    width,
    height,
  };

  function rowParts(rows: Run[][], rowEms: number[], secondaryLine: boolean) {
    const size = secondaryLine ? secFont : font;
    const step = secondaryLine ? secLineStep : mainLineStep;
    const baseY =
      secondaryLine && stacked
        ? mainHeight + (secSingleHeight - size * 1.25) / 2
        : (singleMainHeight - size * 1.25) / 2;
    return rows.flatMap((line, rowIndex) => {
      const em = rowEms[rowIndex] ?? 0;
      const y = baseY + rowIndex * step;
      let x = (width - em * font) / 2;
      return line.map((run) => {
        const part = textPart(run.text, x, y, size, run.ink, 1, {
          ...((pill || cinema) && { fontWeight: 600 }),
          ...(run.highlight
            ? { colorHex: theme.subtitleHighlightColor ?? theme.accent }
            : secondaryLine && (pill || cinema)
              ? { colorHex: '#d4dbe3' }
              : pill || cinema
                ? { colorHex: '#f8fafc' }
                : {}),
        });
        x += part.box.width;
        return {
          ...part,
          ...(secondaryLine && { subtitleLine: 'secondary' as const }),
          ...(rowIndex > 0 && { subtitleRow: rowIndex }),
          ...(run.highlight && { subtitleHighlight: true as const }),
        };
      });
    });
  }

  const bg = cinema
    ? []
    : [
        pill
          ? panel({ x: 0, y: 0, width, height }, 'background', 0.84, {
              rx: height * 0.28,
              fillHex: '#18181b',
              stroke: 'foreground',
              strokeOpacity: 0.14,
              strokeWidth: Math.max(1, font * 0.04),
            })
          : panel({ x: 0, y: 0, width, height }, 'background', 0.9),
      ];

  return [
    {
      id,
      kind: 'subtitle',
      ...(cinema && { subtitleStyle: 'cinema' }),
      box,
      width,
      height,
      opacity: 1,
      actions: [],
      parts: [
        ...bg,
        ...rowParts(mainRows, mainRowEms, false),
        ...rowParts(secondaryRows, secondaryRowEms, true),
      ],
    },
  ];
}
