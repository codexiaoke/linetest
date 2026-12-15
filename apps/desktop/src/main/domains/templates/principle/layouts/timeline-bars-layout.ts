/**
 * `principle_timeline_bars` 横竖屏甘特卡、轨道区与泳道段条布局模块。
 */

import type { PrincipleTimelineBarsProps } from '@linetest/contracts';
import {
  clampNum,
  computeNiceAxisTicks,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from '../principle-template-base.js';
import {
  computeTimelineMetrics,
  estimateTimelineTextPx,
  placeTimelineAnnotations,
  type TimelineBarsFontSizes,
  type TimelineBarsLayout,
  type TimelineBarsLayoutProps,
  type TimelineComparisonMetrics,
  type TimelineLaneLayout,
  type TimelineSegmentLayout,
} from './timeline-bars-annotations.js';

export {
  computeTimelineMetrics,
  type TimelineBarsFontSizes,
  type TimelineBarsLayout,
  type TimelineBarsLayoutProps,
  type TimelineComparisonMetrics,
  type TimelineLaneLayout,
  type TimelineSegmentLayout,
};

function resolveSharedTimeAxis(
  props: TimelineBarsLayoutProps,
  metrics: TimelineComparisonMetrics,
  portrait: boolean,
) {
  const candidates = [
    1,
    metrics.baselineTotal,
    metrics.compareTotal ?? 0,
    props.cursor?.to ?? 0,
    ...(props.annotations ?? []).map((ann) => ann.at),
  ];
  const rawMax = Math.max(...candidates);
  const niceAxis = computeNiceAxisTicks(0, props.timeAxis?.max ?? rawMax, portrait ? 4 : 5);
  const timeMax =
    props.timeAxis?.max !== undefined ? Math.max(props.timeAxis.max, rawMax) : niceAxis.max;
  const timeTicks =
    props.timeAxis?.ticks ?? niceAxis.ticks.filter((v) => v >= -1e-6 && v <= timeMax + 1e-6);
  return { timeMax, timeTicks };
}

function buildLandscapeCardHeader(
  ganttCard: PrincipleRect,
  hasHud: boolean,
  hudRatio: number,
  u: number,
) {
  const maxW = hudRatio > 0.29 ? 310 : 340;
  const hudW = hasHud ? Math.round(Math.min(maxW * u, ganttCard.width * hudRatio)) : 0;
  const hudGap = hasHud ? Math.round(16 * u) : 0;
  const hudBox: PrincipleRect | null = hasHud
    ? {
        x: ganttCard.x + Math.round(24 * u),
        y: ganttCard.y + Math.round(14 * u),
        width: hudW,
        height: Math.round(52 * u),
      }
    : null;
  const legendBox: PrincipleRect = {
    x: ganttCard.x + Math.round(24 * u) + hudW + hudGap,
    y: ganttCard.y + Math.round(16 * u),
    width: ganttCard.width - Math.round(48 * u) - hudW - hudGap,
    height: Math.round(48 * u),
  };
  return { hudBox, legendBox };
}

function layoutTimelineCards(
  grid: PrincipleLayoutGrid,
  flags: { readonly hasCompare: boolean; readonly hasSummary: boolean; readonly hasHud: boolean },
) {
  const { main, portrait, unit: u } = grid;
  if (portrait) {
    const gapY = Math.round((flags.hasHud ? 16 : 20) * u);
    const legendBox: PrincipleRect = {
      x: main.x,
      y: main.y,
      width: main.width,
      height: Math.round(60 * u),
    };
    let topCursor = legendBox.y + legendBox.height + gapY;
    let hudBox: PrincipleRect | null = null;
    if (flags.hasHud) {
      hudBox = { x: main.x, y: topCursor, width: main.width, height: Math.round(74 * u) };
      topCursor = hudBox.y + hudBox.height + gapY;
    }
    const sumH = flags.hasCompare
      ? Math.round(218 * u)
      : flags.hasSummary
        ? Math.round(112 * u)
        : 0;
    const summaryBox: PrincipleRect | null =
      flags.hasCompare || flags.hasSummary
        ? { x: main.x, y: main.y + main.height - sumH, width: main.width, height: sumH }
        : null;
    const cardBottom = summaryBox ? summaryBox.y - gapY : main.y + main.height;
    const ganttCard: PrincipleRect = {
      x: main.x,
      y: topCursor,
      width: main.width,
      height: Math.max(240 * u, cardBottom - topCursor),
    };
    return { ganttCard, legendBox, hudBox, summaryBox };
  }
  if (flags.hasCompare) {
    const sideGap = Math.round(28 * u);
    const sideW = Math.round(main.width * 0.255);
    const ganttCard: PrincipleRect = {
      x: main.x,
      y: main.y,
      width: main.width - sideW - sideGap,
      height: main.height,
    };
    const summaryBox: PrincipleRect = {
      x: ganttCard.x + ganttCard.width + sideGap,
      y: main.y,
      width: sideW,
      height: main.height,
    };
    return { ganttCard, summaryBox, ...buildLandscapeCardHeader(ganttCard, flags.hasHud, 0.3, u) };
  }
  const sumGap = flags.hasSummary ? Math.round(22 * u) : 0;
  const sumH = flags.hasSummary ? Math.round(98 * u) : 0;
  const summaryBox: PrincipleRect | null = flags.hasSummary
    ? { x: main.x, y: main.y + main.height - sumH, width: main.width, height: sumH }
    : null;
  const ganttCard: PrincipleRect = {
    x: main.x,
    y: main.y,
    width: main.width,
    height: main.height - sumH - sumGap,
  };
  return { ganttCard, summaryBox, ...buildLandscapeCardHeader(ganttCard, flags.hasHud, 0.28, u) };
}

function buildLaneSegments(
  segments: PrincipleTimelineBarsProps['lanes'][number]['segments'],
  barY: number,
  barH: number,
  config: {
    readonly unit: number;
    readonly tickPx: number;
    readonly pxOf: (val: number) => number;
  },
): TimelineSegmentLayout[] {
  const { unit: u, tickPx, pxOf } = config;
  return segments.map((seg) => {
    const sx = pxOf(seg.start);
    const sw = Math.max(3 * u, pxOf(seg.end) - sx);
    const estW = seg.label ? estimateTimelineTextPx(seg.label, tickPx) : Infinity;
    const singleFit = sw >= estW + 14 * u;
    const twoLineFit = barH >= 66 * u && sw >= 110 * u && sw >= estW * 0.56 + 18 * u;
    return {
      rect: { x: sx, y: barY, width: sw, height: barH },
      labelMode: seg.label && (singleFit || twoLineFit) ? 'inside' : 'hidden',
      kind: seg.kind,
    };
  });
}

function computeLaneSpacing(
  baselineCount: number,
  compareCount: number,
  trackH: number,
  metrics: { readonly portrait: boolean; readonly hasCompare: boolean; readonly unit: number },
) {
  const { portrait, hasCompare, unit: u } = metrics;
  const total = baselineCount + compareCount;
  const compact = portrait && total >= 5;
  const groupHeaderH = hasCompare ? Math.round((compact ? 32 : 40) * u) : 0;
  const groupGapH = hasCompare ? Math.round((compact ? 18 : 28) * u) : 0;
  const laneGap = Math.round((compact ? 8 : total >= 5 ? 12 : 18) * u);
  const labelAboveH = portrait ? Math.round((compact ? 28 : 34) * u) : 0;
  const labelAboveGap = portrait ? Math.round((compact ? 4 : 6) * u) : 0;
  const fixedOverhead =
    (hasCompare ? groupHeaderH * 2 + groupGapH : 0) +
    Math.max(0, baselineCount - 1) * laneGap +
    Math.max(0, compareCount - 1) * laneGap +
    total * (labelAboveH + labelAboveGap);
  const availForBars = Math.max(total * 20 * u, trackH - fixedOverhead);
  const maxBarH = Math.round((portrait ? 120 : hasCompare ? 84 : 96) * u);
  const barH = Math.min(maxBarH, Math.max(20 * u, availForBars / Math.max(1, total)));
  return {
    groupHeaderH,
    groupGapH,
    laneGap,
    labelAboveH,
    labelAboveGap,
    barH,
    totalUsedH: fixedOverhead + total * barH,
  };
}

function layoutTimelineLanes(
  props: TimelineBarsLayoutProps,
  ganttCard: PrincipleRect,
  trackRect: PrincipleRect,
  config: {
    readonly portrait: boolean;
    readonly unit: number;
    readonly tickPx: number;
    readonly pxOf: (val: number) => number;
  },
): TimelineLaneLayout[] {
  const { portrait, unit: u } = config;
  const baselineLanes = props.lanes;
  const compareLanes = props.compare?.lanes ?? [];
  const hasCompare = Boolean(props.compare);
  const sp = computeLaneSpacing(baselineLanes.length, compareLanes.length, trackRect.height, {
    portrait,
    hasCompare,
    unit: u,
  });

  let cursorY = trackRect.y + Math.max(0, (trackRect.height - sp.totalUsedH) / 2);
  const labelColX = ganttCard.x + Math.round(24 * u);
  const labelColW = Math.max(80 * u, trackRect.x - labelColX - Math.round(18 * u));
  const laneLayouts: TimelineLaneLayout[] = [];

  const pushGroup = (
    group: 'baseline' | 'compare',
    groupLanes: readonly PrincipleTimelineBarsProps['lanes'][number][],
  ) => {
    if (hasCompare) cursorY += sp.groupHeaderH;
    groupLanes.forEach((lane, idx) => {
      const labelBox: PrincipleRect = portrait
        ? { x: trackRect.x, y: cursorY, width: trackRect.width, height: sp.labelAboveH }
        : { x: labelColX, y: cursorY, width: labelColW, height: sp.barH };
      const barY = portrait ? cursorY + sp.labelAboveH + sp.labelAboveGap : cursorY;
      laneLayouts.push({
        group,
        labelBox,
        trackBox: { x: trackRect.x, y: barY, width: trackRect.width, height: sp.barH },
        segments: buildLaneSegments(lane.segments, barY, sp.barH, config),
      });
      cursorY = barY + sp.barH + (idx < groupLanes.length - 1 ? sp.laneGap : 0);
    });
  };

  pushGroup('baseline', baselineLanes);
  if (hasCompare) {
    cursorY += sp.groupGapH;
    pushGroup('compare', compareLanes);
  }
  return laneLayouts;
}

function isElapsedHudEnabled(elapsedHud: PrincipleTimelineBarsProps['elapsedHud']): boolean {
  if (elapsedHud === true) return true;
  return typeof elapsedHud === 'object' && elapsedHud !== null && elapsedHud.show !== false;
}

function computeTrackArea(
  ganttCard: PrincipleRect,
  params: {
    readonly portrait: boolean;
    readonly totalLaneCount: number;
    readonly annCount: number;
    readonly unit: number;
  },
) {
  const { portrait, totalLaneCount, annCount, unit: u } = params;
  const annRows = annCount === 0 ? 0 : annCount > 2 || (portrait && annCount > 1) ? 2 : 1;
  const annRailH = annRows === 0 ? 0 : Math.round((annRows === 2 ? 92 : 50) * u);
  const axisFooterH = Math.round((portrait && totalLaneCount >= 5 ? 74 : 86) * u);
  const cardTopPad = portrait ? Math.round(16 * u) : Math.round(74 * u);
  const trackX = portrait ? ganttCard.x + Math.round(28 * u) : ganttCard.x + Math.round(236 * u);
  const trackW = Math.max(160 * u, ganttCard.x + ganttCard.width - Math.round(30 * u) - trackX);
  const trackTop = ganttCard.y + cardTopPad + annRailH;
  const trackRect: PrincipleRect = {
    x: trackX,
    y: trackTop,
    width: trackW,
    height: Math.max(120 * u, ganttCard.y + ganttCard.height - axisFooterH - trackTop),
  };
  return { trackRect, annRows, cardTopPad };
}

/** 计算 `principle_timeline_bars` 横竖屏下全部泳道、段条、计时 HUD、标注与对比汇总的包围盒。 */
export function buildTimelineBarsLayout(
  grid: PrincipleLayoutGrid,
  props: TimelineBarsLayoutProps,
): TimelineBarsLayout {
  const { portrait, unit: u } = grid;
  const metrics = computeTimelineMetrics(props);
  const { timeMax, timeTicks } = resolveSharedTimeAxis(props, metrics, portrait);
  const fontSizes: TimelineBarsFontSizes = {
    titlePx: Math.round((portrait ? 46 : 48) * u),
    primaryValuePx: Math.round((portrait ? 48 : 54) * u),
    secondaryPx: Math.round(28 * u),
    tickPx: Math.round(24 * u),
  };

  const hasCompare = Boolean(props.compare);
  const { ganttCard, legendBox, hudBox, summaryBox } = layoutTimelineCards(grid, {
    hasCompare,
    hasSummary: Boolean(props.summary),
    hasHud: isElapsedHudEnabled(props.elapsedHud),
  });
  const { trackRect, annRows, cardTopPad } = computeTrackArea(ganttCard, {
    portrait,
    totalLaneCount: props.lanes.length + (props.compare?.lanes.length ?? 0),
    annCount: props.annotations?.length ?? 0,
    unit: u,
  });

  const pxOf = (val: number) => trackRect.x + clampNum(val / timeMax, 0, 1) * trackRect.width;
  const lanes = layoutTimelineLanes(props, ganttCard, trackRect, {
    portrait,
    unit: u,
    tickPx: fontSizes.tickPx,
    pxOf,
  });
  const annotationBoxes = placeTimelineAnnotations(props.annotations, trackRect, {
    annRows,
    annYBase: ganttCard.y + cardTopPad + Math.round(4 * u),
    tickPx: fontSizes.tickPx,
    unit: u,
    pxOf,
  });
  const scale = trackRect.width / timeMax;

  return {
    grid,
    header: grid.header,
    ganttCard,
    legendBox,
    hudBox,
    trackRect,
    lanes,
    annotationBoxes,
    summaryBox,
    timeMax,
    timeTicks,
    baselineScalePxPerUnit: scale,
    compareScalePxPerUnit: hasCompare ? scale : null,
    metrics,
    fontSizes,
  };
}
