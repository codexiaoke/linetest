/**
 * `principle_distribution_compare` 面板分区、外侧标签避让与残差行布局辅助模块。
 */

import type {
  PrincipleDistributionCompareProps,
  PrincipleDistributionMode,
} from '@linetest/contracts';
import type { PrincipleLayoutGrid, PrincipleRect } from '../principle-types.js';

/** 堆叠比例条中单个类别段的几何与标签安放信息（用于单测验证防挤压与防重叠）。 */
export interface StackedSegmentLayout {
  readonly categoryIndex: number;
  readonly value: number;
  readonly rect: PrincipleRect;
  readonly labelPlacement: 'inside' | 'outside';
  readonly labelBox: PrincipleRect;
}

/** 并排柱状图单个柱体的几何与外侧数值标签包围盒。 */
export interface BarItemLayout {
  readonly seriesIndex: number;
  readonly categoryIndex: number;
  readonly value: number;
  readonly barRect: PrincipleRect;
  readonly valueLabelBox: PrincipleRect;
}

/** `principle_distribution_compare` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface DistributionCompareLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly mode: PrincipleDistributionMode;
  readonly horizontalBars: boolean;
  readonly compareBox: PrincipleRect;
  readonly highlightBox: PrincipleRect | null;
  readonly residualBox: PrincipleRect | null;
  readonly plotBox: PrincipleRect;
  readonly barItems: readonly BarItemLayout[];
  readonly stackedRows: readonly (readonly StackedSegmentLayout[])[];
  readonly residualRowBoxes: readonly PrincipleRect[];
  readonly primaryFontPx: number;
  readonly secondaryFontPx: number;
  readonly axisFontPx: number;
}

export type DistributionLayoutProps = Pick<
  PrincipleDistributionCompareProps,
  'categories' | 'series' | 'mode' | 'residual' | 'highlight'
>;

export interface DistributionPanels {
  readonly compareBox: PrincipleRect;
  readonly highlightBox: PrincipleRect | null;
  readonly residualBox: PrincipleRect | null;
}

/** 估算标签像素宽（用于判定段内/外置与外侧排布防碰撞）。 */
export function estimateDistributionLabelWidthPx(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.34;
    else em += 0.62;
  }
  return em * fontSize;
}

/** 在有限水平区间 `[minX, maxX]` 内对多个外侧标注做贪心防重叠排布。 */
export function spreadHorizontalBoxes(
  desiredCenters: readonly {
    readonly index: number;
    readonly cx: number;
    readonly width: number;
  }[],
  minX: number,
  maxX: number,
  gap: number,
): Map<number, { readonly x: number; readonly width: number }> {
  const sorted = [...desiredCenters].sort((a, b) => a.cx - b.cx);
  const placed: { index: number; x: number; width: number }[] = [];
  const span = Math.max(20, maxX - minX);
  const totalNeeded =
    sorted.reduce((s, item) => s + item.width, 0) + Math.max(0, sorted.length - 1) * gap;
  const scale = totalNeeded > span ? span / totalNeeded : 1;
  const effGap = gap * scale;

  for (const item of sorted) {
    const w = item.width * scale;
    let x = Math.max(minX, Math.min(maxX - w, item.cx - w / 2));
    const prev = placed[placed.length - 1];
    if (prev && x < prev.x + prev.width + effGap) x = prev.x + prev.width + effGap;
    placed.push({ index: item.index, x, width: w });
  }

  const last = placed[placed.length - 1];
  if (last && last.x + last.width > maxX) {
    let cursorRight = maxX;
    for (let i = placed.length - 1; i >= 0; i--) {
      const cur = placed[i];
      if (!cur) continue;
      cur.x = Math.max(minX, Math.min(cur.x, cursorRight - cur.width));
      cursorRight = cur.x - effGap;
    }
  }

  const out = new Map<number, { readonly x: number; readonly width: number }>();
  for (const p of placed) out.set(p.index, { x: p.x, width: p.width });
  return out;
}

