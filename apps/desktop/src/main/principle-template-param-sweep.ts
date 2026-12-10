import type { PrincipleParamSweepProps } from '@linetest/contracts';
import {
  computePrincipleLayout,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from './principle-template-base.js';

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

/** 参数扫描曲线默认演示参数（供左侧元素库一键插入，严格通过 Zod Schema）。 */
export const PRINCIPLE_PARAM_SWEEP_DEFAULTS: PrincipleParamSweepProps = {
  title: '草稿长度 k 与投机解码加速比',
  xAxis: { label: '草稿长度 k', min: 1, max: 8, ticks: [1, 2, 4, 6, 8] },
  yAxis: { label: '端到端加速比', unit: '×' },
  series: [
    {
      label: '高接受率 α = 0.85',
      points: [
        [1, 1.68],
        [2, 2.21],
        [3, 2.55],
        [4, 2.74],
        [5, 2.78],
        [6, 2.73],
        [7, 2.63],
        [8, 2.51],
      ],
    },
    {
      label: '中接受率 α = 0.65',
      points: [
        [1, 1.5],
        [2, 1.78],
        [3, 1.88],
        [4, 1.86],
        [5, 1.78],
        [6, 1.67],
        [7, 1.56],
        [8, 1.45],
      ],
    },
  ],
  marker: { from: 1, to: 8, seriesIndex: 0, label: 'k' },
  annotations: {
    bands: [{ from: 5, to: 8, label: '收益递减区', tone: 'warning' }],
    points: [
      { x: 5, seriesIndex: 0, label: '高 α 峰值 2.78×', tone: 'positive' },
      { x: 3, seriesIndex: 1, label: '中 α 最优 k = 3', tone: 'accent' },
    ],
  },
};

function clampSweep(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function estimateLabelWidthPx(text: string, fontPx: number): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.32;
    else em += 0.58;
  }
  return Math.max(fontPx * 1.4, em * fontPx);
}

function rectsOverlap(a: PrincipleRect, b: PrincipleRect, pad = 6): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/** 确定性计算整洁坐标轴刻度数组，保证步长为 1 / 2 / 2.5 / 5 的十进制倍。 */
export function computeNiceAxisTicks(
  minVal: number,
  maxVal: number,
  targetCount = 5,
): { readonly min: number; readonly max: number; readonly ticks: readonly number[] } {
  const safeMin = Number.isFinite(minVal) ? minVal : 0;
  let safeMax = Number.isFinite(maxVal) ? maxVal : safeMin + 1;
  if (safeMax <= safeMin) safeMax = safeMin + 1;
  const span = safeMax - safeMin;
  const count = Math.max(2, Math.min(7, Math.round(targetCount)));
  const rawStep = span / Math.max(1, count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const niceMin = Math.floor(safeMin / step + 1e-9) * step;
  const niceMax = Math.ceil(safeMax / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = niceMin; v <= niceMax + step * 0.25 && ticks.length < 9; v += step) {
    const rounded = Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(6));
    ticks.push(rounded);
  }
  if (ticks.length < 2) {
    return { min: niceMin, max: niceMax, ticks: [niceMin, niceMax] };
  }
  return {
    min: ticks[0] ?? niceMin,
    max: ticks[ticks.length - 1] ?? niceMax,
    ticks,
  };
}

/** 按单调递增点列线性插值求指定 x 对应的 y 值（超出首尾端点时钳位到端点）。 */
export function interpolateSweepY(
  points: readonly (readonly [number, number])[],
  x: number,
): number {
  if (points.length === 0) return 0;
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return 0;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    if (!p0 || !p1) continue;
    if (x <= p1[0]) {
      const dx = p1[0] - p0[0];
      if (dx <= 1e-12) return p1[1];
      const ratio = (x - p0[0]) / dx;
      return p0[1] + (p1[1] - p0[1]) * ratio;
    }
  }
  return last[1];
}

/** 返回 `principle_param_sweep` 的规范节拍步数：坐标轴 1 +（syncWithCurve 时合并为 1 步，否则 S 条曲线 + 可选游标 1）+ 可选标注 1。 */
export function paramSweepStepCount(
  props: Pick<PrincipleParamSweepProps, 'series' | 'marker' | 'annotations'>,
): number {
  const hasAnnotations =
    (props.annotations?.bands?.length ?? 0) + (props.annotations?.points?.length ?? 0) > 0;
  const syncCurve = Boolean(props.marker?.syncWithCurve);
  const sweepSteps = syncCurve ? 1 : props.series.length + (props.marker ? 1 : 0);
  return 1 + sweepSteps + (hasAnnotations ? 1 : 0);
}

