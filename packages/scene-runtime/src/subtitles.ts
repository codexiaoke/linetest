import type { NarrationWord, WorkVisualTheme } from '@linetest/contracts';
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
  SUBTITLE_PAGINATION_LIMITS,
  wrapSubtitleToTwoLines,
  type SubtitlePage,
} from './subtitle-pagination.js';

type SubtitleStyleKey = NonNullable<WorkVisualTheme['subtitleStyle']>;

/** 字幕排版样式参数表：`evaluateSubtitle` 与 `computeSubtitleOccupiedBounds` 共用唯一事实源。 */
const SUBTITLE_STYLE_METRICS: Readonly<
  Record<
    SubtitleStyleKey,
    {
      readonly fontShortSideRatio: number;
      readonly singleMainHeightMult: number;
      readonly secondaryFontRatio: number;
    }
  >
> = {
  cinema: { fontShortSideRatio: 0.045, singleMainHeightMult: 1.6, secondaryFontRatio: 0.72 },
  bar: { fontShortSideRatio: 0.045, singleMainHeightMult: 1.6, secondaryFontRatio: 0.72 },
  pill: { fontShortSideRatio: 0.04, singleMainHeightMult: 1.56, secondaryFontRatio: 0.8 },
};
const SUBTITLE_BAND_FONT_CAP_RATIO = 0.14;
const SUBTITLE_LINE_STEP_MULT = 1.28;
const SUBTITLE_SECONDARY_BASE_MULT = 1.25;
const SUBTITLE_SECONDARY_PAD_MULT = 0.04;
const ALL_SUBTITLE_STYLES: readonly SubtitleStyleKey[] = ['cinema', 'pill', 'bar'];

/** 推算字幕占用区边界时的可选约束。 */
export interface SubtitleOccupiedBoundsOptions {
  /** 指定单一字幕样式；省略时取所有样式（cinema / pill / bar）中的最大高度占用。 */
  readonly subtitleStyle?: WorkVisualTheme['subtitleStyle'];
  /** 主字幕最大行数；缺省按 `SUBTITLE_PAGINATION_LIMITS[aspectRatio].maxLines`（当前为 2 行）。 */
  readonly mainLines?: number;
  /** 可选双语副文最大行数（默认 0，不含双语副文）。 */
  readonly secondaryLines?: number;
  /** 多字幕轨叠加时的额外底部偏移像素（默认 0）。 */
  readonly bottomOffsetPx?: number;
}

/** 字幕占用区几何边界（像素坐标与归一化画幅比例），供模板安全区推导与质检共用。 */
export interface SubtitleOccupiedBounds {
  /** 字幕占用区上沿 Y 坐标（像素，从画幅顶部算起）。 */
  readonly topPx: number;
  /** 字幕占用区下沿 Y 坐标（像素，即 `safeArea(viewport)` 下沿扣除 `bottomOffsetPx`）。 */
  readonly bottomPx: number;
  /** 字幕框自身最大高度（像素）。 */
  readonly heightPx: number;
  /** 从画幅底边到字幕上沿的总占用高度（像素，`viewport.heightPx - topPx`）。 */
  readonly bottomReservePx: number;
  /** 字幕占用区上沿占画幅高度的比例（`topPx / viewport.heightPx`）。 */
  readonly topRatio: number;
  /** 画幅底部到字幕上沿的归一化占用比例（`bottomReservePx / viewport.heightPx`）。 */
  readonly bottomReserveRatio: number;
}

/**
 * 根据 `scene-runtime` 真实字幕排版规则（`safeArea`、`SUBTITLE_PAGINATION_LIMITS` 最多 2 行与各字幕样式最大字号）
 * 推算指定视口下字幕占用区的上沿与底部预留高度。
 * 同一套字号与行高系数直接驱动 `evaluateSubtitle`，保证模板安全区与实际字幕像素严格一致、永不漂移。
 */