/** 竖屏 9:16 纵向依次排布对比图、可选高亮条与可选残差区。 */
export function layoutPortraitDistributionPanels(
  main: PrincipleRect,
  unit: number,
  showResidual: boolean,
  hasHighlight: boolean,
): DistributionPanels {
  const gapY = Math.round(22 * unit);
  if (showResidual && hasHighlight) {
    const hlH = Math.round(156 * unit);
    const cmpH = Math.round((main.height - hlH - gapY * 2) * 0.54);
    const resH = Math.max(240 * unit, main.height - cmpH - hlH - gapY * 2);
    const compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
    const highlightBox = {
      x: main.x,
      y: compareBox.y + cmpH + gapY,
      width: main.width,
      height: hlH,
    };
    const residualBox = {
      x: main.x,
      y: highlightBox.y + hlH + gapY,
      width: main.width,
      height: resH,
    };
    return { compareBox, highlightBox, residualBox };
  }
  if (showResidual) {
    const cmpH = Math.round((main.height - gapY) * 0.53);
    return {
      compareBox: { x: main.x, y: main.y, width: main.width, height: cmpH },
      highlightBox: null,
      residualBox: {
        x: main.x,
        y: main.y + cmpH + gapY,
        width: main.width,
        height: main.height - cmpH - gapY,
      },
    };
  }
  if (hasHighlight) {
    const hlH = Math.round(224 * unit);
    const cmpH = main.height - hlH - gapY;
    return {
      compareBox: { x: main.x, y: main.y, width: main.width, height: cmpH },
      highlightBox: { x: main.x, y: main.y + cmpH + gapY, width: main.width, height: hlH },
      residualBox: null,
    };
  }
  return { compareBox: { ...main }, highlightBox: null, residualBox: null };
}

/** 横屏 16:9 左右分区排布对比图、可选高亮卡与可选残差区。 */
export function layoutLandscapeDistributionPanels(
  main: PrincipleRect,
  unit: number,
  showResidual: boolean,
  hasHighlight: boolean,
): DistributionPanels {
  const gapX = Math.round(28 * unit);
  if (showResidual) {
    const leftW = Math.round((main.width - gapX) * 0.56);
    const rightW = main.width - leftW - gapX;
    const residualBox = { x: main.x + leftW + gapX, y: main.y, width: rightW, height: main.height };
    if (hasHighlight) {
      const hlH = Math.round(132 * unit);
      const gapY = Math.round(20 * unit);
      const compareBox = { x: main.x, y: main.y, width: leftW, height: main.height - hlH - gapY };
      return {
        compareBox,
        highlightBox: {
          x: main.x,
          y: compareBox.y + compareBox.height + gapY,
          width: leftW,
          height: hlH,
        },
        residualBox,
      };
    }
    return {
      compareBox: { x: main.x, y: main.y, width: leftW, height: main.height },
      highlightBox: null,
      residualBox,
    };
  }
  if (hasHighlight) {
    const leftW = Math.round((main.width - gapX) * 0.65);
    return {
      compareBox: { x: main.x, y: main.y, width: leftW, height: main.height },
      highlightBox: {
        x: main.x + leftW + gapX,
        y: main.y,
        width: main.width - leftW - gapX,
        height: main.height,
      },
      residualBox: null,
    };
  }
  return { compareBox: { ...main }, highlightBox: null, residualBox: null };
}

/** 计算残差面板内各类别行包围盒。 */
export function layoutDistributionResidualRows(
  residualBox: PrincipleRect | null,
  catCount: number,
  padX: number,
  unit: number,
): PrincipleRect[] {
  if (!residualBox) return [];
  const resHeadH = Math.round(108 * unit);
  const rowsTop = residualBox.y + resHeadH;
  const rowsH = Math.max(80 * unit, residualBox.height - resHeadH - Math.round(46 * unit));
  const rowGap = Math.round((catCount >= 7 ? 8 : 14) * unit);
  const rowH = (rowsH - rowGap * (catCount - 1)) / catCount;
  const rows: PrincipleRect[] = [];
  for (let c = 0; c < catCount; c++) {
    rows.push({
      x: residualBox.x + padX,
      y: rowsTop + c * (rowH + rowGap),
      width: residualBox.width - padX * 2,
      height: rowH,
    });
  }
  return rows;
}
