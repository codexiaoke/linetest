/**
 * `principle_distribution_compare` 堆叠比例条与横/竖柱状图几何计算模块。
 */

import type { PrincipleDistributionMode } from '@linetest/contracts';
import type { PrincipleLayoutGrid, PrincipleRect } from '../principle-types.js';
import {
  estimateDistributionLabelWidthPx,
  layoutDistributionResidualRows,
  layoutLandscapeDistributionPanels,
  layoutPortraitDistributionPanels,
  spreadHorizontalBoxes,
  type BarItemLayout,
  type DistributionCompareLayout,
  type DistributionLayoutProps,
  type StackedSegmentLayout,
} from './distribution-compare-panels.js';

export type {
  BarItemLayout,
  DistributionCompareLayout,
  DistributionLayoutProps,
  StackedSegmentLayout,
};

interface ChartContext {
  readonly compareBox: PrincipleRect;
  readonly padX: number;
  readonly padY: number;
  readonly legendH: number;
  readonly unit: number;
  readonly axisFontPx: number;
  readonly props: DistributionLayoutProps;
}

interface StackedEntryDraft {
  readonly catIdx: number;
  readonly val: number;
  readonly rect: PrincipleRect;
  readonly inside: boolean;
  readonly labelW: number;
}

function buildStackedSegmentDrafts(
  ctx: ChartContext,
  plotBox: PrincipleRect,
  row: {
    readonly values: readonly number[];
    readonly barY: number;
    readonly barH: number;
    readonly segLabelFs: number;
  },
): StackedEntryDraft[] {
  const { unit, axisFontPx, props } = ctx;
  const catCount = Math.max(2, props.categories.length);
  const sum = row.values.reduce((acc, v) => acc + v, 0) || 1;
  const drafts: StackedEntryDraft[] = [];
  let cursorX = plotBox.x;

  for (let c = 0; c < catCount; c++) {
    const val = row.values[c] ?? 0;
    const segW =
      c === catCount - 1
        ? Math.max(0, plotBox.x + plotBox.width - cursorX)
        : plotBox.width * Math.max(0, val / sum);
    const pct = Math.round(val * 100);
    const fullText = `${props.categories[c] ?? ''} ${pct}%`;
    const shortText = `${pct}%`;
    const fullW = estimateDistributionLabelWidthPx(fullText, row.segLabelFs);
    const shortW = estimateDistributionLabelWidthPx(shortText, axisFontPx);
    const rect: PrincipleRect = { x: cursorX, y: row.barY, width: segW, height: row.barH };
    const fitsFull = segW >= fullW + 18 * unit;
    const fitsShort = segW >= shortW + 16 * unit;
    drafts.push({
      catIdx: c,
      val,
      rect,
      inside: fitsFull || fitsShort,
      labelW: fitsFull
        ? fullW
        : fitsShort
          ? shortW
          : Math.min(
              plotBox.width * 0.42,
              estimateDistributionLabelWidthPx(fullText, axisFontPx) + 12 * unit,
            ),
    });
    cursorX += segW;
  }
  return drafts;
}

function buildStackedRowSegments(
  ctx: ChartContext,
  plotBox: PrincipleRect,
  row: {
    readonly values: readonly number[];
    readonly barY: number;
    readonly barH: number;
    readonly segLabelFs: number;
  },
): StackedSegmentLayout[] {
  const { unit } = ctx;
  const drafts = buildStackedSegmentDrafts(ctx, plotBox, row);
  const outsideRequests = drafts
    .filter((e) => !e.inside)
    .map((e) => ({ index: e.catIdx, cx: e.rect.x + e.rect.width / 2, width: e.labelW }));
  const placedOutside = spreadHorizontalBoxes(
    outsideRequests,
    plotBox.x,
    plotBox.x + plotBox.width,
    Math.round(10 * unit),
  );

  return drafts.map((entry) => {
    if (entry.inside) {
      return {
        categoryIndex: entry.catIdx,
        value: entry.val,
        rect: entry.rect,
        labelPlacement: 'inside',
        labelBox: {
          x: entry.rect.x + Math.max(0, (entry.rect.width - entry.labelW) / 2),
          y: entry.rect.y + Math.max(0, (entry.rect.height - row.segLabelFs) / 2),
          width: Math.min(entry.rect.width, entry.labelW),
          height: row.segLabelFs,
        },
      };
    }
    const slot = placedOutside.get(entry.catIdx) ?? { x: plotBox.x, width: entry.labelW };
    return {
      categoryIndex: entry.catIdx,
      value: entry.val,
      rect: entry.rect,
      labelPlacement: 'outside',
      labelBox: {
        x: slot.x,
        y: row.barY + row.barH + Math.round(14 * unit),
        width: slot.width,
        height: Math.round(28 * unit),
      },
    };
  });
}