export function computeSubtitleOccupiedBounds(
  viewport: FrameViewport,
  options: SubtitleOccupiedBoundsOptions = {},
): SubtitleOccupiedBounds {
  const safe = safeArea(viewport);
  const shortSide = Math.min(viewport.widthPx, viewport.heightPx);
  const defaultMaxLines = SUBTITLE_PAGINATION_LIMITS[viewport.aspectRatio].maxLines;
  const mainLines = Math.max(1, Math.floor(options.mainLines ?? defaultMaxLines));
  const secondaryLines = Math.max(0, Math.floor(options.secondaryLines ?? 0));
  const styles: readonly SubtitleStyleKey[] = options.subtitleStyle
    ? [options.subtitleStyle]
    : ALL_SUBTITLE_STYLES;

  let maxHeightPx = 0;
  for (const style of styles) {
    const metrics = SUBTITLE_STYLE_METRICS[style];
    const baseFont = Math.min(
      shortSide * metrics.fontShortSideRatio,
      safe.height * SUBTITLE_BAND_FONT_CAP_RATIO,
    );
    const singleMainHeight = baseFont * metrics.singleMainHeightMult;
    const mainLineStep = baseFont * SUBTITLE_LINE_STEP_MULT;
    const mainHeight = singleMainHeight + (mainLines - 1) * mainLineStep;
    const secFont = baseFont * metrics.secondaryFontRatio;
    const secSingleHeight =
      baseFont *
      (metrics.secondaryFontRatio * SUBTITLE_SECONDARY_BASE_MULT + SUBTITLE_SECONDARY_PAD_MULT);
    const secLineStep = secFont * SUBTITLE_LINE_STEP_MULT;
    const secHeight =
      secondaryLines === 0 ? 0 : secSingleHeight + (secondaryLines - 1) * secLineStep;
    const totalHeight = mainHeight + secHeight;
    if (totalHeight > maxHeightPx) maxHeightPx = totalHeight;
  }

  const bottomOffsetPx = Math.max(0, options.bottomOffsetPx ?? 0);
  const bottomPx = safe.y + safe.height - bottomOffsetPx;
  const topPx = Math.max(0, bottomPx - maxHeightPx);
  const bottomReservePx = Math.max(0, viewport.heightPx - topPx);
  const heightDenom = Math.max(1, viewport.heightPx);
  return {
    topPx,
    bottomPx,
    heightPx: maxHeightPx,
    bottomReservePx,
    topRatio: topPx / heightDenom,
    bottomReserveRatio: bottomReservePx / heightDenom,
  };
}

/**
 * 横竖双画幅在 2 行主字幕、全字幕样式最坏情况下的底部字幕占用归一化比例（不含额外视觉呼吸间距）。
 * 由 `computeSubtitleOccupiedBounds` 在模块加载时推导出，按画幅等比缩放不变。
 */
export const SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS = Object.freeze({
  '16:9': computeSubtitleOccupiedBounds({ aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 })
    .bottomReserveRatio,
  '9:16': computeSubtitleOccupiedBounds({ aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 })
    .bottomReserveRatio,
});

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
  const styleKey: SubtitleStyleKey = theme.subtitleStyle ?? 'bar';
  const styleMetrics = SUBTITLE_STYLE_METRICS[styleKey];
  const shortSide = Math.min(view.widthPx, view.heightPx);
  const baseFont = Math.min(
    shortSide * styleMetrics.fontShortSideRatio,
    band.height * SUBTITLE_BAND_FONT_CAP_RATIO,
  );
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

  const singleMainHeight = font * styleMetrics.singleMainHeightMult;
  const mainLineStep = font * SUBTITLE_LINE_STEP_MULT;
  const mainHeight =
    mainRows.length <= 1
      ? singleMainHeight
      : singleMainHeight + (mainRows.length - 1) * mainLineStep;
  const secFont = font * secondaryRatio;
  const secSingleHeight =
    font * (secondaryRatio * SUBTITLE_SECONDARY_BASE_MULT + SUBTITLE_SECONDARY_PAD_MULT);
  const secLineStep = secFont * SUBTITLE_LINE_STEP_MULT;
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
