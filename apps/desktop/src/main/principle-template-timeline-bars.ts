import type { PrincipleTimelineBarsProps, PrincipleTimelineSegmentKind } from '@linetest/contracts';
import type { PrincipleLayoutGrid, PrincipleRect } from './principle-templates.js';
import { computeNiceAxisTicks } from './principle-template-param-sweep.js';

/** 与原理底座 `computePrincipleLayout` 同构的安全网格计算，避免跨模块运行时循环依赖。 */
function computeTimelineGrid(width: number, height: number): PrincipleLayoutGrid {
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const padX = width * (portrait ? 0.065 : 0.058);
  const padTop = height * (portrait ? 0.058 : 0.055);
  const subtitleReservePx = height * (portrait ? 0.2 : 0.18);
  const safe: PrincipleRect = {
    x: padX,
    y: padTop,
    width: width - padX * 2,
    height: height - padTop - subtitleReservePx,
  };
  const headerH = portrait ? height * 0.072 : height * 0.092;
  const headerGap = portrait ? height * 0.022 : height * 0.024;
  const header: PrincipleRect = {
    x: safe.x,
    y: safe.y,
    width: safe.width,
    height: headerH,
  };
  const mainY = header.y + header.height + headerGap;
  const main: PrincipleRect = {
    x: safe.x,
    y: mainY,
    width: safe.width,
    height: Math.max(40, safe.y + safe.height - mainY),
  };
  return { width, height, portrait, unit, subtitleReservePx, safe, header, main };
}

/** 时间线/甘特条模板字号档位（用于布局测试断言 1080p 字号下限）。 */
export interface TimelineBarsFontSizes {
  readonly titlePx: number;
  readonly primaryValuePx: number;
  readonly secondaryPx: number;
  readonly tickPx: number;
}

/** 单个时间段在布局中的渲染包围盒与文字放置决策（防止溢出）。 */
export interface TimelineSegmentLayout {
  readonly rect: PrincipleRect;
  readonly labelMode: 'inside' | 'hidden';
  readonly kind: PrincipleTimelineSegmentKind;
}

/** 单条泳道在布局中的标签区、轨道区与各时间段包围盒。 */
export interface TimelineLaneLayout {
  readonly group: 'baseline' | 'compare';
  readonly labelBox: PrincipleRect;
  readonly trackBox: PrincipleRect;
  readonly segments: readonly TimelineSegmentLayout[];
}

/** 对比模式下由模板确定性计算的总时长与加速比指标。 */
export interface TimelineComparisonMetrics {
  readonly baselineTotal: number;
  readonly compareTotal: number | null;
  readonly speedup: number | null;
}

/** 时间线/甘特条模板完整布局包围盒（供渲染校验、同比例尺断言与安全区单测复用）。 */
export interface TimelineBarsLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly ganttCard: PrincipleRect;
  readonly legendBox: PrincipleRect;
  readonly trackRect: PrincipleRect;
  readonly lanes: readonly TimelineLaneLayout[];
  readonly annotationBoxes: readonly PrincipleRect[];
  readonly summaryBox: PrincipleRect | null;
  readonly timeMax: number;
  readonly timeTicks: readonly number[];
  readonly baselineScalePxPerUnit: number;
  readonly compareScalePxPerUnit: number | null;
  readonly metrics: TimelineComparisonMetrics;
  readonly fontSizes: TimelineBarsFontSizes;
}

/** 时间线/甘特条默认演示参数（供左侧元素库一键插入，严格通过 Zod Schema）。 */
export const PRINCIPLE_TIMELINE_BARS_DEFAULTS: PrincipleTimelineBarsProps = {
  title: '串行解码 vs 投机解码：同比例尺耗时对比',
  timeAxis: { label: '累计耗时', unit: 'ms', max: 40, ticks: [0, 10, 20, 30, 40] },
  lanes: [
    {
      label: '大模型（串行）',
      segments: [
        { start: 0, end: 10, label: '词 1 · 10ms', kind: 'compute' },
        { start: 10, end: 20, label: '词 2 · 10ms', kind: 'compute' },
        { start: 20, end: 30, label: '词 3 · 10ms', kind: 'compute' },
        { start: 30, end: 40, label: '词 4 · 10ms', kind: 'compute' },
      ],
    },
  ],
  compare: {
    baselineLabel: '串行解码（逐词 4 趟）',
    compareLabel: '投机解码（4 格草稿 + 1 趟验收）',
    speedupLabel: '理论加速比',
    lanes: [
      {
        label: '小模型打草稿',
        segments: [
          { start: 0, end: 1, label: '1', kind: 'draft' },
          { start: 1, end: 2, label: '2', kind: 'draft' },
          { start: 2, end: 3, label: '3', kind: 'draft' },
          { start: 3, end: 4, label: '4', kind: 'draft' },
          { start: 4, end: 14, label: '等待验收', kind: 'idle' },
        ],
      },
      {
        label: '大模型并行验收',
        segments: [
          { start: 0, end: 4, label: '空闲', kind: 'idle' },
          { start: 4, end: 14, label: '并行验 4 格 · 10ms', kind: 'accepted' },
        ],
      },
    ],
  },
  cursor: { from: 0, to: 40, label: '时刻' },
  annotations: [
    { at: 14, label: '投机一轮结束 14ms', tone: 'positive' },
    { at: 40, label: '串行 4 词结束 40ms', tone: 'warning' },
  ],
  summary: '同产出 4 词：投机 14 ms，提速 2.86×',
};

function clampTimeline(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function estimateTextPx(text: string, fontPx: number): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.32;
    else em += 0.58;
  }
  return Math.max(fontPx * 1.1, em * fontPx);
}

function boxesCollide(a: PrincipleRect, b: PrincipleRect, pad = 6): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/** 确定性计算基准组总时长、对比组总时长与加速比。 */
export function computeTimelineMetrics(
  props: Pick<PrincipleTimelineBarsProps, 'lanes' | 'compare'>,
): TimelineComparisonMetrics {
  let baselineTotal = 0;
  for (const lane of props.lanes) {
    for (const seg of lane.segments) {
      if (seg.end > baselineTotal) baselineTotal = seg.end;
    }
  }
  if (!props.compare) {
    return { baselineTotal, compareTotal: null, speedup: null };
  }
  let compareTotal = 0;
  for (const lane of props.compare.lanes) {
    for (const seg of lane.segments) {
      if (seg.end > compareTotal) compareTotal = seg.end;
    }
  }
  const speedup = compareTotal > 0 ? baselineTotal / compareTotal : null;
  return { baselineTotal, compareTotal, speedup };
}

/** 返回 `principle_timeline_bars` 的规范节拍步数。 */
export function timelineBarsStepCount(
  props: Pick<
    PrincipleTimelineBarsProps,
    'lanes' | 'compare' | 'cursor' | 'annotations' | 'summary'
  >,
): number {
  if (props.compare) {
    // 对比模式：基准组 1 + 对比组 1 + 可选游标 1 + 对比结论与标注 1
    return 2 + (props.cursor ? 1 : 0) + 1;
  }
  const hasEndStep = Boolean(props.summary) || (props.annotations?.length ?? 0) > 0;
  return props.lanes.length + (props.cursor ? 1 : 0) + (hasEndStep ? 1 : 0);
}

