/**
 * `principle_param_sweep` 横竖屏卡片分区与坐标轴布局模块。
 */

import {
  clampNum,
  computeNiceAxisTicks,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from '../principle-template-base.js';
import {
  interpolateSweepY,
  placeSweepBandLabels,
  placeSweepPointLabels,
  type ParamSweepLayoutProps,
} from './param-sweep-annotations.js';

export { interpolateSweepY, type ParamSweepLayoutProps };

/** 参数扫描曲线模板字号档位（用于布局测试断言 1080p 字号下限）。 */
export interface ParamSweepFontSizes {
  readonly titlePx: number;
  readonly primaryValuePx: number;
  readonly secondaryPx: number;
  readonly tickPx: number;
}

/** 参数扫描曲线模板完整布局包围盒（供渲染校验与安全区/防重叠单测复用）。 */
export interface ParamSweepLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly chartCard: PrincipleRect;
  readonly plotRect: PrincipleRect;
  readonly legendBox: PrincipleRect;
  readonly legendItemBoxes: readonly PrincipleRect[];
  readonly readoutBox: PrincipleRect | null;
  readonly formulaBox: PrincipleRect | null;
  readonly bandLabelBoxes: readonly PrincipleRect[];
  readonly pointLabelBoxes: readonly PrincipleRect[];
  readonly xTicks: readonly number[];
  readonly yTicks: readonly number[];
  readonly yMin: number;
  readonly yMax: number;
  readonly fontSizes: ParamSweepFontSizes;
}

function scanSeriesYBounds(series: ParamSweepLayoutProps['series']) {
  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (const s of series) {
    for (const pt of s.points) {
      if (pt[1] < dataMin) dataMin = pt[1];
      if (pt[1] > dataMax) dataMax = pt[1];
    }
  }
  return Number.isFinite(dataMin) && Number.isFinite(dataMax)
    ? { dataMin, dataMax }
    : { dataMin: 0, dataMax: 1 };
}

function resolveAxesRange(props: ParamSweepLayoutProps, portrait: boolean) {
  const { dataMin, dataMax } = scanSeriesYBounds(props.series);
  const dataSpan = Math.max(1e-3, dataMax - dataMin);
  const fallbackMin = dataMin >= 0 && dataMin <= dataSpan * 0.45 ? 0 : dataMin - dataSpan * 0.08;
  const autoMin = props.yAxis.min ?? fallbackMin;
  const autoMax = props.yAxis.max ?? dataMax + dataSpan * 0.14;
  const niceY = computeNiceAxisTicks(autoMin, autoMax, 5);
  const yMin = props.yAxis.min ?? niceY.min;
  const yMax = props.yAxis.max ?? niceY.max;
  const yTicks =
    props.yAxis.ticks ?? niceY.ticks.filter((v) => v >= yMin - 1e-6 && v <= yMax + 1e-6);
  const xMin = props.xAxis.min;
  const xMax = props.xAxis.max;
  const xTicks =
    props.xAxis.ticks ??
    computeNiceAxisTicks(xMin, xMax, portrait ? 4 : 5).ticks.filter(
      (v) => v >= xMin - 1e-6 && v <= xMax + 1e-6,
    );
  return { xMin, xMax, xTicks, yMin, yMax, yTicks };
}

