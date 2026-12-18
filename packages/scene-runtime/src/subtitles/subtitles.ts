import type { NarrationWord } from '@linetest/contracts';
import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameViewport,
  PreparedClip,
} from '../core/frame-types.js';
import { relativeBox, safeArea, textEm } from '../core/geometry.js';
import { panel, textPart } from '../primitives/parts.js';
import {
  subtitleBaseFont,
  SUBTITLE_LINE_STEP_MULT,
  SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS,
  SUBTITLE_SECONDARY_BASE_MULT,
  SUBTITLE_SECONDARY_PAD_MULT,
  SUBTITLE_STYLE_METRICS,
  computeSubtitleOccupiedBounds,
  type SubtitleStyleKey,
} from './bounds.js';
import { buildLineRuns, type BuildLineRunsInput, type SubtitleRun } from './runs.js';
import { SUBTITLE_MIN_FONT_RATIO, wrapSubtitleToTwoLines } from './subtitle-pagination.js';
import type { SubtitlePage } from './types.js';

export type { SubtitleOccupiedBounds, SubtitleOccupiedBoundsOptions } from './types.js';
export { SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS, computeSubtitleOccupiedBounds };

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

interface WrappedRunsInput {
  readonly rawText: string | undefined;
  readonly maxLineEm: number;
  readonly keywords: readonly string[];
  readonly wordAccent: BuildLineRunsInput['wordAccent'];
  readonly words: readonly NarrationWord[];
  readonly relativeTick: number;
}

function buildWrappedRows(input: WrappedRunsInput): SubtitleRun[][] {
  if (!input.rawText?.trim()) return [];
  const wordState = { index: 0 };
  const rows: SubtitleRun[][] = [];
  for (const lineText of wrapSubtitleToTwoLines(input.rawText, input.maxLineEm)) {
    const lineRuns = buildLineRuns({
      lineText,
      keywords: input.keywords,
      wordAccent: input.wordAccent,
      words: input.words,
      wordState,
      relativeTick: input.relativeTick,
    });
    if (lineRuns.length) rows.push(lineRuns);
  }
  return rows;
}

interface SubtitleRowsResult {
  readonly id: string;
  readonly mainRows: SubtitleRun[][];
  readonly secondaryRows: SubtitleRun[][];
}

function collectSubtitleRows(
  clip: PreparedClip,
  tick: number,
  view: FrameViewport,
  opts: { readonly styleKey: SubtitleStyleKey; readonly maxLineEmAtMinFont: number },
): SubtitleRowsResult | undefined {
  const clipStart = clip.timing.range.startTick;
  const relativeTick = tick - clipStart;
  const payload = clip.payload;
  if (payload.kind !== 'narration') {
    const cue = clip.cues
      .filter((c) => c.atTick <= relativeTick)
      .sort((a, b) => b.atTick - a.atTick)[0];
    return cue
      ? { id: cue.id, mainRows: [[{ text: cue.label, ink: 'foreground' }]], secondaryRows: [] }
      : undefined;
  }
  const page = lookupSubtitlePage(payload.pages[view.aspectRatio], tick);
  if (!page) return undefined;
  const keywords = payload.highlights ?? [];
  const pageRelStart = page.startTick - clipStart;
  const pageRelEnd = page.endTick - clipStart;
  const pageWords = payload.words.filter(
    (word) => word.endTick > pageRelStart && word.startTick < pageRelEnd,
  );
  const { styleKey } = opts;
  const mainRows = buildWrappedRows({
    rawText: page.text,
    maxLineEm: opts.maxLineEmAtMinFont,
    keywords,
    wordAccent: styleKey === 'bar' || styleKey === 'kinetic_bold' ? styleKey : undefined,
    words: pageWords,
    relativeTick,
  });
  const secRatioForWrap = mainRows.length ? SUBTITLE_STYLE_METRICS[styleKey].secondaryFontRatio : 1;
  const secondaryRows = buildWrappedRows({
    rawText: page.secondaryText,
    maxLineEm: opts.maxLineEmAtMinFont / secRatioForWrap,
    keywords,
    wordAccent: undefined,
    words: [],
    relativeTick,
  });
  return { id: clip.id, mainRows, secondaryRows };
}