function layoutStackedChart(ctx: ChartContext) {
  const { compareBox, padX, padY, legendH, unit, props } = ctx;
  const seriesCount = Math.max(1, props.series.length);
  const innerTop = compareBox.y + padY + legendH + Math.round(14 * unit);
  const plotBox: PrincipleRect = {
    x: compareBox.x + padX,
    y: innerTop,
    width: compareBox.width - padX * 2,
    height: Math.max(120 * unit, compareBox.y + compareBox.height - padY - innerTop),
  };
  const rowGap = seriesCount > 1 ? Math.round(22 * unit) : 0;
  const rowSlotH = (plotBox.height - rowGap * (seriesCount - 1)) / seriesCount;
  const labelHeadH = Math.round(36 * unit);
  const calloutFootH = Math.round(44 * unit);
  const barH = Math.max(
    46 * unit,
    Math.min(Math.round(98 * unit), rowSlotH - labelHeadH - calloutFootH - 12 * unit),
  );
  const segLabelFs = Math.round(Math.max(24 * unit, Math.min(28 * unit, barH * 0.36)));

  const stackedRows: StackedSegmentLayout[][] = [];
  for (let s = 0; s < seriesCount; s++) {
    const slotTop = plotBox.y + s * (rowSlotH + rowGap);
    const barY =
      slotTop + labelHeadH + Math.max(0, (rowSlotH - labelHeadH - calloutFootH - barH) / 2);
    stackedRows.push(
      buildStackedRowSegments(ctx, plotBox, {
        values: props.series[s]?.values ?? [],
        barY,
        barH,
        segLabelFs,
      }),
    );
  }
  return { plotBox, stackedRows, barItems: [] as BarItemLayout[] };
}

function layoutHorizontalBars(ctx: ChartContext) {
  const { compareBox, padX, padY, legendH, unit, axisFontPx, props } = ctx;
  const catCount = Math.max(2, props.categories.length);
  const seriesCount = Math.max(1, props.series.length);
  const catColW = Math.round(Math.min(compareBox.width * 0.22, 168 * unit));
  const rightValW = Math.round(92 * unit);
  const trackX = compareBox.x + padX + catColW + Math.round(12 * unit);
  const trackW = Math.max(120 * unit, compareBox.x + compareBox.width - padX - rightValW - trackX);
  const trackTop = compareBox.y + padY + legendH + Math.round(12 * unit);
  const trackH = Math.max(
    120 * unit,
    compareBox.y + compareBox.height - padY - Math.round(34 * unit) - trackTop,
  );
  const plotBox: PrincipleRect = { x: trackX, y: trackTop, width: trackW, height: trackH };

  const rowGap = Math.round((catCount >= 7 ? 10 : 16) * unit);
  const rowH = (trackH - rowGap * (catCount - 1)) / catCount;
  const barGap = seriesCount > 1 ? Math.round(6 * unit) : 0;
  const barH = Math.max(
    14 * unit,
    Math.min(Math.round(44 * unit), (rowH - barGap * (seriesCount - 1)) / seriesCount),
  );
  const groupH = barH * seriesCount + barGap * (seriesCount - 1);

  const barItems: BarItemLayout[] = [];
  for (let c = 0; c < catCount; c++) {
    const rowTop = trackTop + c * (rowH + rowGap) + (rowH - groupH) / 2;
    for (let s = 0; s < seriesCount; s++) {
      const val = props.series[s]?.values[c] ?? 0;
      const barW = Math.max(0, Math.min(1, val)) * trackW;
      const by = rowTop + s * (barH + barGap);
      barItems.push({
        seriesIndex: s,
        categoryIndex: c,
        value: val,
        barRect: { x: trackX, y: by, width: barW, height: barH },
        valueLabelBox: {
          x: trackX + barW + Math.round(10 * unit),
          y: by + Math.max(0, (barH - axisFontPx) / 2),
          width: rightValW - Math.round(10 * unit),
          height: Math.max(barH, axisFontPx),
        },
      });
    }
  }
  return { plotBox, barItems, stackedRows: [] as StackedSegmentLayout[][] };
}