function layoutPortraitSweepCards(
  grid: PrincipleLayoutGrid,
  flags: {
    readonly seriesCount: number;
    readonly hasMarker: boolean;
    readonly hasFormula: boolean;
    readonly hasFormulaNote: boolean;
  },
) {
  const { main, unit: u } = grid;
  const gapY = Math.round((flags.hasFormula && flags.hasMarker ? 16 : 20) * u);
  let topCursor = main.y;
  let readoutBox: PrincipleRect | null = null;
  let formulaBox: PrincipleRect | null = null;
  if (flags.hasMarker) {
    const readoutH = Math.round((flags.seriesCount >= 3 ? 228 : 192) * u);
    readoutBox = { x: main.x, y: topCursor, width: main.width, height: readoutH };
    topCursor = readoutBox.y + readoutBox.height + gapY;
  }
  if (flags.hasFormula) {
    const formulaH = Math.round((flags.hasFormulaNote ? 148 : 112) * u);
    formulaBox = { x: main.x, y: topCursor, width: main.width, height: formulaH };
    topCursor = formulaBox.y + formulaBox.height + gapY;
  }
  const legendRows = flags.seriesCount >= 3 ? 2 : 1;
  const legendH = Math.round((legendRows === 2 ? 136 : 92) * u);
  const legendBox: PrincipleRect = {
    x: main.x,
    y: main.y + main.height - legendH,
    width: main.width,
    height: legendH,
  };
  const chartCard: PrincipleRect = {
    x: main.x,
    y: topCursor,
    width: main.width,
    height: Math.max(220 * u, legendBox.y - gapY - topCursor),
  };
  const padLeft = Math.round(108 * u);
  const padRight = Math.round(34 * u);
  const padTop = Math.round(68 * u);
  const padBottom = Math.round(96 * u);
  const plotRect: PrincipleRect = {
    x: chartCard.x + padLeft,
    y: chartCard.y + padTop,
    width: Math.max(120 * u, chartCard.width - padLeft - padRight),
    height: Math.max(130 * u, chartCard.height - padTop - padBottom),
  };

  const innerPadX = Math.round(20 * u);
  const innerPadY = Math.round(14 * u);
  const itemGapX = Math.round(14 * u);
  const itemGapY = Math.round(10 * u);
  const cols = legendRows === 2 ? 2 : flags.seriesCount;
  const itemW = (legendBox.width - innerPadX * 2 - itemGapX * (cols - 1)) / cols;
  const itemH = (legendBox.height - innerPadY * 2 - itemGapY * (legendRows - 1)) / legendRows;
  const legendItemBoxes: PrincipleRect[] = [];
  for (let i = 0; i < flags.seriesCount; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const inRow = r === legendRows - 1 ? flags.seriesCount - r * cols : cols;
    const startX = legendBox.x + (legendBox.width - (inRow * itemW + (inRow - 1) * itemGapX)) / 2;
    legendItemBoxes.push({
      x: startX + c * (itemW + itemGapX),
      y: legendBox.y + innerPadY + r * (itemH + itemGapY),
      width: itemW,
      height: itemH,
    });
  }
  return { chartCard, plotRect, legendBox, legendItemBoxes, readoutBox, formulaBox };
}

function layoutLandscapeSweepLegend(chartCard: PrincipleRect, seriesCount: number, u: number) {
  const legendPadX = Math.round(28 * u);
  const legendBox: PrincipleRect = {
    x: chartCard.x + legendPadX,
    y: chartCard.y + Math.round(16 * u),
    width: chartCard.width - legendPadX * 2,
    height: Math.round(64 * u),
  };
  const yTitleReserveW = Math.min(
    Math.round(320 * u),
    Math.max(Math.round(220 * u), legendBox.width * 0.28),
  );
  const legendRightW = Math.max(
    Math.round(260 * u),
    legendBox.width - yTitleReserveW - Math.round(16 * u),
  );
  const itemGapX = Math.round(14 * u);
  const maxItemW = Math.min(
    Math.round(320 * u),
    (legendRightW - itemGapX * (seriesCount - 1)) / seriesCount,
  );
  const totalLegendW = seriesCount * maxItemW + (seriesCount - 1) * itemGapX;
  const legendStartX = legendBox.x + legendBox.width - totalLegendW;
  const legendItemBoxes: PrincipleRect[] = [];
  for (let i = 0; i < seriesCount; i++) {
    legendItemBoxes.push({
      x: legendStartX + i * (maxItemW + itemGapX),
      y: legendBox.y + Math.round(8 * u),
      width: maxItemW,
      height: legendBox.height - Math.round(16 * u),
    });
  }
  return { legendBox, legendItemBoxes };
}