interface RowRenderStyle {
  readonly font: number;
  readonly secFont: number;
  readonly mainLineStep: number;
  readonly secLineStep: number;
  readonly mainHeight: number;
  readonly singleMainHeight: number;
  readonly secSingleHeight: number;
  readonly stacked: boolean;
  readonly width: number;
  readonly styleKey: SubtitleStyleKey;
  readonly theme: EvaluatedFrame['theme'];
}

function runColorHex(
  run: SubtitleRun,
  secondaryLine: boolean,
  styleKey: SubtitleStyleKey,
  theme: EvaluatedFrame['theme'],
): string | undefined {
  if (run.highlight) return theme.subtitleHighlightColor ?? theme.accent;
  if (styleKey === 'bar') return undefined;
  if (styleKey === 'kinetic_bold' && !secondaryLine) return '#ffffff';
  return secondaryLine ? '#d4dbe3' : '#f8fafc';
}

function renderSubtitleRows(
  rows: readonly SubtitleRun[][],
  rowEms: readonly number[],
  secondaryLine: boolean,
  style: RowRenderStyle,
) {
  const size = secondaryLine ? style.secFont : style.font;
  const step = secondaryLine ? style.secLineStep : style.mainLineStep;
  const baseY =
    secondaryLine && style.stacked
      ? style.mainHeight + (style.secSingleHeight - size * 1.25) / 2
      : (style.singleMainHeight - size * 1.25) / 2;
  const weight = style.styleKey === 'kinetic_bold' ? 800 : 600;
  return rows.flatMap((line, rowIndex) => {
    const em = rowEms[rowIndex] ?? 0;
    const y = baseY + rowIndex * step;
    let x = (style.width - em * style.font) / 2;
    return line.map((run) => {
      const colorHex = runColorHex(run, secondaryLine, style.styleKey, style.theme);
      const part = textPart(run.text, { x, y }, size, {
        ink: run.ink,
        opacity: 1,
        ...(style.styleKey !== 'bar' && { fontWeight: weight }),
        ...(colorHex && { colorHex }),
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

function subtitleBackground(width: number, height: number, font: number, style: SubtitleStyleKey) {
  if (style === 'cinema' || style === 'kinetic_bold') return [];
  if (style === 'pill') {
    return [
      panel({ x: 0, y: 0, width, height }, 'background', 0.84, {
        rx: height * 0.28,
        fillHex: '#18181b',
        stroke: 'foreground',
        strokeOpacity: 0.14,
        strokeWidth: Math.max(1, font * 0.04),
      }),
    ];
  }
  return [panel({ x: 0, y: 0, width, height }, 'background', 0.9)];
}

interface LayoutInputs {
  readonly band: Box;
  readonly baseFont: number;
  readonly minFont: number;
  readonly usableWidth: number;
  readonly padEm: number;
  readonly bottomOffset: number;
  readonly styleKey: SubtitleStyleKey;
  readonly theme: EvaluatedFrame['theme'];
}

function computeSubtitleBoxAndStyle(collected: SubtitleRowsResult, cfg: LayoutInputs) {
  const { mainRows, secondaryRows } = collected;
  const mainRowEms = mainRows.map((row) => row.reduce((w, r) => w + textEm(r.text), 0));
  const metrics = SUBTITLE_STYLE_METRICS[cfg.styleKey];
  const secondaryRatio = mainRows.length ? metrics.secondaryFontRatio : 1;
  const secondaryRowEms = secondaryRows.map(
    (row) => row.reduce((w, r) => w + textEm(r.text), 0) * secondaryRatio,
  );
  const totalEm = Math.max(0, ...mainRowEms, ...secondaryRowEms);
  const font = Math.max(
    cfg.minFont,
    Math.min(cfg.baseFont, cfg.usableWidth / Math.max(1, totalEm * 1.06 + cfg.padEm)),
  );
  const singleMainHeight = font * metrics.singleMainHeightMult;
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
  const padX = font * (cfg.styleKey === 'pill' ? 0.72 : 0.5);
  const width =
    cfg.styleKey === 'cinema' || cfg.styleKey === 'kinetic_bold'
      ? cfg.band.width
      : Math.min(cfg.band.width, totalEm * 1.04 * font + padX * 2);
  const box = {
    x: cfg.band.x + (cfg.band.width - width) / 2,
    y: cfg.band.y + cfg.band.height - height - cfg.bottomOffset,
    width,
    height,
  };
  const renderStyle: RowRenderStyle = {
    font,
    secFont,
    mainLineStep,
    secLineStep,
    mainHeight,
    singleMainHeight,
    secSingleHeight,
    stacked,
    width,
    styleKey: cfg.styleKey,
    theme: cfg.theme,
  };
  return { box, width, height, font, mainRowEms, secondaryRowEms, renderStyle };
}

/** `evaluateSubtitle` 的帧求值输入参数。 */
export interface EvaluateSubtitleInput {
  readonly clip: PreparedClip;
  readonly tick: number;
  readonly layer: Box;
  readonly view: FrameViewport;
  readonly bottomOffset: number;
  readonly theme: EvaluatedFrame['theme'];
}

/** 抽帧阶段纯函数求值字幕元素：消费准备期固化的分屏表，按最小可读字号布局最多 2 行主/副字幕。 */
export function evaluateSubtitle(input: EvaluateSubtitleInput): FrameElement[] {
  const { clip, tick, layer, view, bottomOffset, theme } = input;
  const safe = safeArea(view);
  const band = relativeBox(layer, {
    x: safe.x / view.widthPx,
    y: safe.y / view.heightPx,
    width: safe.width / view.widthPx,
    height: safe.height / view.heightPx,
  });
  const styleKey: SubtitleStyleKey = theme.subtitleStyle ?? 'bar';
  const shortSide = Math.min(view.widthPx, view.heightPx);
  const baseFont = subtitleBaseFont(styleKey, 1, shortSide, band.height);
  // 最小可读字号在 1080p 下不低于 40px（按短边等比换算），且不超过样式基准字号。
  const minFont = Math.min(baseFont, shortSide * SUBTITLE_MIN_FONT_RATIO);
  const usableWidth = band.width * 0.92;
  const padEm = styleKey === 'pill' ? 1.4 : 1;
  const maxLineEmAtMinFont = Math.max(1, (usableWidth / Math.max(1, minFont) - padEm) / 1.06);

  const collected = collectSubtitleRows(clip, tick, view, { styleKey, maxLineEmAtMinFont });
  if (!collected || (!collected.mainRows.length && !collected.secondaryRows.length)) return [];

  const layout = computeSubtitleBoxAndStyle(collected, {
    band,
    baseFont: subtitleBaseFont(styleKey, collected.mainRows.length, shortSide, band.height),
    minFont,
    usableWidth,
    padEm,
    bottomOffset,
    styleKey,
    theme,
  });

  return [
    {
      id: collected.id,
      kind: 'subtitle',
      ...((styleKey === 'cinema' || styleKey === 'kinetic_bold') && { subtitleStyle: styleKey }),
      box: layout.box,
      width: layout.width,
      height: layout.height,
      opacity: 1,
      actions: [],
      parts: [
        ...subtitleBackground(layout.width, layout.height, layout.font, styleKey),
        ...renderSubtitleRows(collected.mainRows, layout.mainRowEms, false, layout.renderStyle),
        ...renderSubtitleRows(
          collected.secondaryRows,
          layout.secondaryRowEms,
          true,
          layout.renderStyle,
        ),
      ],
    },
  ];
}