/** 计算 `principle_timeline_bars` 横竖屏下全部泳道、段条、标注与对比汇总的包围盒。 */
export function computeTimelineBarsLayout(
  width: number,
  height: number,
  props: Pick<
    PrincipleTimelineBarsProps,
    'lanes' | 'timeAxis' | 'compare' | 'cursor' | 'annotations' | 'summary'
  >,
): TimelineBarsLayout {
  const grid = computeTimelineGrid(width, height);
  const { main, portrait, unit: u } = grid;
  const metrics = computeTimelineMetrics(props);

  // 1. 共享时间轴上限与刻度（对比模式下两组严格共用同一 timeMax 与像素比例尺）
  let rawMax = metrics.baselineTotal;
  if (metrics.compareTotal !== null && metrics.compareTotal > rawMax) rawMax = metrics.compareTotal;
  if (props.cursor?.to !== undefined && props.cursor.to > rawMax) rawMax = props.cursor.to;
  for (const ann of props.annotations ?? []) {
    if (ann.at > rawMax) rawMax = ann.at;
  }
  rawMax = Math.max(1, rawMax);
  const niceAxis = computeNiceAxisTicks(0, props.timeAxis?.max ?? rawMax, portrait ? 4 : 5);
  const timeMax =
    props.timeAxis?.max !== undefined ? Math.max(props.timeAxis.max, rawMax) : niceAxis.max;
  const timeTicks =
    props.timeAxis?.ticks ?? niceAxis.ticks.filter((v) => v >= -1e-6 && v <= timeMax + 1e-6);

  // 2. 1080p 字号下限：主数值 >= 40px、次要说明 >= 28px、最小刻度 >= 24px
  const fontSizes: TimelineBarsFontSizes = {
    titlePx: Math.round((portrait ? 46 : 48) * u),
    primaryValuePx: Math.round((portrait ? 48 : 54) * u),
    secondaryPx: Math.round(28 * u),
    tickPx: Math.round(24 * u),
  };

  const hasCompare = Boolean(props.compare);
  const hasSummaryBox = hasCompare || Boolean(props.summary);

  let ganttCard: PrincipleRect;
  let legendBox: PrincipleRect;
  let summaryBox: PrincipleRect | null = null;

  if (portrait) {
    // 竖屏 9:16：顶部类型图例 + 中段高泳道甘特卡（标签位于泳道上方）+ 底部对比/结论卡，铺满 main。
    const gapY = Math.round(22 * u);
    const legendH = Math.round(64 * u);
    legendBox = { x: main.x, y: main.y, width: main.width, height: legendH };

    const sumH = hasCompare ? Math.round(236 * u) : props.summary ? Math.round(120 * u) : 0;
    if (hasSummaryBox) {
      summaryBox = {
        x: main.x,
        y: main.y + main.height - sumH,
        width: main.width,
        height: sumH,
      };
    }

    const cardTop = legendBox.y + legendBox.height + gapY;
    const cardBottom = summaryBox ? summaryBox.y - gapY : main.y + main.height;
    ganttCard = {
      x: main.x,
      y: cardTop,
      width: main.width,
      height: Math.max(260 * u, cardBottom - cardTop),
    };
  } else if (hasCompare) {
    // 横屏对比模式：左侧同比例尺双组甘特卡 + 右侧总时长与加速比卡片。
    const sideGap = Math.round(28 * u);
    const sideW = Math.round(main.width * 0.255);
    ganttCard = {
      x: main.x,
      y: main.y,
      width: main.width - sideW - sideGap,
      height: main.height,
    };
    summaryBox = {
      x: ganttCard.x + ganttCard.width + sideGap,
      y: main.y,
      width: sideW,
      height: main.height,
    };
    legendBox = {
      x: ganttCard.x + Math.round(24 * u),
      y: ganttCard.y + Math.round(16 * u),
      width: ganttCard.width - Math.round(48 * u),
      height: Math.round(48 * u),
    };
  } else {
    // 横屏单组模式：全宽甘特卡 + 可选底部结论条。
    const sumGap = props.summary ? Math.round(22 * u) : 0;
    const sumH = props.summary ? Math.round(98 * u) : 0;
    if (props.summary) {
      summaryBox = {
        x: main.x,
        y: main.y + main.height - sumH,
        width: main.width,
        height: sumH,
      };
    }
    ganttCard = {
      x: main.x,
      y: main.y,
      width: main.width,
      height: main.height - sumH - sumGap,
    };
    legendBox = {
      x: ganttCard.x + Math.round(24 * u),
      y: ganttCard.y + Math.round(16 * u),
      width: ganttCard.width - Math.round(48 * u),
      height: Math.round(48 * u),
    };
  }

  // 3. 计算时间轨道区域（横屏左侧放泳道标签，竖屏标签放泳道上方以获得全宽时间轴）
  const annCount = props.annotations?.length ?? 0;
  const annRows = annCount === 0 ? 0 : annCount > 2 || (portrait && annCount > 1) ? 2 : 1;
  const annRailH = annRows === 0 ? 0 : Math.round((annRows === 2 ? 96 : 52) * u);
  const axisFooterH = Math.round(86 * u);
  const cardTopPad = portrait ? Math.round(20 * u) : Math.round(74 * u);
  const trackX = portrait ? ganttCard.x + Math.round(32 * u) : ganttCard.x + Math.round(236 * u);
  const trackRight = ganttCard.x + ganttCard.width - Math.round(34 * u);
  const trackW = Math.max(160 * u, trackRight - trackX);
  const trackTop = ganttCard.y + cardTopPad + annRailH;
  const trackBottom = ganttCard.y + ganttCard.height - axisFooterH;
  const trackRect: PrincipleRect = {
    x: trackX,
    y: trackTop,
    width: trackW,
    height: Math.max(120 * u, trackBottom - trackTop),
  };

  const pxOf = (val: number) => trackRect.x + clampTimeline(val / timeMax, 0, 1) * trackRect.width;

  // 4. 排布各泳道（支持单组 1–6 条，或对比模式上下两组共 ≤ 6 条）
  const baselineLanes = props.lanes;
  const compareLanes = props.compare?.lanes ?? [];
  const totalLaneCount = baselineLanes.length + compareLanes.length;

  const groupHeaderH = hasCompare ? Math.round(40 * u) : 0;
  const groupGapH = hasCompare ? Math.round(28 * u) : 0;
  const laneGap = Math.round((totalLaneCount >= 5 ? 12 : 18) * u);
  const labelAboveH = portrait ? Math.round(34 * u) : 0;
  const labelAboveGap = portrait ? Math.round(6 * u) : 0;

  const fixedOverhead =
    (hasCompare ? groupHeaderH * 2 + groupGapH : 0) +
    Math.max(0, baselineLanes.length - 1) * laneGap +
    Math.max(0, compareLanes.length - 1) * laneGap +
    totalLaneCount * (labelAboveH + labelAboveGap);
  const availForBars = Math.max(totalLaneCount * 36 * u, trackRect.height - fixedOverhead);
  const maxBarH = Math.round((portrait ? 120 : hasCompare ? 84 : 96) * u);
  const barH = Math.min(maxBarH, Math.max(36 * u, availForBars / Math.max(1, totalLaneCount)));

  const totalUsedH = fixedOverhead + totalLaneCount * barH;
  let cursorY = trackRect.y + Math.max(0, (trackRect.height - totalUsedH) / 2);

  const laneLayouts: TimelineLaneLayout[] = [];
  const labelColX = ganttCard.x + Math.round(24 * u);
  const labelColW = Math.max(80 * u, trackRect.x - labelColX - Math.round(18 * u));

  const pushGroup = (
    group: 'baseline' | 'compare',
    groupLanes: readonly PrincipleTimelineBarsProps['lanes'][number][],
  ) => {
    if (hasCompare) {
      cursorY += groupHeaderH;
    }
    groupLanes.forEach((lane, idx) => {
      const labelBox: PrincipleRect = portrait
        ? { x: trackRect.x, y: cursorY, width: trackRect.width, height: labelAboveH }
        : { x: labelColX, y: cursorY, width: labelColW, height: barH };
      const barY = portrait ? cursorY + labelAboveH + labelAboveGap : cursorY;
      const trackBox: PrincipleRect = {
        x: trackRect.x,
        y: barY,
        width: trackRect.width,
        height: barH,
      };

      const segments: TimelineSegmentLayout[] = lane.segments.map((seg) => {
        const sx = pxOf(seg.start);
        const ex = pxOf(seg.end);
        const sw = Math.max(3 * u, ex - sx);
        const rect: PrincipleRect = { x: sx, y: barY, width: sw, height: barH };
        let labelMode: 'inside' | 'hidden' = 'hidden';
        if (seg.label) {
          const estW = estimateTextPx(seg.label, fontSizes.tickPx);
          const singleFit = sw >= estW + 14 * u;
          const twoLineFit = barH >= 66 * u && sw >= 110 * u && sw >= estW * 0.56 + 18 * u;
          if (singleFit || twoLineFit) labelMode = 'inside';
        }
        return { rect, labelMode, kind: seg.kind };
      });

      laneLayouts.push({ group, labelBox, trackBox, segments });
      cursorY = barY + barH + (idx < groupLanes.length - 1 ? laneGap : 0);
    });
  };

  pushGroup('baseline', baselineLanes);
  if (hasCompare) {
    cursorY += groupGapH;
    pushGroup('compare', compareLanes);
  }

  // 5. 计算时间点标注标签位置（位于 trackRect 上方专用 1~2 行轨道，零重叠、严禁出界）
  const annotationBoxes: PrincipleRect[] = [];
  const annH = Math.round(38 * u);
  const annRowGap = Math.round(8 * u);
  const annYBase = ganttCard.y + cardTopPad + Math.round(4 * u);
  const maxAnnW = Math.min(Math.round(280 * u), Math.floor((trackRect.width - 14 * u) / 2));
  for (const ann of props.annotations ?? []) {
    const ax = pxOf(ann.at);
    const estW = Math.min(
      maxAnnW,
      Math.max(Math.round(112 * u), estimateTextPx(ann.label, fontSizes.tickPx) + 26 * u),
    );
    const w = Math.min(estW, trackRect.width);
    const minX = trackRect.x;
    const maxX = trackRect.x + trackRect.width - w;
    let picked: PrincipleRect = {
      x: clampTimeline(ax - w / 2, minX, maxX),
      y: annYBase,
      width: w,
      height: annH,
    };
    let placed = false;
    for (let row = 0; row < Math.max(1, annRows) && !placed; row++) {
      const y = annYBase + row * (annH + annRowGap);
      const preferred: PrincipleRect = {
        x: clampTimeline(ax - w / 2, minX, maxX),
        y,
        width: w,
        height: annH,
      };
      if (!annotationBoxes.some((prev) => boxesCollide(prev, preferred, 6 * u))) {
        picked = preferred;
        break;
      }
      const slots = [minX, maxX, minX + (maxX - minX) * 0.33, minX + (maxX - minX) * 0.67];
      for (const sx of slots) {
        const tryBox: PrincipleRect = {
          x: clampTimeline(sx, minX, maxX),
          y,
          width: w,
          height: annH,
        };
        if (!annotationBoxes.some((prev) => boxesCollide(prev, tryBox, 6 * u))) {
          picked = tryBox;
          placed = true;
          break;
        }
      }
    }
    annotationBoxes.push(picked);
  }

  const baselineScalePxPerUnit = trackRect.width / timeMax;
  const compareScalePxPerUnit = hasCompare ? trackRect.width / timeMax : null;

  return {
    grid,
    header: grid.header,
    ganttCard,
    legendBox,
    trackRect,
    lanes: laneLayouts,
    annotationBoxes,
    summaryBox,
    timeMax,
    timeTicks,
    baselineScalePxPerUnit,
    compareScalePxPerUnit,
    metrics,
    fontSizes,
  };
}