function layoutLandscapeSweepCards(
  grid: PrincipleLayoutGrid,
  flags: {
    readonly seriesCount: number;
    readonly hasMarker: boolean;
    readonly hasFormula: boolean;
    readonly hasFormulaNote: boolean;
  },
) {
  const { main, unit: u } = grid;
  const hasSidebar = flags.hasMarker || flags.hasFormula;
  const sideGap = Math.round(28 * u);
  const sideW = hasSidebar ? Math.round(main.width * (flags.hasFormula ? 0.28 : 0.265)) : 0;
  const chartCard: PrincipleRect = {
    x: main.x,
    y: main.y,
    width: hasSidebar ? main.width - sideW - sideGap : main.width,
    height: main.height,
  };
  const sideX = chartCard.x + chartCard.width + sideGap;
  let readoutBox: PrincipleRect | null = null;
  let formulaBox: PrincipleRect | null = null;
  if (flags.hasMarker && flags.hasFormula) {
    const sideGapY = Math.round(18 * u);
    const formulaH = Math.round(
      Math.min(main.height * 0.34, (flags.hasFormulaNote ? 228 : 178) * u),
    );
    readoutBox = { x: sideX, y: main.y, width: sideW, height: main.height - formulaH - sideGapY };
    formulaBox = {
      x: sideX,
      y: readoutBox.y + readoutBox.height + sideGapY,
      width: sideW,
      height: formulaH,
    };
  } else if (flags.hasMarker) {
    readoutBox = { x: sideX, y: main.y, width: sideW, height: main.height };
  } else if (flags.hasFormula) {
    formulaBox = { x: sideX, y: main.y, width: sideW, height: main.height };
  }

  const { legendBox, legendItemBoxes } = layoutLandscapeSweepLegend(
    chartCard,
    flags.seriesCount,
    u,
  );
  const padLeft = Math.round(118 * u);
  const padRight = Math.round(42 * u);
  const padTop = Math.round(104 * u);
  const padBottom = Math.round(104 * u);
  const plotRect: PrincipleRect = {
    x: chartCard.x + padLeft,
    y: chartCard.y + padTop,
    width: Math.max(200 * u, chartCard.width - padLeft - padRight),
    height: Math.max(160 * u, chartCard.height - padTop - padBottom),
  };
  return { chartCard, plotRect, legendBox, legendItemBoxes, readoutBox, formulaBox };
}

/** 计算 `principle_param_sweep` 横竖屏下全部关键区域的包围盒与字号（严格位于安全区内且零重叠）。 */
export function buildParamSweepLayout(
  grid: PrincipleLayoutGrid,
  props: ParamSweepLayoutProps,
): ParamSweepLayout {
  const { portrait, unit: u } = grid;
  const axes = resolveAxesRange(props, portrait);
  const fontSizes: ParamSweepFontSizes = {
    titlePx: Math.round((portrait ? 46 : 48) * u),
    primaryValuePx: Math.round((portrait ? 48 : 52) * u),
    secondaryPx: Math.round(28 * u),
    tickPx: Math.round(24 * u),
  };
  const flags = {
    seriesCount: Math.max(1, props.series.length),
    hasMarker: Boolean(props.marker),
    hasFormula: Boolean(props.formula),
    hasFormulaNote: Boolean(
      typeof props.formula === 'object' && props.formula !== null && props.formula.note,
    ),
  };
  const cards = portrait
    ? layoutPortraitSweepCards(grid, flags)
    : layoutLandscapeSweepCards(grid, flags);

  const pxOf = (xv: number) =>
    cards.plotRect.x +
    clampNum((xv - axes.xMin) / Math.max(1e-9, axes.xMax - axes.xMin), 0, 1) * cards.plotRect.width;
  const pyOf = (yv: number) =>
    cards.plotRect.y +
    cards.plotRect.height -
    clampNum((yv - axes.yMin) / Math.max(1e-9, axes.yMax - axes.yMin), 0, 1) *
      cards.plotRect.height;

  const bandLabelBoxes = placeSweepBandLabels(props.annotations?.bands, cards.plotRect, pxOf, {
    tickPx: fontSizes.tickPx,
    unit: u,
  });
  const pointLabelBoxes = placeSweepPointLabels(
    props,
    cards.plotRect,
    { pxOf, pyOf, yMid: (axes.yMin + axes.yMax) / 2 },
    { portrait, secondaryPx: fontSizes.secondaryPx, unit: u, initialObstacles: bandLabelBoxes },
  );

  return {
    grid,
    header: grid.header,
    ...cards,
    bandLabelBoxes,
    pointLabelBoxes,
    xTicks: axes.xTicks,
    yTicks: axes.yTicks,
    yMin: axes.yMin,
    yMax: axes.yMax,
    fontSizes,
  };
}
