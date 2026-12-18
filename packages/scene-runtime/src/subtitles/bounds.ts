import { WorkSubtitleStyleSchema, type WorkSubtitleStyle } from '@linetest/contracts';
import type { FrameViewport } from '../core/geometry-types.js';
import { safeArea } from '../core/geometry.js';
import { SUBTITLE_PAGINATION_LIMITS } from './subtitle-pagination.js';
import type { SubtitleOccupiedBounds, SubtitleOccupiedBoundsOptions } from './types.js';

export type SubtitleStyleKey = WorkSubtitleStyle;

/** 字幕排版样式参数表：`evaluateSubtitle` 与 `computeSubtitleOccupiedBounds` 共用唯一事实源。 */
export const SUBTITLE_STYLE_METRICS: Readonly<
  Record<
    SubtitleStyleKey,
    {
      readonly fontShortSideRatio: number;
      readonly singleMainHeightMult: number;
      readonly secondaryFontRatio: number;
    }
  >
> = {
  kinetic_bold: { fontShortSideRatio: 0.052, singleMainHeightMult: 1.5, secondaryFontRatio: 0.68 },
  cinema: { fontShortSideRatio: 0.045, singleMainHeightMult: 1.6, secondaryFontRatio: 0.72 },
  bar: { fontShortSideRatio: 0.045, singleMainHeightMult: 1.6, secondaryFontRatio: 0.72 },
  pill: { fontShortSideRatio: 0.044, singleMainHeightMult: 1.56, secondaryFontRatio: 0.8 },
};
const SUBTITLE_BAND_FONT_CAP_RATIO = 0.14;
export const SUBTITLE_LINE_STEP_MULT = 1.28;
export const SUBTITLE_SECONDARY_BASE_MULT = 1.25;
export const SUBTITLE_SECONDARY_PAD_MULT = 0.04;

/** 口播短句用大字，折成两行时收至短边 1080 下的 50px，保留既有模板的双行净空。 */
export function subtitleBaseFont(
  style: SubtitleStyleKey,
  mainLines: number,
  shortSide: number,
  bandHeight: number,
): number {
  const ratio =
    style === 'kinetic_bold' && mainLines > 1
      ? 50 / 1080
      : SUBTITLE_STYLE_METRICS[style].fontShortSideRatio;
  return Math.min(shortSide * ratio, bandHeight * SUBTITLE_BAND_FONT_CAP_RATIO);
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
    : WorkSubtitleStyleSchema.options;

  let maxHeightPx = 0;
  for (const style of styles) {
    const metrics = SUBTITLE_STYLE_METRICS[style];
    const baseFont = subtitleBaseFont(style, mainLines, shortSide, safe.height);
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