/** 计算 `principle_param_sweep` 横竖屏下全部关键区域的包围盒与字号（严格位于安全区内且零重叠）。 */
export function computeParamSweepLayout(
  width: number,
  height: number,
  props: Pick<
    PrincipleParamSweepProps,
    'xAxis' | 'yAxis' | 'series' | 'marker' | 'formula' | 'annotations'
  >,
): ParamSweepLayout {
  const grid = computePrincipleLayout(width, height);
  const { main, portrait, unit: u } = grid;

  // 1. 确定纵轴范围与整洁刻度
  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (const s of props.series) {
    for (const pt of s.points) {
      if (pt[1] < dataMin) dataMin = pt[1];
      if (pt[1] > dataMax) dataMax = pt[1];
    }
  }
  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    dataMin = 0;
    dataMax = 1;
  }
  const dataSpan = Math.max(1e-3, dataMax - dataMin);
  const hasExplicitYMin = props.yAxis.min !== undefined;
  const hasExplicitYMax = props.yAxis.max !== undefined;
  const autoMin = hasExplicitYMin
    ? (props.yAxis.min ?? dataMin)
    : dataMin >= 0 && dataMin <= dataSpan * 0.45
      ? 0
      : dataMin - dataSpan * 0.08;
  const autoMax = hasExplicitYMax ? (props.yAxis.max ?? dataMax) : dataMax + dataSpan * 0.14;
  const niceY = computeNiceAxisTicks(autoMin, autoMax, portrait ? 5 : 5);
  const yMin = hasExplicitYMin ? (props.yAxis.min ?? niceY.min) : niceY.min;
  const yMax = hasExplicitYMax ? (props.yAxis.max ?? niceY.max) : niceY.max;
  const yTicks =
    props.yAxis.ticks ?? niceY.ticks.filter((v) => v >= yMin - 1e-6 && v <= yMax + 1e-6);

  // 2. 确定横轴刻度
  const xMin = props.xAxis.min;
  const xMax = props.xAxis.max;
  const xTicks =
    props.xAxis.ticks ??
    computeNiceAxisTicks(xMin, xMax, portrait ? 4 : 5).ticks.filter(
      (v) => v >= xMin - 1e-6 && v <= xMax + 1e-6,
    );

  // 3. 按 1080p 短边折算字号下限：主数值 >= 40px、次要说明 >= 28px、刻度 >= 24px
  const fontSizes: ParamSweepFontSizes = {
    titlePx: Math.round((portrait ? 46 : 48) * u),
    primaryValuePx: Math.round((portrait ? 48 : 52) * u),
    secondaryPx: Math.round(28 * u),
    tickPx: Math.round(24 * u),
  };

  let chartCard: PrincipleRect;
  let plotRect: PrincipleRect;
  let legendBox: PrincipleRect;
  let readoutBox: PrincipleRect | null = null;
  let formulaBox: PrincipleRect | null = null;
  const legendItemBoxes: PrincipleRect[] = [];
  const seriesCount = Math.max(1, props.series.length);
  const hasFormula = Boolean(props.formula);
  const hasFormulaNote = Boolean(
    typeof props.formula === 'object' && props.formula !== null && props.formula.note,
  );

  if (portrait) {
    // 竖屏 9:16：顶部可选实时读数条与可选静态公式说明卡，中段高图表，底部独立图例卡（绝不遮挡曲线）。
    const gapY = Math.round((hasFormula && props.marker ? 16 : 20) * u);
    let topCursor = main.y;
    if (props.marker) {
      const readoutH = Math.round((seriesCount >= 3 ? 228 : 192) * u);
      readoutBox = { x: main.x, y: topCursor, width: main.width, height: readoutH };
      topCursor = readoutBox.y + readoutBox.height + gapY;
    }
    if (hasFormula) {
      const formulaH = Math.round((hasFormulaNote ? 148 : 112) * u);
      formulaBox = { x: main.x, y: topCursor, width: main.width, height: formulaH };
      topCursor = formulaBox.y + formulaBox.height + gapY;
    }
    const legendRows = seriesCount >= 3 ? 2 : 1;
    const legendH = Math.round((legendRows === 2 ? 136 : 92) * u);
    legendBox = {
      x: main.x,
      y: main.y + main.height - legendH,
      width: main.width,
      height: legendH,
    };
    const chartTop = topCursor;
    const chartBottom = legendBox.y - gapY;
    chartCard = {
      x: main.x,
      y: chartTop,
      width: main.width,
      height: Math.max(220 * u, chartBottom - chartTop),
    };

    const padLeft = Math.round(108 * u);
    const padRight = Math.round(34 * u);
    const padTop = Math.round(68 * u);
    const padBottom = Math.round(96 * u);
    plotRect = {
      x: chartCard.x + padLeft,
      y: chartCard.y + padTop,
      width: Math.max(120 * u, chartCard.width - padLeft - padRight),
      height: Math.max(130 * u, chartCard.height - padTop - padBottom),
    };

    // 图例条排在 legendBox 内，不重叠
    const innerPadX = Math.round(20 * u);
    const innerPadY = Math.round(14 * u);
    const itemGapX = Math.round(14 * u);
    const itemGapY = Math.round(10 * u);
    const cols = legendRows === 2 ? 2 : seriesCount;
    const itemW = (legendBox.width - innerPadX * 2 - itemGapX * (cols - 1)) / cols;
    const itemH = (legendBox.height - innerPadY * 2 - itemGapY * (legendRows - 1)) / legendRows;
    for (let i = 0; i < seriesCount; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const inRow = r === legendRows - 1 ? seriesCount - r * cols : cols;
      const rowW = inRow * itemW + (inRow - 1) * itemGapX;
      const startX = legendBox.x + (legendBox.width - rowW) / 2;
      legendItemBoxes.push({
        x: startX + c * (itemW + itemGapX),
        y: legendBox.y + innerPadY + r * (itemH + itemGapY),
        width: itemW,
        height: itemH,
      });
    }
  } else {
    // 横屏 16:9：左侧主图卡（顶栏独立图例，与 plotRect 严格分离），右侧可选游标读数与静态公式说明侧栏。
    const hasSidebar = Boolean(props.marker || hasFormula);
    const sideGap = Math.round(28 * u);
    const sideW = hasSidebar ? Math.round(main.width * (hasFormula ? 0.28 : 0.265)) : 0;
    const chartW = hasSidebar ? main.width - sideW - sideGap : main.width;
    chartCard = { x: main.x, y: main.y, width: chartW, height: main.height };
    const sideX = chartCard.x + chartCard.width + sideGap;
    if (props.marker && hasFormula) {
      const sideGapY = Math.round(18 * u);
      const formulaH = Math.round(Math.min(main.height * 0.34, (hasFormulaNote ? 228 : 178) * u));
      readoutBox = {
        x: sideX,
        y: main.y,
        width: sideW,
        height: main.height - formulaH - sideGapY,
      };
      formulaBox = {
        x: sideX,
        y: readoutBox.y + readoutBox.height + sideGapY,
        width: sideW,
        height: formulaH,
      };
    } else if (props.marker) {
      readoutBox = {
        x: sideX,
        y: main.y,
        width: sideW,
        height: main.height,
      };
    } else if (hasFormula) {
      formulaBox = {
        x: sideX,
        y: main.y,
        width: sideW,
        height: main.height,
      };
    }

    const legendH = Math.round(64 * u);
    const legendPadX = Math.round(28 * u);
    legendBox = {
      x: chartCard.x + legendPadX,
      y: chartCard.y + Math.round(16 * u),
      width: chartCard.width - legendPadX * 2,
      height: legendH,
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
    for (let i = 0; i < seriesCount; i++) {
      legendItemBoxes.push({
        x: legendStartX + i * (maxItemW + itemGapX),
        y: legendBox.y + Math.round(8 * u),
        width: maxItemW,
        height: legendBox.height - Math.round(16 * u),
      });
    }

    const padLeft = Math.round(118 * u);
    const padRight = Math.round(42 * u);
    const padTop = Math.round(104 * u);
    const padBottom = Math.round(104 * u);
    plotRect = {
      x: chartCard.x + padLeft,
      y: chartCard.y + padTop,
      width: Math.max(200 * u, chartCard.width - padLeft - padRight),
      height: Math.max(160 * u, chartCard.height - padTop - padBottom),
    };
  }

  const pxOf = (xv: number) =>
    plotRect.x + clampSweep((xv - xMin) / Math.max(1e-9, xMax - xMin), 0, 1) * plotRect.width;
  const pyOf = (yv: number) =>
    plotRect.y +
    plotRect.height -
    clampSweep((yv - yMin) / Math.max(1e-9, yMax - yMin), 0, 1) * plotRect.height;

  // 4. 计算区间带标签位置（严格在 plotRect 内且彼此错峰不重叠）
  const bandLabelBoxes: PrincipleRect[] = [];
  const bands = props.annotations?.bands ?? [];
  const bandH = Math.round(40 * u);
  const bandPad = Math.round(8 * u);
  for (const band of bands) {
    const bx0 = pxOf(band.from);
    const bx1 = pxOf(band.to);
    const center = (bx0 + bx1) / 2;
    const estW = Math.min(
      Math.round(280 * u),
      Math.max(Math.round(124 * u), estimateLabelWidthPx(band.label, fontSizes.tickPx) + 28 * u),
    );
    const clampedW = Math.min(estW, plotRect.width - bandPad * 2);
    const x = clampSweep(
      center - clampedW / 2,
      plotRect.x + bandPad,
      plotRect.x + plotRect.width - clampedW - bandPad,
    );
    let chosen: PrincipleRect = { x, y: plotRect.y + bandPad, width: clampedW, height: bandH };
    for (let row = 0; row < 4; row++) {
      const cand: PrincipleRect = {
        x,
        y: plotRect.y + bandPad + row * (bandH + Math.round(8 * u)),
        width: clampedW,
        height: bandH,
      };
      if (
        cand.y + cand.height <= plotRect.y + plotRect.height - bandPad &&
        !bandLabelBoxes.some((prev) => rectsOverlap(prev, cand, 4 * u))
      ) {
        chosen = cand;
        break;
      }
    }
    bandLabelBoxes.push(chosen);
  }

  // 5. 计算关键点标注气泡位置（自动避让区间带标签与其它点标注，严禁越界与重叠）
  const pointLabelBoxes: PrincipleRect[] = [];
  const points = props.annotations?.points ?? [];
  const ptH = Math.round(48 * u);
  const ptPad = Math.round(10 * u);
  const obstacles: PrincipleRect[] = [...bandLabelBoxes];

  for (const ann of points) {
    const sIdx = clampSweep(ann.seriesIndex ?? 0, 0, props.series.length - 1);
    const targetSeries = props.series[sIdx];
    const yVal =
      ann.y !== undefined
        ? ann.y
        : targetSeries
          ? interpolateSweepY(targetSeries.points, ann.x)
          : (yMin + yMax) / 2;
    const tx = pxOf(ann.x);
    const ty = pyOf(yVal);
    const estW = Math.min(
      Math.round((portrait ? 290 : 310) * u),
      Math.max(
        Math.round(140 * u),
        estimateLabelWidthPx(ann.label, fontSizes.secondaryPx) + 32 * u,
      ),
    );
    const w = Math.min(estW, plotRect.width - ptPad * 2);
    const minX = plotRect.x + ptPad;
    const maxX = plotRect.x + plotRect.width - w - ptPad;
    const minY = plotRect.y + ptPad;
    const maxY = plotRect.y + plotRect.height - ptH - ptPad;

    const candidates: PrincipleRect[] = [
      {
        x: clampSweep(tx - w / 2, minX, maxX),
        y: clampSweep(ty - ptH - 22 * u, minY, maxY),
        width: w,
        height: ptH,
      },
      {
        x: clampSweep(tx - w / 2, minX, maxX),
        y: clampSweep(ty + 22 * u, minY, maxY),
        width: w,
        height: ptH,
      },
      {
        x: clampSweep(tx + 24 * u, minX, maxX),
        y: clampSweep(ty - ptH / 2, minY, maxY),
        width: w,
        height: ptH,
      },
      {
        x: clampSweep(tx - w - 24 * u, minX, maxX),
        y: clampSweep(ty - ptH / 2, minY, maxY),
        width: w,
        height: ptH,
      },
      {
        x: clampSweep(tx - w / 2, minX, maxX),
        y: clampSweep(ty - ptH * 2 - 34 * u, minY, maxY),
        width: w,
        height: ptH,
      },
      {
        x: clampSweep(tx - w / 2, minX, maxX),
        y: clampSweep(ty + ptH + 34 * u, minY, maxY),
        width: w,
        height: ptH,
      },
    ];

    // 兜底网格扫描：极端 4 个密集标注也能找到无重叠空位。
    for (let gy = 0; gy < 5; gy++) {
      for (let gx = 0; gx < 3; gx++) {
        const cx = minX + ((maxX - minX) * gx) / 2;
        const cy = minY + ((maxY - minY) * gy) / 4;
        candidates.push({ x: cx, y: cy, width: w, height: ptH });
      }
    }

    const dotBox: PrincipleRect = {
      x: tx - 14 * u,
      y: ty - 14 * u,
      width: 28 * u,
      height: 28 * u,
    };
    let picked = candidates[0] ?? { x: minX, y: minY, width: w, height: ptH };
    for (const cand of candidates) {
      if (
        !rectsOverlap(dotBox, cand, 4 * u) &&
        !obstacles.some((ob) => rectsOverlap(ob, cand, 6 * u))
      ) {
        picked = cand;
        break;
      }
    }
    pointLabelBoxes.push(picked);
    obstacles.push(picked);
  }

  return {
    grid,
    header: grid.header,
    chartCard,
    plotRect,
    legendBox,
    legendItemBoxes,
    readoutBox,
    formulaBox,
    bandLabelBoxes,
    pointLabelBoxes,
    xTicks,
    yTicks,
    yMin,
    yMax,
    fontSizes,
  };
}