function layoutVerticalBars(ctx: ChartContext) {
  const { compareBox, padX, padY, legendH, unit, props } = ctx;
  const catCount = Math.max(2, props.categories.length);
  const seriesCount = Math.max(1, props.series.length);
  const plotX = compareBox.x + padX + Math.round(84 * unit);
  const plotW = Math.max(120 * unit, compareBox.x + compareBox.width - padX - plotX);
  const plotY = compareBox.y + padY + legendH + Math.round(52 * unit);
  const plotH = Math.max(
    120 * unit,
    compareBox.y + compareBox.height - padY - Math.round(48 * unit) - plotY,
  );
  const plotBox: PrincipleRect = { x: plotX, y: plotY, width: plotW, height: plotH };

  const groupSlotW = plotW / catCount;
  const innerGroupW = Math.max(20 * unit, groupSlotW - Math.max(8 * unit, groupSlotW * 0.14) * 2);
  const barGap = seriesCount > 1 ? Math.max(4 * unit, Math.min(12 * unit, innerGroupW * 0.08)) : 0;
  const barW = Math.min(
    Math.round(88 * unit),
    (innerGroupW - barGap * (seriesCount - 1)) / seriesCount,
  );
  const actualGroupW = barW * seriesCount + barGap * (seriesCount - 1);
  const labelH = Math.round(28 * unit);
  const minLabelY = compareBox.y + padY + legendH + 2 * unit;

  const barItems: BarItemLayout[] = [];
  for (let c = 0; c < catCount; c++) {
    const groupStartX = plotX + c * groupSlotW + (groupSlotW - actualGroupW) / 2;
    const ys: number[] = [];
    for (let s = 0; s < seriesCount; s++) {
      const val = props.series[s]?.values[c] ?? 0;
      const barH = Math.max(0, Math.min(1, val)) * plotH;
      const bx = groupStartX + s * (barW + barGap);
      const by = plotY + plotH - barH;
      ys.push(by);
      const labelW = Math.min(groupSlotW * 0.56, Math.max(barW, Math.round(58 * unit)));
      const needsLift =
        s === 1 && barW < 56 * unit && Math.abs((ys[0] ?? by) - by) < labelH + 6 * unit;
      const rawLabelY = needsLift
        ? Math.min(by, ys[0] ?? by) - labelH * 2 - Math.round(12 * unit)
        : by - labelH - Math.round(8 * unit);
      barItems.push({
        seriesIndex: s,
        categoryIndex: c,
        value: val,
        barRect: { x: bx, y: by, width: barW, height: barH },
        valueLabelBox: {
          x: Math.max(plotX, Math.min(plotX + plotW - labelW, bx + barW / 2 - labelW / 2)),
          y: Math.max(minLabelY, rawLabelY),
          width: labelW,
          height: labelH,
        },
      });
    }
  }
  return { plotBox, barItems, stackedRows: [] as StackedSegmentLayout[][] };
}

/** 计算 `principle_distribution_compare` 横竖屏完整几何布局。 */
export function buildDistributionCompareLayout(
  grid: PrincipleLayoutGrid,
  props: DistributionLayoutProps,
): DistributionCompareLayout {
  const { main, portrait, unit } = grid;
  const mode: PrincipleDistributionMode = props.mode ?? 'bars';
  const showResidual = Boolean(props.residual?.show && props.series.length >= 2);
  const hasHighlight = Boolean(props.highlight);
  const catCount = Math.max(2, props.categories.length);

  const primaryFontPx = Math.round(Math.max(40 * unit, (portrait ? 44 : 46) * unit));
  const secondaryFontPx = Math.round(Math.max(28 * unit, (portrait ? 29 : 30) * unit));
  const axisFontPx = Math.round(Math.max(24 * unit, 25 * unit));

  const panels = portrait
    ? layoutPortraitDistributionPanels(main, unit, showResidual, hasHighlight)
    : layoutLandscapeDistributionPanels(main, unit, showResidual, hasHighlight);
  const horizontalBars = mode === 'bars' && portrait;
  const padX = Math.round(26 * unit);
  const chartCtx: ChartContext = {
    compareBox: panels.compareBox,
    padX,
    padY: Math.round(22 * unit),
    legendH: Math.round((mode === 'stacked' && catCount > 4 ? 74 : 46) * unit),
    unit,
    axisFontPx,
    props,
  };
  const chart =
    mode === 'stacked'
      ? layoutStackedChart(chartCtx)
      : horizontalBars
        ? layoutHorizontalBars(chartCtx)
        : layoutVerticalBars(chartCtx);

  return {
    grid,
    header: grid.header,
    mode,
    horizontalBars,
    ...panels,
    ...chart,
    residualRowBoxes: layoutDistributionResidualRows(panels.residualBox, catCount, padX, unit),
    primaryFontPx,
    secondaryFontPx,
    axisFontPx,
  };
}