/** `principle_timeline_bars` 的 Canvas 2D 纯帧渲染主体源码（拼接在 `PRINCIPLE_SHARED_PRELUDE` 之后）。 */
export const PRINCIPLE_TIMELINE_BARS_BODY = `function __pTlNiceTicks(maxVal, targetCount) {
  const sMax = Number.isFinite(maxVal) && maxVal > 0 ? maxVal : 10;
  const cnt = Math.max(2, Math.min(7, Math.round(targetCount || 5)));
  const raw = sMax / Math.max(1, cnt - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const hi = Math.ceil(sMax / step - 1e-9) * step;
  const ticks = [];
  for (let v = 0; v <= hi + step * 0.25 && ticks.length < 9; v += step) {
    ticks.push(Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(6)));
  }
  if (ticks.length < 2) return { max: hi, ticks: [0, hi] };
  return { max: ticks[ticks.length - 1], ticks };
}
function __pTlFmt(val) {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) < 1e-9) return '0';
  if (Math.abs(val - Math.round(val)) < 1e-6) return String(Math.round(val));
  if (Math.abs(val) >= 100) return val.toFixed(0);
  if (Math.abs(val) >= 10) return Number(val.toFixed(1)).toString();
  return Number(val.toFixed(2)).toString();
}
function __pTlEstPx(str, fontPx) {
  let em = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0) || 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.32;
    else em += 0.58;
  }
  return Math.max(fontPx * 1.1, em * fontPx);
}
function __pTlCollide(a, b, pad) {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}
function __pTlDist(hexA, hexB) {
  const a = __pParseHex(hexA, [56, 189, 248]);
  const b = __pParseHex(hexB, [251, 191, 36]);
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}
function __pTlKindStyle(pal, kind) {
  const computeCol = __pTlDist(pal.accent, pal.warning) < 110 ? pal.info : pal.accent;
  if (kind === 'compute') return { label: '计算', fill: __pRgba(computeCol, pal.dark ? 0.3 : 0.2), stroke: computeCol, text: pal.ink, hatch: false, dashed: false };
  if (kind === 'memory') return { label: '访存', fill: __pRgba(pal.info, pal.dark ? 0.28 : 0.2), stroke: pal.info, text: pal.ink, hatch: false, dashed: false };
  if (kind === 'idle') return { label: '空闲/气泡', fill: pal.panelAlt, stroke: pal.edge, text: pal.muted, hatch: true, dashed: true };
  if (kind === 'draft') return { label: '草稿', fill: __pRgba(pal.warning, pal.dark ? 0.32 : 0.24), stroke: pal.warning, text: pal.ink, hatch: false, dashed: false };
  if (kind === 'verify') {
    const vc = __pMixHex(computeCol, pal.info, 0.5);
    return { label: '验收', fill: __pRgba(vc, pal.dark ? 0.3 : 0.22), stroke: vc, text: pal.ink, hatch: false, dashed: false };
  }
  if (kind === 'accepted') return { label: '通过', fill: __pRgba(pal.positive, pal.dark ? 0.3 : 0.22), stroke: pal.positive, text: pal.ink, hatch: false, dashed: false };
  return { label: '拒绝', fill: __pRgba(pal.negative, pal.dark ? 0.3 : 0.22), stroke: pal.negative, text: pal.ink, hatch: true, dashed: false };
}
function __pTlToneColor(pal, tone) {
  if (tone === 'positive') return pal.positive;
  if (tone === 'warning') return pal.warning;
  if (tone === 'negative') return pal.negative;
  return pal.accent;
}
function __pTlDrawHatch(g, x, y, w, h, color, stepPx, lw) {
  if (w <= 2 || h <= 2) return;
  g.save();
  g.strokeStyle = color;
  g.lineWidth = lw;
  // 解析裁剪斜线 (t in [0, h] 满足 lx = x + dx + t in [x, x+w], ly = y + h - t in [y, y+h])，无需依赖 clip。
  for (let dx = -h; dx < w + h; dx += stepPx) {
    const t0 = Math.max(0, -dx);
    const t1 = Math.min(h, w - dx);
    if (t1 - t0 > 1) {
      g.beginPath();
      g.moveTo(x + dx + t0, y + h - t0);
      g.lineTo(x + dx + t1, y + h - t1);
      g.stroke();
    }
  }
  g.restore();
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

  const title = String(props.title || '时间线与甘特对比');
  const baseLanes = Array.isArray(props.lanes) ? props.lanes.slice(0, 6) : [];
  const compare = props.compare || null;
  const cmpLanes = compare && Array.isArray(compare.lanes) ? compare.lanes.slice(0, 4) : [];
  const hasCompare = Boolean(compare && cmpLanes.length > 0);
  const cursorCfg = props.cursor || null;
  const timeAxis = props.timeAxis || {};
  const annotations = Array.isArray(props.annotations) ? props.annotations.slice(0, 4) : [];
  const summaryText = typeof props.summary === 'string' && props.summary.trim() ? props.summary.trim() : '';
  const beats = Array.isArray(props.beats) ? props.beats : undefined;

  let baselineTotal = 0;
  for (const lane of baseLanes) {
    for (const seg of lane.segments || []) {
      if (seg.end > baselineTotal) baselineTotal = seg.end;
    }
  }
  let compareTotal = 0;
  for (const lane of cmpLanes) {
    for (const seg of lane.segments || []) {
      if (seg.end > compareTotal) compareTotal = seg.end;
    }
  }
  const speedup = hasCompare && compareTotal > 0 ? baselineTotal / compareTotal : null;

  let rawMax = Math.max(baselineTotal, hasCompare ? compareTotal : 0);
  if (cursorCfg && typeof cursorCfg.to === 'number' && cursorCfg.to > rawMax) rawMax = cursorCfg.to;
  for (const ann of annotations) {
    if (ann.at > rawMax) rawMax = ann.at;
  }
  rawMax = Math.max(1, rawMax);
  const niceAxis = __pTlNiceTicks(typeof timeAxis.max === 'number' ? timeAxis.max : rawMax, portrait ? 4 : 5);
  const timeMax = typeof timeAxis.max === 'number' ? Math.max(timeAxis.max, rawMax) : niceAxis.max;
  const timeTicks = Array.isArray(timeAxis.ticks) && timeAxis.ticks.length >= 2
    ? timeAxis.ticks
    : niceAxis.ticks.filter((v) => v >= -1e-6 && v <= timeMax + 1e-6);
  const unitStr = typeof timeAxis.unit === 'string' && timeAxis.unit.trim() ? timeAxis.unit.trim() : '';
  const axisLabel = typeof timeAxis.label === 'string' && timeAxis.label.trim() ? timeAxis.label.trim() : '时间';

  // 节拍步数映射（与 timelineBarsStepCount 完全一致）。
  const hasEndStep = hasCompare || Boolean(summaryText) || annotations.length > 0;
  const cursorStepIdx = cursorCfg ? (hasCompare ? 2 : baseLanes.length) : -1;
  const endStepIdx = hasEndStep ? (hasCompare ? 2 + (cursorCfg ? 1 : 0) : baseLanes.length + (cursorCfg ? 1 : 0)) : -1;
  const totalSteps = hasCompare
    ? 2 + (cursorCfg ? 1 : 0) + 1
    : baseLanes.length + (cursorCfg ? 1 : 0) + (hasEndStep ? 1 : 0);
  const resolved = __pResolveBeats(beats, totalSteps, dur);

  const group0P = hasCompare ? __pBeatProgress(t, beats, 0, totalSteps, dur, 0.55) : 1;
  const group1P = hasCompare ? __pBeatProgress(t, beats, 1, totalSteps, dur, 0.55) : 0;
  const laneP = baseLanes.map((_, idx) => (hasCompare ? group0P : __pBeatProgress(t, beats, idx, totalSteps, dur, 0.52)));
  let cursorP = 0;
  if (cursorCfg && cursorStepIdx >= 0) {
    const start = resolved[cursorStepIdx];
    const next = resolved[cursorStepIdx + 1] !== undefined ? resolved[cursorStepIdx + 1] : dur;
    const span = Math.max(0.55, Math.min(2.2, (next - start) * 0.88));
    cursorP = t < start ? 0 : __pRamp(t, start, start + span);
  }
  const endP = endStepIdx >= 0 ? __pBeatProgress(t, beats, endStepIdx, totalSteps, dur, 0.52) : 0;

  const primaryValuePx = Math.round((portrait ? 48 : 54) * u);
  const secondaryPx = Math.round(28 * u);
  const tickPx = Math.round(24 * u);

  // 计算布局包围盒（严格同步 computeTimelineBarsLayout）。
  const hasSummaryBox = hasCompare || Boolean(summaryText);
  let ganttCard;
  let legendBox;
  let summaryBox = null;
  if (portrait) {
    const gapY = Math.round(22 * u);
    const legendH = Math.round(64 * u);
    legendBox = { x: main.x, y: main.y, width: main.width, height: legendH };
    const sumH = hasCompare ? Math.round(236 * u) : summaryText ? Math.round(120 * u) : 0;
    if (hasSummaryBox) {
      summaryBox = { x: main.x, y: main.y + main.height - sumH, width: main.width, height: sumH };
    }
    const cardTop = legendBox.y + legendBox.height + gapY;
    const cardBottom = summaryBox ? summaryBox.y - gapY : main.y + main.height;
    ganttCard = { x: main.x, y: cardTop, width: main.width, height: Math.max(260 * u, cardBottom - cardTop) };
  } else if (hasCompare) {
    const sideGap = Math.round(28 * u);
    const sideW = Math.round(main.width * 0.255);
    ganttCard = { x: main.x, y: main.y, width: main.width - sideW - sideGap, height: main.height };
    summaryBox = { x: ganttCard.x + ganttCard.width + sideGap, y: main.y, width: sideW, height: main.height };
    legendBox = { x: ganttCard.x + Math.round(24 * u), y: ganttCard.y + Math.round(16 * u), width: ganttCard.width - Math.round(48 * u), height: Math.round(48 * u) };
  } else {
    const sumGap = summaryText ? Math.round(22 * u) : 0;
    const sumH = summaryText ? Math.round(98 * u) : 0;
    if (summaryText) summaryBox = { x: main.x, y: main.y + main.height - sumH, width: main.width, height: sumH };
    ganttCard = { x: main.x, y: main.y, width: main.width, height: main.height - sumH - sumGap };
    legendBox = { x: ganttCard.x + Math.round(24 * u), y: ganttCard.y + Math.round(16 * u), width: ganttCard.width - Math.round(48 * u), height: Math.round(48 * u) };
  }

  const annCount = annotations.length;
  const annRows = annCount === 0 ? 0 : annCount > 2 || (portrait && annCount > 1) ? 2 : 1;
  const annRailH = annRows === 0 ? 0 : Math.round((annRows === 2 ? 96 : 52) * u);
  const axisFooterH = Math.round(86 * u);
  const cardTopPad = portrait ? Math.round(20 * u) : Math.round(74 * u);
  const trackX = portrait ? ganttCard.x + Math.round(32 * u) : ganttCard.x + Math.round(236 * u);
  const trackRight = ganttCard.x + ganttCard.width - Math.round(34 * u);
  const trackW = Math.max(160 * u, trackRight - trackX);
  const trackTop = ganttCard.y + cardTopPad + annRailH;
  const trackBottom = ganttCard.y + ganttCard.height - axisFooterH;
  const trackRect = { x: trackX, y: trackTop, width: trackW, height: Math.max(120 * u, trackBottom - trackTop) };
  const pxOf = (val) => trackRect.x + __pClamp(val / timeMax, 0, 1) * trackRect.width;

  const statusTag = endP > 0.15
    ? hasCompare ? '对比结论' : '执行完成'
    : cursorP > 0.01
      ? '时间推进中'
      : hasCompare
        ? group1P > 0.01 ? compare.compareLabel : compare.baselineLabel
        : '泳道时序';

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();
  pen.head(title, statusTag);

  // 1. 甘特主卡片与共享时间网格线。
  pen.box(ganttCard.x, ganttCard.y, ganttCard.width, ganttCard.height, {
    fill: pal.panel,
    stroke: pal.edge,
    radius: 20 * u,
    lineWidth: 2.2 * u,
  });

  // 类型图例（仅展示本图实际出现的 segment kind，字号 >= 24px）。
  const seenKinds = [];
  const collectKinds = (list) => {
    for (const lane of list) {
      for (const seg of lane.segments || []) {
        if (seenKinds.indexOf(seg.kind) < 0) seenKinds.push(seg.kind);
      }
    }
  };
  collectKinds(baseLanes);
  if (hasCompare) collectKinds(cmpLanes);

  if (portrait) {
    pen.box(legendBox.x, legendBox.y, legendBox.width, legendBox.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 16 * u,
      lineWidth: 2 * u,
    });
  }
  if (seenKinds.length > 0) {
    const gap = Math.round(14 * u);
    const padX = portrait ? Math.round(18 * u) : 0;
    const availW = legendBox.width - padX * 2;
    const itemW = Math.min(Math.round(176 * u), (availW - gap * (seenKinds.length - 1)) / seenKinds.length);
    const totalW = seenKinds.length * itemW + (seenKinds.length - 1) * gap;
    const startX = portrait ? legendBox.x + (legendBox.width - totalW) / 2 : legendBox.x + legendBox.width - totalW;
    seenKinds.forEach((k, idx) => {
      const st = __pTlKindStyle(pal, k);
      const bx = startX + idx * (itemW + gap);
      const by = legendBox.y + (legendBox.height - 38 * u) / 2;
      pen.box(bx, by, itemW, 38 * u, { fill: pal.panelAlt, stroke: pal.edge, radius: 10 * u, lineWidth: 1.5 * u });
      pen.box(bx + 12 * u, by + 10 * u, 22 * u, 18 * u, { fill: st.fill, stroke: st.stroke, radius: 5 * u, lineWidth: 2 * u });
      if (st.hatch) __pTlDrawHatch(g, bx + 12 * u, by + 10 * u, 22 * u, 18 * u, __pRgba(st.stroke, 0.55), 7 * u, 1.4 * u);
      pen.text(st.label, bx + 42 * u, by + 19 * u, {
        size: tickPx,
        minSize: tickPx,
        color: pal.ink,
        align: 'left',
        weight: 600,
        maxWidth: itemW - 50 * u,
      });
    });
  }

  // 共享垂直时间刻度线与底部刻度文字（两组完全一致的时间比例尺，首尾刻度对齐防贴边）。
  timeTicks.forEach((tv, tIdx) => {
    const gx = pxOf(tv);
    pen.line(gx, trackRect.y, gx, trackRect.y + trackRect.height, __pRgba(pal.edge, 0.42), 1.6 * u);
    pen.line(gx, trackRect.y + trackRect.height, gx, trackRect.y + trackRect.height + 8 * u, pal.muted, 2.2 * u);
    const tickTxt = unitStr ? __pTlFmt(tv) + ' ' + unitStr : __pTlFmt(tv);
    const align = tIdx === 0 ? 'left' : tIdx === timeTicks.length - 1 ? 'right' : 'center';
    pen.text(tickTxt, gx, trackRect.y + trackRect.height + 28 * u, {
      size: tickPx,
      minSize: tickPx,
      color: pal.muted,
      align,
      weight: 600,
    });
  });
  pen.line(trackRect.x, trackRect.y + trackRect.height, trackRect.x + trackRect.width, trackRect.y + trackRect.height, pal.muted, 2.6 * u);
  const fullAxisTitle = unitStr ? axisLabel + ' (' + unitStr + ')' : axisLabel;
  pen.text(fullAxisTitle, trackRect.x + trackRect.width / 2, ganttCard.y + ganttCard.height - 24 * u, {
    size: secondaryPx,
    minSize: tickPx,
    color: pal.ink,
    align: 'center',
    weight: 700,
    maxWidth: trackRect.width,
  });

  // 2. 排布并绘制各泳道与时间段。
  const totalLaneCount = baseLanes.length + cmpLanes.length;
  const groupHeaderH = hasCompare ? Math.round(40 * u) : 0;
  const groupGapH = hasCompare ? Math.round(28 * u) : 0;
  const laneGap = Math.round((totalLaneCount >= 5 ? 12 : 18) * u);
  const labelAboveH = portrait ? Math.round(34 * u) : 0;
  const labelAboveGap = portrait ? Math.round(6 * u) : 0;
  const fixedOverhead =
    (hasCompare ? groupHeaderH * 2 + groupGapH : 0) +
    Math.max(0, baseLanes.length - 1) * laneGap +
    Math.max(0, cmpLanes.length - 1) * laneGap +
    totalLaneCount * (labelAboveH + labelAboveGap);
  const availForBars = Math.max(totalLaneCount * 36 * u, trackRect.height - fixedOverhead);
  const maxBarH = Math.round((portrait ? 120 : hasCompare ? 84 : 96) * u);
  const barH = Math.min(maxBarH, Math.max(36 * u, availForBars / Math.max(1, totalLaneCount)));
  const totalUsedH = fixedOverhead + totalLaneCount * barH;
  let cursorY = trackRect.y + Math.max(0, (trackRect.height - totalUsedH) / 2);
  const labelColX = ganttCard.x + Math.round(24 * u);
  const labelColW = Math.max(80 * u, trackRect.x - labelColX - Math.round(18 * u));

  const drawGroup = (groupKind, groupTitle, groupLanes, getLaneReveal, accentCol, totalDur) => {
    if (hasCompare) {
      const grpReveal = getLaneReveal(0);
      if (grpReveal > 0) {
        g.save();
        g.globalAlpha = grpReveal;
        pen.box(trackRect.x, cursorY + 6 * u, 6 * u, 24 * u, { fill: accentCol, radius: 3 * u });
        pen.text(groupTitle, trackRect.x + 18 * u, cursorY + 18 * u, {
          size: secondaryPx,
          minSize: tickPx,
          color: pal.ink,
          align: 'left',
          weight: 800,
          maxWidth: trackRect.width - 170 * u,
        });
        const durBadge = __pTlFmt(totalDur) + (unitStr ? ' ' + unitStr : '');
        pen.text(durBadge, trackRect.x + trackRect.width, cursorY + 18 * u, {
          size: secondaryPx,
          minSize: tickPx,
          color: accentCol,
          align: 'right',
          weight: 800,
        });
        g.restore();
      }
      cursorY += groupHeaderH;
    }

    groupLanes.forEach((lane, idx) => {
      const reveal = getLaneReveal(idx);
      const barY = portrait ? cursorY + labelAboveH + labelAboveGap : cursorY;

      // 轨道底槽（即使尚未揭示也隐约交代结构，不剧透段内容）。
      pen.box(trackRect.x, barY, trackRect.width, barH, {
        fill: __pRgba(pal.panelAlt, 0.45),
        stroke: __pRgba(pal.edge, 0.35),
        radius: 10 * u,
        lineWidth: 1.4 * u,
      });

      if (reveal > 0) {
        g.save();
        g.globalAlpha = reveal;
        if (portrait) {
          pen.text(lane.label, trackRect.x, cursorY + labelAboveH / 2, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.ink,
            align: 'left',
            weight: 700,
            maxWidth: trackRect.width,
          });
        } else {
          pen.text(lane.label, labelColX + labelColW, barY + barH / 2, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.ink,
            align: 'right',
            weight: 700,
            maxWidth: labelColW,
          });
        }

        const segs = lane.segments || [];
        const sweepCutoff = __pEaseOutCubic(reveal) * timeMax;
        for (const seg of segs) {
          if (seg.start > sweepCutoff + 1e-6) continue;
          const visibleEnd = Math.min(seg.end, sweepCutoff);
          const sx = pxOf(seg.start);
          const ex = pxOf(visibleEnd);
          const fullW = Math.max(3 * u, pxOf(seg.end) - sx);
          const drawW = Math.max(3 * u, ex - sx);
          const st = __pTlKindStyle(pal, seg.kind);

          g.save();
          if (st.dashed) g.setLineDash([8 * u, 6 * u]);
          pen.box(sx, barY + 2 * u, drawW, barH - 4 * u, {
            fill: st.fill,
            stroke: st.stroke,
            radius: Math.min(10 * u, drawW / 2),
            lineWidth: 2.4 * u,
          });
          g.restore();

          if (st.hatch && drawW > 8 * u) {
            __pTlDrawHatch(g, sx + 2 * u, barY + 4 * u, drawW - 4 * u, barH - 8 * u, __pRgba(st.stroke, 0.38), 12 * u, 1.6 * u);
          }

          // 段内文字防溢出：单行能放下则居中绘制；高条可两行折行；窄段自动隐藏绝不溢出。
          if (seg.label) {
            const singleNeeded = __pTlEstPx(seg.label, tickPx) + 14 * u;
            const canTwoLine = barH >= 66 * u && fullW >= 110 * u && fullW >= __pTlEstPx(seg.label, tickPx) * 0.56 + 18 * u;
            const segFrac = (visibleEnd - seg.start) / Math.max(1e-6, seg.end - seg.start);
            if ((fullW >= singleNeeded || canTwoLine) && segFrac > 0.55) {
              g.save();
              g.globalAlpha = reveal * __pClamp((segFrac - 0.55) / 0.35, 0, 1);
              if (fullW >= singleNeeded) {
                const targetSz = fullW >= __pTlEstPx(seg.label, secondaryPx) + 20 * u ? secondaryPx : tickPx;
                pen.text(seg.label, sx + fullW / 2, barY + barH / 2, {
                  size: targetSz,
                  minSize: tickPx,
                  color: st.text,
                  align: 'center',
                  weight: 700,
                  maxWidth: fullW - 14 * u,
                });
              } else {
                const rawLbl = String(seg.label);
                const sepIdx = rawLbl.indexOf(' · ');
                if (sepIdx > 0 && sepIdx < rawLbl.length - 3) {
                  const p1 = rawLbl.slice(0, sepIdx).trim();
                  const p2 = rawLbl.slice(sepIdx + 3).trim();
                  const lh = tickPx * 1.28;
                  pen.text(p1, sx + fullW / 2, barY + barH / 2 - lh * 0.5, {
                    size: tickPx,
                    minSize: tickPx,
                    color: st.text,
                    align: 'center',
                    weight: 700,
                    maxWidth: fullW - 14 * u,
                  });
                  pen.text(p2, sx + fullW / 2, barY + barH / 2 + lh * 0.5, {
                    size: tickPx,
                    minSize: tickPx,
                    color: st.text,
                    align: 'center',
                    weight: 700,
                    maxWidth: fullW - 14 * u,
                  });
                } else {
                  pen.wrappedText(rawLbl, sx + fullW / 2, barY + barH / 2, fullW - 16 * u, barH - 12 * u, {
                    size: tickPx,
                    minSize: tickPx,
                    color: st.text,
                    weight: 700,
                    maxLines: 2,
                  });
                }
              }
              g.restore();
            }
          }
        }
        g.restore();
      }

      cursorY = barY + barH + (idx < groupLanes.length - 1 ? laneGap : 0);
    });
  };

  drawGroup(
    'baseline',
    hasCompare ? compare.baselineLabel : '',
    baseLanes,
    (idx) => laneP[idx],
    pal.warning,
    baselineTotal,
  );
  if (hasCompare) {
    // 组间分隔虚线
    const divY = cursorY + groupGapH / 2;
    pen.line(ganttCard.x + 24 * u, divY, ganttCard.x + ganttCard.width - 24 * u, divY, __pRgba(pal.edge, 0.6), 2 * u, [8 * u, 8 * u]);
    cursorY += groupGapH;
    drawGroup(
      'compare',
      compare.compareLabel,
      cmpLanes,
      () => group1P,
      pal.positive,
      compareTotal,
    );
  }

  // 3. 扫动时间竖线游标（贯穿所有泳道与对比组）。
  if (cursorCfg && cursorP > 0) {
    const cFrom = typeof cursorCfg.from === 'number' ? cursorCfg.from : 0;
    const cTo = typeof cursorCfg.to === 'number' ? cursorCfg.to : rawMax;
    const curVal = __pMix(cFrom, cTo, cursorP);
    const cx = pxOf(curVal);
    pen.line(cx, trackRect.y - 8 * u, cx, trackRect.y + trackRect.height, pal.accent, 3.2 * u);
    pen.dot(cx, trackRect.y - 8 * u, 6.5 * u, pal.accent);
    const headTxt = (cursorCfg.label ? cursorCfg.label + ' ' : '') + __pTlFmt(curVal) + (unitStr ? ' ' + unitStr : '');
    const pillW = Math.min(trackRect.width, Math.max(120 * u, __pTlEstPx(headTxt, tickPx) + 26 * u));
    const pillX = __pClamp(cx - pillW / 2, trackRect.x, trackRect.x + trackRect.width - pillW);
    const pillY = trackRect.y + trackRect.height - 46 * u;
    pen.box(pillX, pillY, pillW, 38 * u, {
      fill: pal.accent,
      stroke: pal.accent,
      radius: 10 * u,
      lineWidth: 2 * u,
    });
    pen.text(headTxt, pillX + pillW / 2, pillY + 19 * u, {
      size: tickPx,
      minSize: tickPx,
      color: pal.bg,
      align: 'center',
      weight: 800,
      maxWidth: pillW - 14 * u,
    });
  }

  // 4. 时间点标注（在 endStepIdx 到达后平滑揭示，支持 1~2 行自动避让零重叠）。
  if (endP > 0 && annotations.length > 0) {
    const annH = Math.round(38 * u);
    const annRowGap = Math.round(8 * u);
    const annYBase = ganttCard.y + cardTopPad + Math.round(4 * u);
    const maxAnnW = Math.min(Math.round(280 * u), Math.floor((trackRect.width - 14 * u) / 2));
    const placed = [];
    annotations.forEach((ann, idx) => {
      const ap = __pClamp((endP - idx * 0.1) / 0.65, 0, 1);
      if (ap <= 0) return;
      const ax = pxOf(ann.at);
      const col = __pTlToneColor(pal, ann.tone || 'accent');
      const estW = Math.min(maxAnnW, Math.max(Math.round(112 * u), __pTlEstPx(ann.label, tickPx) + 26 * u));
      const w = Math.min(estW, trackRect.width);
      const minX = trackRect.x;
      const maxX = trackRect.x + trackRect.width - w;
      let cand = { x: __pClamp(ax - w / 2, minX, maxX), y: annYBase, width: w, height: annH };
      let ok = false;
      for (let row = 0; row < Math.max(1, annRows) && !ok; row++) {
        const y = annYBase + row * (annH + annRowGap);
        const pref = { x: __pClamp(ax - w / 2, minX, maxX), y, width: w, height: annH };
        if (!placed.some((prev) => __pTlCollide(prev, pref, 6 * u))) {
          cand = pref;
          ok = true;
          break;
        }
        const slots = [minX, maxX, minX + (maxX - minX) * 0.33, minX + (maxX - minX) * 0.67];
        for (let k = 0; k < slots.length; k++) {
          const tryBox = { x: __pClamp(slots[k], minX, maxX), y, width: w, height: annH };
          if (!placed.some((prev) => __pTlCollide(prev, tryBox, 6 * u))) {
            cand = tryBox;
            ok = true;
            break;
          }
        }
      }
      placed.push(cand);

      g.save();
      g.globalAlpha = ap;
      pen.line(ax, cand.y + cand.height, ax, trackRect.y + trackRect.height, __pRgba(col, 0.8), 2.4 * u, [6 * u, 5 * u]);
      pen.box(cand.x, cand.y, cand.width, cand.height, {
        fill: pal.panel,
        stroke: col,
        radius: 10 * u,
        lineWidth: 2.2 * u,
      });
      pen.text(ann.label, cand.x + cand.width / 2, cand.y + cand.height / 2, {
        size: tickPx,
        minSize: tickPx,
        color: col,
        align: 'center',
        weight: 700,
        maxWidth: cand.width - 16 * u,
      });
      g.restore();
    });
  }

  // 5. 对比总结卡（右侧或竖屏底部）或单组结论栏（严格在 endStepIdx 到达后揭示，绝不剧透）。
  if (summaryBox) {
    if (endP > 0) {
      g.save();
      g.globalAlpha = endP;
      const isFaster = speedup !== null && speedup >= 1;
      const heroCol = hasCompare ? (isFaster ? pal.positive : pal.warning) : pal.accent;
      pen.highlightStroke(summaryBox.x, summaryBox.y, summaryBox.width, summaryBox.height, heroCol, 20 * u, 3 * u);
      pen.box(summaryBox.x, summaryBox.y, summaryBox.width, summaryBox.height, {
        fill: pal.panel,
        stroke: heroCol,
        radius: 20 * u,
        lineWidth: 2.6 * u,
      });

      if (hasCompare && speedup !== null) {
        const spTitle = compare.speedupLabel || '加速比';
        const spValue = speedup.toFixed(2) + '×';
        const baseStr = __pTlFmt(baselineTotal) + (unitStr ? ' ' + unitStr : '');
        const cmpStr = __pTlFmt(compareTotal) + (unitStr ? ' ' + unitStr : '');

        if (portrait) {
          // 竖屏底部对比卡：左侧加速比大字，右侧基准 vs 对比总时长。
          const leftW = summaryBox.width * 0.42;
          const splitX = summaryBox.x + leftW;
          pen.line(splitX, summaryBox.y + 24 * u, splitX, summaryBox.y + summaryBox.height - 24 * u, pal.edge, 2 * u);
          pen.text(spTitle, summaryBox.x + leftW / 2, summaryBox.y + 52 * u, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.muted,
            align: 'center',
            weight: 700,
            maxWidth: leftW - 28 * u,
          });
          pen.text(spValue, summaryBox.x + leftW / 2, summaryBox.y + 144 * u, {
            size: Math.round(62 * u),
            minSize: Math.round(44 * u),
            color: heroCol,
            align: 'center',
            weight: 800,
            maxWidth: leftW - 24 * u,
          });

          const rx = splitX + 28 * u;
          const rw = summaryBox.x + summaryBox.width - rx - 28 * u;
          pen.text(compare.baselineLabel, rx, summaryBox.y + 46 * u, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.muted,
            align: 'left',
            weight: 600,
            maxWidth: rw * 0.62,
          });
          pen.text(baseStr, rx + rw, summaryBox.y + 46 * u, {
            size: Math.round(40 * u),
            minSize: Math.round(40 * u),
            color: pal.warning,
            align: 'right',
            weight: 800,
            maxWidth: rw * 0.38,
          });
          const maxDur = Math.max(1e-6, baselineTotal, compareTotal);
          pen.box(rx, summaryBox.y + 78 * u, rw, 12 * u, { fill: pal.panelAlt, radius: 6 * u });
          pen.box(rx, summaryBox.y + 78 * u, Math.max(12 * u, rw * (baselineTotal / maxDur)), 12 * u, { fill: pal.warning, radius: 6 * u });

          pen.text(compare.compareLabel, rx, summaryBox.y + 138 * u, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.muted,
            align: 'left',
            weight: 600,
            maxWidth: rw * 0.62,
          });
          pen.text(cmpStr, rx + rw, summaryBox.y + 138 * u, {
            size: Math.round(40 * u),
            minSize: Math.round(40 * u),
            color: heroCol,
            align: 'right',
            weight: 800,
            maxWidth: rw * 0.38,
          });
          pen.box(rx, summaryBox.y + 170 * u, rw, 12 * u, { fill: pal.panelAlt, radius: 6 * u });
          pen.box(rx, summaryBox.y + 170 * u, Math.max(12 * u, rw * (compareTotal / maxDur)), 12 * u, { fill: heroCol, radius: 6 * u });
        } else {
          // 横屏右侧总时长与加速比卡片。
          const px = summaryBox.x + 26 * u;
          const pw = summaryBox.width - 52 * u;
          const heroH = Math.round(184 * u);
          pen.box(px, summaryBox.y + 24 * u, pw, heroH, {
            fill: isFaster ? pal.positiveSoft : pal.warningSoft,
            stroke: heroCol,
            radius: 16 * u,
            lineWidth: 2.2 * u,
          });
          pen.text(spTitle, px + pw / 2, summaryBox.y + 64 * u, {
            size: secondaryPx,
            minSize: tickPx,
            color: pal.ink,
            align: 'center',
            weight: 700,
            maxWidth: pw - 24 * u,
          });
          pen.text(spValue, px + pw / 2, summaryBox.y + 142 * u, {
            size: Math.round(64 * u),
            minSize: Math.round(44 * u),
            color: heroCol,
            align: 'center',
            weight: 800,
            maxWidth: pw - 24 * u,
          });

          const maxDur = Math.max(1e-6, baselineTotal, compareTotal);
          const statTop = summaryBox.y + 24 * u + heroH + 24 * u;
          const statH = Math.round(132 * u);
          const drawStat = (topY, lbl, val, col, ratio) => {
            pen.box(px, topY, pw, statH, { fill: pal.panelAlt, stroke: pal.edge, radius: 14 * u, lineWidth: 1.6 * u });
            pen.text(lbl, px + 18 * u, topY + 34 * u, {
              size: secondaryPx,
              minSize: tickPx,
              color: pal.muted,
              align: 'left',
              weight: 600,
              maxWidth: pw - 36 * u,
            });
            pen.text(val, px + 18 * u, topY + 84 * u, {
              size: Math.round(44 * u),
              minSize: Math.round(40 * u),
              color: col,
              align: 'left',
              weight: 800,
              maxWidth: pw - 36 * u,
            });
            pen.box(px + 18 * u, topY + statH - 18 * u, pw - 36 * u, 8 * u, { fill: pal.panel, radius: 4 * u });
            pen.box(px + 18 * u, topY + statH - 18 * u, Math.max(10 * u, (pw - 36 * u) * ratio), 8 * u, { fill: col, radius: 4 * u });
          };
          drawStat(statTop, compare.baselineLabel, baseStr, pal.warning, baselineTotal / maxDur);
          drawStat(statTop + statH + 18 * u, compare.compareLabel, cmpStr, heroCol, compareTotal / maxDur);

          if (summaryText) {
            const noteTop = statTop + (statH + 18 * u) * 2;
            const noteH = summaryBox.y + summaryBox.height - noteTop - 20 * u;
            if (noteH >= 56 * u) {
              pen.wrappedText(summaryText, px + pw / 2, noteTop + noteH / 2, pw - 12 * u, noteH, {
                size: secondaryPx,
                minSize: tickPx,
                color: pal.ink,
                weight: 600,
                maxLines: 3,
              });
            }
          }
        }
      } else if (summaryText) {
        // 单组模式结论条
        const tagW = portrait ? 124 * u : 138 * u;
        pen.chip('结论', summaryBox.x + 22 * u, summaryBox.y + (summaryBox.height - 46 * u) / 2, tagW, 46 * u, {
          fill: pal.accent,
          stroke: pal.accent,
          color: pal.bg,
          fontSize: tickPx,
          minSize: tickPx,
          radius: 23 * u,
          weight: 800,
        });
        pen.text(summaryText, summaryBox.x + tagW + 42 * u, summaryBox.y + summaryBox.height / 2, {
          size: Math.round((portrait ? 34 : 38) * u),
          minSize: secondaryPx,
          color: pal.ink,
          align: 'left',
          weight: 800,
          maxWidth: summaryBox.width - tagW - 64 * u,
        });
      }
      g.restore();
    } else if (hasCompare) {
      // 结论尚未揭晓前的低饱和占位框，绝不剧透加速比与总时长。
      pen.box(summaryBox.x, summaryBox.y, summaryBox.width, summaryBox.height, {
        fill: __pRgba(pal.panel, 0.55),
        stroke: __pRgba(pal.edge, 0.5),
        radius: 20 * u,
        lineWidth: 1.8 * u,
      });
      pen.text('等待对比统计', summaryBox.x + summaryBox.width / 2, summaryBox.y + summaryBox.height / 2, {
        size: secondaryPx,
        minSize: tickPx,
        color: pal.subtle,
        align: 'center',
        weight: 600,
        maxWidth: summaryBox.width - 36 * u,
      });
    }
  }

  g.restore();
}
`;