/** `principle_param_sweep` 的 Canvas 2D 纯帧渲染主体源码（拼接在 `PRINCIPLE_SHARED_PRELUDE` 之后）。 */
export const PRINCIPLE_PARAM_SWEEP_BODY = `function __pSweepDist(hexA, hexB) {
  const a = __pParseHex(hexA, [56, 189, 248]);
  const b = __pParseHex(hexB, [251, 191, 36]);
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}
function __pSweepSeriesColors(pal) {
  const c0 = pal.accent;
  const pool1 = [pal.warning, pal.info, pal.negative, pal.positive];
  let c1 = pool1[0];
  for (let i = 0; i < pool1.length; i++) {
    if (__pSweepDist(c0, pool1[i]) >= 120) {
      c1 = pool1[i];
      break;
    }
  }
  const pool2 = [pal.negative, pal.positive, pal.info, pal.warning];
  let c2 = pool2[0];
  for (let i = 0; i < pool2.length; i++) {
    if (__pSweepDist(c0, pool2[i]) >= 105 && __pSweepDist(c1, pool2[i]) >= 105) {
      c2 = pool2[i];
      break;
    }
  }
  return [c0, c1, c2];
}
function __pSweepNiceTicks(minVal, maxVal, targetCount) {
  const sMin = Number.isFinite(minVal) ? minVal : 0;
  const sMax = Number.isFinite(maxVal) && maxVal > sMin ? maxVal : sMin + 1;
  const span = sMax - sMin;
  const cnt = Math.max(2, Math.min(7, Math.round(targetCount || 5)));
  const raw = span / Math.max(1, cnt - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const lo = Math.floor(sMin / step + 1e-9) * step;
  const hi = Math.ceil(sMax / step - 1e-9) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step * 0.25 && ticks.length < 9; v += step) {
    ticks.push(Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(6)));
  }
  if (ticks.length < 2) return { min: lo, max: hi, ticks: [lo, hi] };
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}
function __pSweepFmt(val) {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs < 1e-9) return '0';
  if (Math.abs(val - Math.round(val)) < 1e-6) return String(Math.round(val));
  if (abs >= 100) return val.toFixed(0);
  if (abs >= 10) return Number(val.toFixed(1)).toString();
  return Number(val.toFixed(2)).toString();
}
function __pSweepInterp(pts, x) {
  if (!pts || pts.length === 0) return 0;
  if (x <= pts[0][0]) return pts[0][1];
  const last = pts[pts.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    if (x <= p1[0]) {
      const dx = p1[0] - p0[0];
      if (dx <= 1e-12) return p1[1];
      return p0[1] + ((p1[1] - p0[1]) * (x - p0[0])) / dx;
    }
  }
  return last[1];
}
function __pSweepEstWidth(str, fontPx) {
  let em = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0) || 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.32;
    else em += 0.58;
  }
  return Math.max(fontPx * 1.4, em * fontPx);
}
function __pSweepOverlap(a, b, pad) {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}
function __pSweepMarkerShape(g, kind, cx, cy, r, fill, stroke, lw) {
  g.save();
  g.beginPath();
  if (kind === 1) {
    g.moveTo(cx, cy - r * 1.15);
    g.lineTo(cx + r * 1.15, cy);
    g.lineTo(cx, cy + r * 1.15);
    g.lineTo(cx - r * 1.15, cy);
    g.closePath();
  } else if (kind === 2) {
    const s = r * 1.85;
    g.roundRect(cx - s / 2, cy - s / 2, s, s, r * 0.25);
  } else {
    g.arc(cx, cy, r, 0, Math.PI * 2);
  }
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (stroke) {
    g.strokeStyle = stroke;
    g.lineWidth = lw;
    g.stroke();
  }
  g.restore();
}
function __pSweepTone(pal, tone) {
  if (tone === 'positive') return { fg: pal.positive, bg: pal.positiveSoft };
  if (tone === 'warning') return { fg: pal.warning, bg: pal.warningSoft };
  if (tone === 'negative') return { fg: pal.negative, bg: pal.negativeSoft };
  if (tone === 'neutral') return { fg: pal.muted, bg: pal.panelAlt };
  return { fg: pal.accent, bg: pal.accentSoft };
}
export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const portrait = layout.portrait;
  const main = layout.main;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || '参数扫描曲线');
  const xAxis = props.xAxis || { label: '参数 x', min: 0, max: 10 };
  const yAxis = props.yAxis || { label: '指标 y' };
  const rawSeries = Array.isArray(props.series) ? props.series.slice(0, 3) : [];
  const series = rawSeries.map((s) => ({
    label: String(s && s.label ? s.label : '曲线'),
    points: Array.isArray(s && s.points) ? s.points.slice(0, 40) : [],
  }));
  const marker = props.marker || null;
  const syncCurve = Boolean(marker && marker.syncWithCurve);
  let formulaCfg = null;
  if (typeof props.formula === 'string' && props.formula.trim()) {
    formulaCfg = { label: '理论公式', expression: props.formula.trim(), note: '' };
  } else if (props.formula && typeof props.formula === 'object' && typeof props.formula.expression === 'string' && props.formula.expression.trim()) {
    formulaCfg = {
      label: typeof props.formula.label === 'string' && props.formula.label.trim() ? props.formula.label.trim() : '理论公式',
      expression: props.formula.expression.trim(),
      note: typeof props.formula.note === 'string' && props.formula.note.trim() ? props.formula.note.trim() : '',
    };
  }
  const bands = props.annotations && Array.isArray(props.annotations.bands) ? props.annotations.bands.slice(0, 4) : [];
  const pointAnns = props.annotations && Array.isArray(props.annotations.points) ? props.annotations.points.slice(0, 4) : [];
  const hasAnnotations = bands.length + pointAnns.length > 0;
  const beats = Array.isArray(props.beats) ? props.beats : undefined;

  const sCount = Math.max(1, series.length);
  const markerStepIdx = syncCurve ? 1 : marker ? 1 + sCount : -1;
  const annStepIdx = hasAnnotations ? (syncCurve ? 2 : 1 + sCount + (marker ? 1 : 0)) : -1;
  const totalSteps = 1 + (syncCurve ? 1 : sCount + (marker ? 1 : 0)) + (hasAnnotations ? 1 : 0);
  const resolved = __pResolveBeats(beats, totalSteps, dur);

  // 节拍揭示进度：第 0 步坐标轴 ->（syncWithCurve 时游标与曲线同步生长，否则先逐曲线描线再扫游标）-> 区间带与点标注。
  const axisP = __pBeatProgress(t, beats, 0, totalSteps, dur, 0.45);
  let markerP = 0;
  if (marker && markerStepIdx >= 0) {
    const start = resolved[markerStepIdx];
    const next = resolved[markerStepIdx + 1] !== undefined ? resolved[markerStepIdx + 1] : dur;
    const span = syncCurve
      ? Math.max(0.55, Math.min(dur * 0.85, (next - start) * 0.88))
      : Math.max(0.55, Math.min(2.2, (next - start) * 0.88));
    markerP = t < start ? 0 : __pRamp(t, start, start + span);
  }
  const curveP = series.map((_, idx) => {
    if (syncCurve) return markerP;
    const start = resolved[1 + idx];
    const next = resolved[2 + idx] !== undefined ? resolved[2 + idx] : dur;
    const span = Math.max(0.42, Math.min(1.35, (next - start) * 0.85));
    return t < start ? 0 : __pRamp(t, start, start + span);
  });
  const annP = annStepIdx >= 0 ? __pBeatProgress(t, beats, annStepIdx, totalSteps, dur, 0.55) : 0;

  // 纵横轴刻度与范围（与 computeParamSweepLayout 完全一致）。
  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (const s of series) {
    for (const pt of s.points) {
      if (pt[1] < dataMin) dataMin = pt[1];
      if (pt[1] > dataMax) dataMax = pt[1];
    }
  }
  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    dataMin = 0;
    dataMax = 1;
  }
  const dataSpan = Math.max(1e-3, dataMax - dataMin);
  const hasExplicitYMin = typeof yAxis.min === 'number' && Number.isFinite(yAxis.min);
  const hasExplicitYMax = typeof yAxis.max === 'number' && Number.isFinite(yAxis.max);
  const autoYMin = hasExplicitYMin ? yAxis.min : dataMin >= 0 && dataMin <= dataSpan * 0.45 ? 0 : dataMin - dataSpan * 0.08;
  const autoYMax = hasExplicitYMax ? yAxis.max : dataMax + dataSpan * 0.14;
  const niceY = __pSweepNiceTicks(autoYMin, autoYMax, 5);
  const yMin = hasExplicitYMin ? yAxis.min : niceY.min;
  const yMax = hasExplicitYMax ? yAxis.max : niceY.max;
  const yTicks = Array.isArray(yAxis.ticks) && yAxis.ticks.length >= 2
    ? yAxis.ticks
    : niceY.ticks.filter((v) => v >= yMin - 1e-6 && v <= yMax + 1e-6);

  const xMin = Number(xAxis.min);
  const xMax = Number(xAxis.max);
  const xTicks = Array.isArray(xAxis.ticks) && xAxis.ticks.length >= 2
    ? xAxis.ticks
    : __pSweepNiceTicks(xMin, xMax, portrait ? 4 : 5).ticks.filter((v) => v >= xMin - 1e-6 && v <= xMax + 1e-6);

  const primaryValuePx = Math.round((portrait ? 48 : 52) * u);
  const secondaryPx = Math.round(28 * u);
  const tickPx = Math.round(24 * u);
  const seriesColors = __pSweepSeriesColors(pal);
  const seriesDashes = [[], [16 * u, 9 * u], [6 * u, 7 * u, 16 * u, 7 * u]];

  // 计算布局包围盒（严格同步 computeParamSweepLayout）。
  let chartCard;
  let plotRect;
  let legendBox;
  let readoutBox = null;
  let formulaBox = null;
  const legendItemBoxes = [];
  const hasFormula = Boolean(formulaCfg);
  const hasFormulaNote = Boolean(formulaCfg && formulaCfg.note);

  if (portrait) {
    const gapY = Math.round((hasFormula && marker ? 16 : 20) * u);
    let topCursor = main.y;
    if (marker) {
      const readoutH = Math.round((sCount >= 3 ? 228 : 192) * u);
      readoutBox = { x: main.x, y: topCursor, width: main.width, height: readoutH };
      topCursor = readoutBox.y + readoutBox.height + gapY;
    }
    if (hasFormula) {
      const formulaH = Math.round((hasFormulaNote ? 148 : 112) * u);
      formulaBox = { x: main.x, y: topCursor, width: main.width, height: formulaH };
      topCursor = formulaBox.y + formulaBox.height + gapY;
    }
    const legendRows = sCount >= 3 ? 2 : 1;
    const legendH = Math.round((legendRows === 2 ? 136 : 92) * u);
    legendBox = { x: main.x, y: main.y + main.height - legendH, width: main.width, height: legendH };
    const chartTop = topCursor;
    const chartBottom = legendBox.y - gapY;
    chartCard = { x: main.x, y: chartTop, width: main.width, height: Math.max(220 * u, chartBottom - chartTop) };
    const padLeft = Math.round(108 * u);
    const padRight = Math.round(34 * u);
    const padTop = Math.round(68 * u);
    const padBottom = Math.round(96 * u);
    plotRect = {
      x: chartCard.x + padLeft,
      y: chartCard.y + padTop,
      width: Math.max(120 * u, chartCard.width - padLeft - padRight),
      height: Math.max(130 * u, chartCard.height - padTop - padBottom),
    };
    const innerPadX = Math.round(20 * u);
    const innerPadY = Math.round(14 * u);
    const itemGapX = Math.round(14 * u);
    const itemGapY = Math.round(10 * u);
    const cols = legendRows === 2 ? 2 : sCount;
    const itemW = (legendBox.width - innerPadX * 2 - itemGapX * (cols - 1)) / cols;
    const itemH = (legendBox.height - innerPadY * 2 - itemGapY * (legendRows - 1)) / legendRows;
    for (let i = 0; i < sCount; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const inRow = r === legendRows - 1 ? sCount - r * cols : cols;
      const rowW = inRow * itemW + (inRow - 1) * itemGapX;
      const startX = legendBox.x + (legendBox.width - rowW) / 2;
      legendItemBoxes.push({
        x: startX + c * (itemW + itemGapX),
        y: legendBox.y + innerPadY + r * (itemH + itemGapY),
        width: itemW,
        height: itemH,
      });
    }
  } else {
    const hasSidebar = Boolean(marker || hasFormula);
    const sideGap = Math.round(28 * u);
    const sideW = hasSidebar ? Math.round(main.width * (hasFormula ? 0.28 : 0.265)) : 0;
    const chartW = hasSidebar ? main.width - sideW - sideGap : main.width;
    chartCard = { x: main.x, y: main.y, width: chartW, height: main.height };
    const sideX = chartCard.x + chartCard.width + sideGap;
    if (marker && hasFormula) {
      const sideGapY = Math.round(18 * u);
      const formulaH = Math.round(Math.min(main.height * 0.34, (hasFormulaNote ? 228 : 178) * u));
      readoutBox = { x: sideX, y: main.y, width: sideW, height: main.height - formulaH - sideGapY };
      formulaBox = { x: sideX, y: readoutBox.y + readoutBox.height + sideGapY, width: sideW, height: formulaH };
    } else if (marker) {
      readoutBox = { x: sideX, y: main.y, width: sideW, height: main.height };
    } else if (hasFormula) {
      formulaBox = { x: sideX, y: main.y, width: sideW, height: main.height };
    }
    const legendH = Math.round(64 * u);
    const legendPadX = Math.round(28 * u);
    legendBox = { x: chartCard.x + legendPadX, y: chartCard.y + Math.round(16 * u), width: chartCard.width - legendPadX * 2, height: legendH };
    const yTitleReserveW = Math.min(Math.round(320 * u), Math.max(Math.round(220 * u), legendBox.width * 0.28));
    const legendRightW = Math.max(Math.round(260 * u), legendBox.width - yTitleReserveW - Math.round(16 * u));
    const itemGapX = Math.round(14 * u);
    const maxItemW = Math.min(Math.round(320 * u), (legendRightW - itemGapX * (sCount - 1)) / sCount);
    const totalLegendW = sCount * maxItemW + (sCount - 1) * itemGapX;
    const legendStartX = legendBox.x + legendBox.width - totalLegendW;
    for (let i = 0; i < sCount; i++) {
      legendItemBoxes.push({
        x: legendStartX + i * (maxItemW + itemGapX),
        y: legendBox.y + Math.round(8 * u),
        width: maxItemW,
        height: legendBox.height - Math.round(16 * u),
      });
    }
    const padLeft = Math.round(118 * u);
    const padRight = Math.round(42 * u);
    const padTop = Math.round(104 * u);
    const padBottom = Math.round(104 * u);
    plotRect = {
      x: chartCard.x + padLeft,
      y: chartCard.y + padTop,
      width: Math.max(200 * u, chartCard.width - padLeft - padRight),
      height: Math.max(160 * u, chartCard.height - padTop - padBottom),
    };
  }

  const pxOf = (xv) => plotRect.x + __pClamp((xv - xMin) / Math.max(1e-9, xMax - xMin), 0, 1) * plotRect.width;
  const pyOf = (yv) => plotRect.y + plotRect.height - __pClamp((yv - yMin) / Math.max(1e-9, yMax - yMin), 0, 1) * plotRect.height;

  const drawnCurves = curveP.reduce((acc, p) => acc + (p > 0.01 ? 1 : 0), 0);
  const statusTag = annP > 0.15
    ? '结论标注'
    : markerP > 0.01
      ? '参数扫描中'
      : drawnCurves > 0
        ? '曲线绘制 ' + drawnCurves + '/' + sCount
        : '坐标系就绪';

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();
  pen.head(title, statusTag);

  // 1. 绘制主图卡片底板与坐标网格（第 0 步揭示）。
  if (axisP > 0) {
    g.save();
    g.globalAlpha = axisP;
    pen.box(chartCard.x, chartCard.y, chartCard.width, chartCard.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 20 * u,
      lineWidth: 2.2 * u,
    });

    // 纵轴标题放在左上角（横竖屏皆清晰不旋转，字号 >= 28px）。
    const yTitle = yAxis.unit ? yAxis.label + ' (' + yAxis.unit + ')' : yAxis.label;
    if (portrait) {
      pen.text(yTitle, chartCard.x + 28 * u, chartCard.y + 36 * u, {
        size: secondaryPx,
        minSize: tickPx,
        color: pal.muted,
        align: 'left',
        weight: 700,
        maxWidth: chartCard.width - 56 * u,
      });
    } else {
      const yTitleMaxW = Math.max(160 * u, legendItemBoxes[0] ? legendItemBoxes[0].x - chartCard.x - 42 * u : chartCard.width * 0.4);
      pen.text(yTitle, chartCard.x + 28 * u, legendBox.y + legendBox.height / 2, {
        size: secondaryPx,
        minSize: tickPx,
        color: pal.muted,
        align: 'left',
        weight: 700,
        maxWidth: yTitleMaxW,
      });
    }

    // 水平网格线与 Y 轴刻度（>= 24px）。
    for (const yv of yTicks) {
      const py = pyOf(yv);
      pen.line(plotRect.x, py, plotRect.x + plotRect.width, py, __pRgba(pal.edge, 0.45), 1.6 * u);
      const tickLabel = yAxis.unit && yAxis.unit.length <= 2 ? __pSweepFmt(yv) + yAxis.unit : __pSweepFmt(yv);
      pen.text(tickLabel, plotRect.x - 16 * u, py, {
        size: tickPx,
        minSize: tickPx,
        color: pal.muted,
        align: 'right',
        weight: 600,
        maxWidth: plotRect.x - chartCard.x - 24 * u,
      });
    }

    // 坐标轴主骨架线。
    pen.line(plotRect.x, plotRect.y, plotRect.x, plotRect.y + plotRect.height, pal.muted, 2.8 * u);
    pen.line(plotRect.x, plotRect.y + plotRect.height, plotRect.x + plotRect.width, plotRect.y + plotRect.height, pal.muted, 2.8 * u);

    // X 轴刻度与横轴标题（刻度 >= 24px，轴名 >= 28px）。
    for (const xv of xTicks) {
      const px = pxOf(xv);
      pen.line(px, plotRect.y + plotRect.height, px, plotRect.y + plotRect.height + 10 * u, pal.muted, 2.4 * u);
      pen.text(__pSweepFmt(xv), px, plotRect.y + plotRect.height + 34 * u, {
        size: tickPx,
        minSize: tickPx,
        color: pal.muted,
        align: 'center',
        weight: 600,
      });
    }
    const xTitle = xAxis.unit ? xAxis.label + ' (' + xAxis.unit + ')' : xAxis.label;
    pen.text(xTitle, plotRect.x + plotRect.width / 2, chartCard.y + chartCard.height - 28 * u, {
      size: secondaryPx,
      minSize: tickPx,
      color: pal.ink,
      align: 'center',
      weight: 700,
      maxWidth: plotRect.width,
    });
    g.restore();
  }

  // 2. 绘制区间带标注（位于曲线下层，在 annStepIdx 到达后平滑揭示，绝不剧透）。
  const bandLabelBoxes = [];
  if (annP > 0 && bands.length > 0) {
    const bandH = Math.round(40 * u);
    const bandPad = Math.round(8 * u);
    bands.forEach((band, idx) => {
      const bp = __pClamp((annP - idx * 0.08) / 0.65, 0, 1);
      if (bp <= 0) return;
      const tc = __pSweepTone(pal, band.tone || 'warning');
      const bx0 = pxOf(band.from);
      const bx1 = pxOf(band.to);
      const bw = Math.max(4 * u, bx1 - bx0);
      g.save();
      g.globalAlpha = bp;
      g.fillStyle = __pRgba(tc.fg, pal.dark ? 0.14 : 0.12);
      g.fillRect(bx0, plotRect.y, bw, plotRect.height);
      pen.line(bx0, plotRect.y, bx0, plotRect.y + plotRect.height, __pRgba(tc.fg, 0.72), 2 * u, [8 * u, 6 * u]);
      pen.line(bx1, plotRect.y, bx1, plotRect.y + plotRect.height, __pRgba(tc.fg, 0.72), 2 * u, [8 * u, 6 * u]);

      const estW = Math.min(Math.round(280 * u), Math.max(Math.round(124 * u), __pSweepEstWidth(band.label, tickPx) + 28 * u));
      const clampedW = Math.min(estW, plotRect.width - bandPad * 2);
      const lx = __pClamp((bx0 + bx1) / 2 - clampedW / 2, plotRect.x + bandPad, plotRect.x + plotRect.width - clampedW - bandPad);
      let chosen = { x: lx, y: plotRect.y + bandPad, width: clampedW, height: bandH };
      for (let row = 0; row < 4; row++) {
        const cand = { x: lx, y: plotRect.y + bandPad + row * (bandH + Math.round(8 * u)), width: clampedW, height: bandH };
        if (cand.y + cand.height <= plotRect.y + plotRect.height - bandPad && !bandLabelBoxes.some((prev) => __pSweepOverlap(prev, cand, 4 * u))) {
          chosen = cand;
          break;
        }
      }
      bandLabelBoxes.push(chosen);
      pen.box(chosen.x, chosen.y, chosen.width, chosen.height, {
        fill: pal.panel,
        stroke: tc.fg,
        radius: 10 * u,
        lineWidth: 2 * u,
      });
      pen.text(band.label, chosen.x + chosen.width / 2, chosen.y + chosen.height / 2, {
        size: tickPx,
        minSize: tickPx,
        color: tc.fg,
        align: 'center',
        weight: 700,
        maxWidth: chosen.width - 18 * u,
      });
      g.restore();
    });
  }

  // 3. 绘制各条曲线：syncWithCurve 模式下随游标 x 同步生长，否则按路径长度逐条平滑描线。
  const syncCurX = syncCurve && marker ? __pMix(marker.from, marker.to, markerP) : 0;
  const buildVisibleCurvePts = (pts, p) => {
    if (!syncCurve || !marker) {
      const screenPts = pts.map((pt) => [pxOf(pt[0]), pyOf(pt[1])]);
      const cumLen = [0];
      for (let i = 1; i < screenPts.length; i++) {
        const dx = screenPts[i][0] - screenPts[i - 1][0];
        const dy = screenPts[i][1] - screenPts[i - 1][1];
        cumLen.push(cumLen[i - 1] + Math.sqrt(dx * dx + dy * dy));
      }
      const totalLen = Math.max(1e-6, cumLen[cumLen.length - 1]);
      const targetLen = totalLen * p;
      const drawn = [screenPts[0]];
      for (let i = 1; i < screenPts.length; i++) {
        if (cumLen[i] <= targetLen) {
          drawn.push(screenPts[i]);
        } else {
          const segLen = Math.max(1e-6, cumLen[i] - cumLen[i - 1]);
          const frac = __pClamp((targetLen - cumLen[i - 1]) / segLen, 0, 1);
          drawn.push([
            __pMix(screenPts[i - 1][0], screenPts[i][0], frac),
            __pMix(screenPts[i - 1][1], screenPts[i][1], frac),
          ]);
          break;
        }
      }
      return { drawn, screenPts, cumLen, targetLen };
    }
    const fromX = marker.from;
    const forward = marker.to >= fromX;
    const minXSel = forward ? fromX : syncCurX;
    const maxXSel = forward ? syncCurX : fromX;
    const dataPts = [];
    dataPts.push([minXSel, __pSweepInterp(pts, minXSel)]);
    for (let i = 0; i < pts.length; i++) {
      if (pts[i][0] > minXSel + 1e-9 && pts[i][0] < maxXSel - 1e-9) {
        dataPts.push(pts[i]);
      }
    }
    if (maxXSel > minXSel + 1e-9) {
      dataPts.push([maxXSel, __pSweepInterp(pts, maxXSel)]);
    }
    const drawn = dataPts.map((pt) => [pxOf(pt[0]), pyOf(pt[1])]);
    const screenPts = pts.map((pt) => [pxOf(pt[0]), pyOf(pt[1])]);
    return { drawn, screenPts, cumLen: null, targetLen: 0, minXSel, maxXSel };
  };

  series.forEach((s, sIdx) => {
    const p = curveP[sIdx];
    if (p <= 0 || s.points.length < 2) return;
    const col = seriesColors[sIdx % seriesColors.length];
    const dash = seriesDashes[sIdx % seriesDashes.length];
    const geom = buildVisibleCurvePts(s.points, p);
    const drawn = geom.drawn;
    if (drawn.length === 0) return;
    const tip = drawn[drawn.length - 1];

    // 淡背景参考线（仅对主曲线在描线后轻微填充面积增强层次）。
    if (sIdx === 0 && p > 0.05 && drawn.length >= 2) {
      g.save();
      g.beginPath();
      g.moveTo(drawn[0][0], plotRect.y + plotRect.height);
      for (let i = 0; i < drawn.length; i++) g.lineTo(drawn[i][0], drawn[i][1]);
      g.lineTo(tip[0], plotRect.y + plotRect.height);
      g.closePath();
      const areaGrad = g.createLinearGradient(0, plotRect.y, 0, plotRect.y + plotRect.height);
      areaGrad.addColorStop(0, __pRgba(col, pal.dark ? 0.2 : 0.14));
      areaGrad.addColorStop(1, __pRgba(col, 0));
      g.fillStyle = areaGrad;
      g.fill();
      g.restore();
    }

    // 曲线主体描线。
    if (drawn.length >= 2) {
      g.save();
      if (dash.length > 0) g.setLineDash(dash);
      g.beginPath();
      g.moveTo(drawn[0][0], drawn[0][1]);
      for (let i = 1; i < drawn.length; i++) g.lineTo(drawn[i][0], drawn[i][1]);
      g.strokeStyle = col;
      g.lineWidth = (sIdx === 0 ? 5.2 : 4.2) * u;
      g.stroke();
      g.restore();
    }

    // 色盲友好形状端点（仅绘制已描过的采样点，多点时自动抽稀保持整洁）。
    const stride = geom.screenPts.length > 14 ? Math.ceil(geom.screenPts.length / 8) : 1;
    for (let i = 0; i < geom.screenPts.length; i++) {
      const isEdge = i === 0 || i === geom.screenPts.length - 1;
      if (!isEdge && i % stride !== 0) continue;
      const visible = geom.cumLen
        ? geom.cumLen[i] <= geom.targetLen + 0.5
        : s.points[i][0] >= geom.minXSel - 1e-6 && s.points[i][0] <= geom.maxXSel + 1e-6;
      if (visible) {
        __pSweepMarkerShape(g, sIdx, geom.screenPts[i][0], geom.screenPts[i][1], (isEdge ? 7.5 : 5.8) * u, pal.panel, col, 2.8 * u);
      }
    }
    if (!syncCurve && p > 0.02 && p < 0.99) {
      pen.dot(tip[0], tip[1], 10 * u, __pRgba(col, 0.28));
      __pSweepMarkerShape(g, sIdx, tip[0], tip[1], 6.5 * u, col, pal.ink, 2 * u);
    }
  });

  // 4. 游标扫动与实时大字读数面板（在 markerStepIdx 之前不剧透扫描数值）。
  if (marker) {
    const focusIdx = __pClamp(typeof marker.seriesIndex === 'number' ? marker.seriesIndex : 0, 0, sCount - 1);
    const curX = __pMix(marker.from, marker.to, markerP);
    const curPx = pxOf(curX);
    const paramLabel = marker.label || xAxis.label;

    if (markerP > 0) {
      const focusCol = seriesColors[focusIdx % seriesColors.length];
      pen.line(curPx, plotRect.y, curPx, plotRect.y + plotRect.height, __pRgba(focusCol, 0.85), 2.8 * u, [8 * u, 6 * u]);
      series.forEach((s, idx) => {
        if (curveP[idx] <= 0) return;
        const yv = __pSweepInterp(s.points, curX);
        const py = pyOf(yv);
        const col = seriesColors[idx % seriesColors.length];
        if (idx === focusIdx) {
          pen.dot(curPx, py, 16 * u, __pRgba(col, 0.28));
          __pSweepMarkerShape(g, idx, curPx, py, 9 * u, col, pal.ink, 2.6 * u);
        } else {
          __pSweepMarkerShape(g, idx, curPx, py, 7 * u, pal.panel, col, 2.6 * u);
        }
      });
    }

    if (readoutBox && axisP > 0) {
      g.save();
      g.globalAlpha = axisP;
      pen.box(readoutBox.x, readoutBox.y, readoutBox.width, readoutBox.height, {
        fill: pal.panel,
        stroke: markerP > 0 ? seriesColors[focusIdx % seriesColors.length] : pal.edge,
        radius: 20 * u,
        lineWidth: (markerP > 0 ? 2.8 : 2) * u,
      });

      const xDisplay = __pSweepFmt(curX) + (xAxis.unit ? ' ' + xAxis.unit : '');

      if (portrait) {
        // 竖屏顶部读数条：左侧参数大字，右侧各曲线实时值。
        const splitX = readoutBox.x + readoutBox.width * 0.42;
        pen.line(splitX, readoutBox.y + 22 * u, splitX, readoutBox.y + readoutBox.height - 22 * u, pal.edge, 2 * u);
        pen.text('当前 ' + paramLabel, readoutBox.x + 28 * u, readoutBox.y + 44 * u, {
          size: secondaryPx,
          minSize: tickPx,
          color: pal.muted,
          align: 'left',
          weight: 700,
          maxWidth: splitX - readoutBox.x - 42 * u,
        });
        pen.text(markerP > 0 ? xDisplay : '待扫描', readoutBox.x + 28 * u, readoutBox.y + 118 * u, {
          size: primaryValuePx,
          minSize: Math.round(40 * u),
          color: markerP > 0 ? pal.ink : pal.subtle,
          align: 'left',
          weight: 800,
          maxWidth: splitX - readoutBox.x - 42 * u,
        });
        // 扫动进度条
        const barX = readoutBox.x + 28 * u;
        const barW = splitX - barX - 24 * u;
        const barY = readoutBox.y + readoutBox.height - 34 * u;
        pen.box(barX, barY, barW, 10 * u, { fill: pal.panelAlt, radius: 5 * u });
        if (markerP > 0.01) {
          pen.box(barX, barY, Math.max(10 * u, barW * markerP), 10 * u, { fill: seriesColors[focusIdx % seriesColors.length], radius: 5 * u });
        }

        // 右侧主曲线及副曲线数值
        const rx = splitX + 26 * u;
        const rw = readoutBox.x + readoutBox.width - rx - 24 * u;
        const rowH = (readoutBox.height - 36 * u) / sCount;
        series.forEach((s, idx) => {
          const cy = readoutBox.y + 18 * u + rowH * (idx + 0.5);
          const col = seriesColors[idx % seriesColors.length];
          const yv = __pSweepInterp(s.points, curX);
          const valStr = markerP > 0 ? __pSweepFmt(yv) + (yAxis.unit ? yAxis.unit : '') : '—';
          __pSweepMarkerShape(g, idx, rx + 10 * u, cy, 7 * u, col, pal.ink, 1.5 * u);
          pen.text(s.label, rx + 28 * u, cy, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.muted,
            align: 'left',
            weight: 600,
            maxWidth: rw * 0.56,
          });
          pen.text(valStr, rx + rw, cy, {
            size: idx === focusIdx ? primaryValuePx : Math.round(40 * u),
            minSize: Math.round(40 * u),
            color: markerP > 0 ? col : pal.subtle,
            align: 'right',
            weight: 800,
            maxWidth: rw * 0.44,
          });
        });
      } else {
        // 横屏右侧读数面板：当前参数卡 + 各曲线实时读数卡 + 扫动范围条（自适应侧栏带公式时的可用高度）。
        const px = readoutBox.x + 22 * u;
        const pw = readoutBox.width - 44 * u;
        const padTopR = Math.round(18 * u);
        const topCardH = Math.round(Math.min(148 * u, Math.max(108 * u, readoutBox.height * 0.28)));
        pen.box(px, readoutBox.y + padTopR, pw, topCardH, {
          fill: pal.panelAlt,
          stroke: pal.edge,
          radius: 16 * u,
          lineWidth: 1.8 * u,
        });
        pen.text('当前 ' + paramLabel, px + 18 * u, readoutBox.y + padTopR + topCardH * 0.27, {
          size: secondaryPx,
          minSize: tickPx,
          color: pal.muted,
          align: 'left',
          weight: 700,
          maxWidth: pw - 36 * u,
        });
        pen.text(markerP > 0 ? xDisplay : '待扫描', px + 18 * u, readoutBox.y + padTopR + topCardH * 0.7, {
          size: primaryValuePx,
          minSize: Math.round(40 * u),
          color: markerP > 0 ? pal.ink : pal.subtle,
          align: 'left',
          weight: 800,
          maxWidth: pw - 36 * u,
        });

        const footerBarH = Math.round(Math.min(72 * u, Math.max(54 * u, readoutBox.height * 0.14)));
        const cardsTop = readoutBox.y + padTopR + topCardH + Math.round(14 * u);
        const cardsAvailH = Math.max(80 * u, readoutBox.y + readoutBox.height - footerBarH - 14 * u - cardsTop);
        const cardGap = Math.round((sCount >= 3 ? 10 : 14) * u);
        const eachH = Math.max(66 * u, Math.min(Math.round(138 * u), (cardsAvailH - cardGap * (sCount - 1)) / sCount));

        series.forEach((s, idx) => {
          const cy = cardsTop + idx * (eachH + cardGap);
          const col = seriesColors[idx % seriesColors.length];
          const isFocus = idx === focusIdx;
          const yv = __pSweepInterp(s.points, curX);
          const valStr = markerP > 0 ? __pSweepFmt(yv) + (yAxis.unit ? yAxis.unit : '') : '—';
          pen.box(px, cy, pw, eachH, {
            fill: isFocus && markerP > 0 ? __pRgba(col, pal.dark ? 0.16 : 0.11) : pal.panelAlt,
            stroke: isFocus && markerP > 0 ? col : pal.edge,
            radius: 14 * u,
            lineWidth: (isFocus ? 2.6 : 1.8) * u,
          });
          __pSweepMarkerShape(g, idx, px + 24 * u, cy + eachH * 0.3, 6.5 * u, col, pal.ink, 1.5 * u);
          pen.text(s.label, px + 42 * u, cy + eachH * 0.3, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.muted,
            align: 'left',
            weight: 700,
            maxWidth: pw - 58 * u,
          });
          pen.text(valStr, px + 20 * u, cy + eachH * 0.72, {
            size: isFocus ? Math.min(primaryValuePx, Math.round(eachH * 0.44)) : Math.min(Math.round(42 * u), Math.round(eachH * 0.4)),
            minSize: Math.round(36 * u),
            color: markerP > 0 ? col : pal.subtle,
            align: 'left',
            weight: 800,
            maxWidth: pw - 40 * u,
          });
        });

        // 底部扫动范围进度条
        const footY = readoutBox.y + readoutBox.height - footerBarH;
        pen.text(__pSweepFmt(marker.from), px, footY + 16 * u, {
          size: tickPx,
          minSize: tickPx,
          color: pal.muted,
          align: 'left',
          weight: 600,
        });
        pen.text(__pSweepFmt(marker.to), px + pw, footY + 16 * u, {
          size: tickPx,
          minSize: tickPx,
          color: pal.muted,
          align: 'right',
          weight: 600,
        });
        pen.box(px, footY + 36 * u, pw, 10 * u, { fill: pal.panelAlt, radius: 5 * u });
        if (markerP > 0.01) {
          pen.box(px, footY + 36 * u, Math.max(10 * u, pw * markerP), 10 * u, {
            fill: seriesColors[focusIdx % seriesColors.length],
            radius: 5 * u,
          });
        }
      }
      g.restore();
    }
  }

  // 4.5 可选侧栏/顶栏静态公式说明块（复用共享上下标解析与渲染 __pDrawMath）。
  if (formulaBox && formulaCfg && axisP > 0) {
    g.save();
    g.globalAlpha = axisP;
    pen.box(formulaBox.x, formulaBox.y, formulaBox.width, formulaBox.height, {
      fill: pal.panel,
      stroke: pal.accentBorder,
      radius: 18 * u,
      lineWidth: 2.2 * u,
    });
    pen.box(formulaBox.x + 22 * u, formulaBox.y + 3 * u, formulaBox.width - 44 * u, 4 * u, {
      fill: pal.accent,
      radius: 2 * u,
    });
    const fPadX = 24 * u;
    const fInnerW = formulaBox.width - fPadX * 2;
    const fLabelY = formulaBox.y + (portrait ? 30 : 34) * u;
    pen.text(formulaCfg.label, formulaBox.x + fPadX, fLabelY, {
      size: tickPx,
      minSize: tickPx,
      color: pal.accent,
      align: 'left',
      weight: 700,
      maxWidth: fInnerW,
    });
    const exprY = formulaCfg.note
      ? formulaBox.y + formulaBox.height * (portrait ? 0.52 : 0.48)
      : formulaBox.y + formulaBox.height * 0.6;
    __pDrawMath(
      g,
      formulaCfg.expression,
      formulaBox.x + formulaBox.width / 2,
      exprY,
      Math.round((portrait ? 38 : 40) * u),
      fInnerW,
      pal.ink,
      800,
      pal.fontFamily,
    );
    if (formulaCfg.note) {
      pen.wrappedText(
        formulaCfg.note,
        formulaBox.x + formulaBox.width / 2,
        formulaBox.y + formulaBox.height * (portrait ? 0.82 : 0.8),
        fInnerW,
        formulaBox.height * 0.3,
        {
          size: tickPx,
          minSize: tickPx,
          color: pal.muted,
          align: 'center',
          weight: 600,
          maxLines: 2,
        },
      );
    }
    g.restore();
  }

  // 5. 绘制独立图例（横屏位于主图顶部专用栏、竖屏位于主图下方独立卡片，绝不遮挡曲线）。
  if (axisP > 0) {
    g.save();
    g.globalAlpha = axisP;
    if (portrait) {
      pen.box(legendBox.x, legendBox.y, legendBox.width, legendBox.height, {
        fill: pal.panel,
        stroke: pal.edge,
        radius: 18 * u,
        lineWidth: 2 * u,
      });
    }
    series.forEach((s, idx) => {
      const box = legendItemBoxes[idx];
      if (!box) return;
      const col = seriesColors[idx % seriesColors.length];
      const dash = seriesDashes[idx % seriesDashes.length];
      const active = curveP[idx] > 0.01;
      pen.box(box.x, box.y, box.width, box.height, {
        fill: active ? __pRgba(col, pal.dark ? 0.14 : 0.1) : pal.panelAlt,
        stroke: active ? __pRgba(col, 0.7) : pal.edge,
        radius: 12 * u,
        lineWidth: 1.8 * u,
      });
      const cy = box.y + box.height / 2;
      const sx0 = box.x + 16 * u;
      const sx1 = box.x + 58 * u;
      pen.line(sx0, cy, sx1, cy, col, 4.2 * u, dash.length > 0 ? [10 * u, 6 * u] : undefined);
      __pSweepMarkerShape(g, idx, (sx0 + sx1) / 2, cy, 6.2 * u, pal.panel, col, 2.4 * u);
      pen.text(s.label, sx1 + 14 * u, cy, {
        size: secondaryPx,
        minSize: tickPx,
        color: active ? pal.ink : pal.muted,
        align: 'left',
        weight: 700,
        maxWidth: box.width - 84 * u,
      });
    });
    g.restore();
  }

  // 6. 绘制关键点标注（在 annStepIdx 到达后揭示，自动避让重叠与越界）。
  if (annP > 0 && pointAnns.length > 0) {
    const ptH = Math.round(48 * u);
    const ptPad = Math.round(10 * u);
    const obstacles = bandLabelBoxes.slice();
    pointAnns.forEach((ann, idx) => {
      const pp = __pClamp((annP - 0.12 - idx * 0.1) / 0.6, 0, 1);
      if (pp <= 0) return;
      const sIdx = __pClamp(typeof ann.seriesIndex === 'number' ? ann.seriesIndex : 0, 0, sCount - 1);
      const targetSeries = series[sIdx];
      const yVal = typeof ann.y === 'number' && Number.isFinite(ann.y)
        ? ann.y
        : targetSeries
          ? __pSweepInterp(targetSeries.points, ann.x)
          : (yMin + yMax) / 2;
      const tx = pxOf(ann.x);
      const ty = pyOf(yVal);
      const tc = __pSweepTone(pal, ann.tone || 'positive');
      const estW = Math.min(Math.round((portrait ? 290 : 310) * u), Math.max(Math.round(140 * u), __pSweepEstWidth(ann.label, secondaryPx) + 32 * u));
      const w = Math.min(estW, plotRect.width - ptPad * 2);
      const minX = plotRect.x + ptPad;
      const maxX = plotRect.x + plotRect.width - w - ptPad;
      const minY = plotRect.y + ptPad;
      const maxY = plotRect.y + plotRect.height - ptH - ptPad;

      const candidates = [
        { x: __pClamp(tx - w / 2, minX, maxX), y: __pClamp(ty - ptH - 22 * u, minY, maxY), width: w, height: ptH },
        { x: __pClamp(tx - w / 2, minX, maxX), y: __pClamp(ty + 22 * u, minY, maxY), width: w, height: ptH },
        { x: __pClamp(tx + 24 * u, minX, maxX), y: __pClamp(ty - ptH / 2, minY, maxY), width: w, height: ptH },
        { x: __pClamp(tx - w - 24 * u, minX, maxX), y: __pClamp(ty - ptH / 2, minY, maxY), width: w, height: ptH },
        { x: __pClamp(tx - w / 2, minX, maxX), y: __pClamp(ty - ptH * 2 - 34 * u, minY, maxY), width: w, height: ptH },
        { x: __pClamp(tx - w / 2, minX, maxX), y: __pClamp(ty + ptH + 34 * u, minY, maxY), width: w, height: ptH },
      ];
      for (let gy = 0; gy < 5; gy++) {
        for (let gx = 0; gx < 3; gx++) {
          candidates.push({ x: minX + ((maxX - minX) * gx) / 2, y: minY + ((maxY - minY) * gy) / 4, width: w, height: ptH });
        }
      }
      const dotBox = { x: tx - 14 * u, y: ty - 14 * u, width: 28 * u, height: 28 * u };
      let picked = candidates[0];
      for (let c = 0; c < candidates.length; c++) {
        if (!__pSweepOverlap(dotBox, candidates[c], 4 * u) && !obstacles.some((ob) => __pSweepOverlap(ob, candidates[c], 6 * u))) {
          picked = candidates[c];
          break;
        }
      }
      obstacles.push(picked);

      g.save();
      g.globalAlpha = pp;
      const anchorX = __pClamp(tx, picked.x + 14 * u, picked.x + picked.width - 14 * u);
      const anchorY = picked.y + picked.height / 2 < ty ? picked.y + picked.height : picked.y;
      pen.line(tx, ty, anchorX, anchorY, tc.fg, 2.8 * u);
      pen.dot(tx, ty, 13 * u, __pRgba(tc.fg, 0.25));
      pen.dot(tx, ty, 7.5 * u, tc.fg);
      pen.dot(tx, ty, 3 * u, pal.bg);
      pen.box(picked.x, picked.y, picked.width, picked.height, {
        fill: pal.panel,
        stroke: tc.fg,
        radius: 12 * u,
        lineWidth: 2.6 * u,
      });
      pen.text(ann.label, picked.x + picked.width / 2, picked.y + picked.height / 2, {
        size: secondaryPx,
        minSize: tickPx,
        color: pal.ink,
        align: 'center',
        weight: 800,
        maxWidth: picked.width - 24 * u,
      });
      g.restore();
    });
  }

  g.restore();
}
`;
