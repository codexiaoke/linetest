/**
 * `principle_timeline_bars` 类型、对比指标与时间点标注防重叠排布辅助模块。
 */

import type { PrincipleTimelineBarsProps, PrincipleTimelineSegmentKind } from '@linetest/contracts';
import {
  clampNum,
  principleRectsOverlap,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from '../principle-types.js';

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
  readonly hudBox: PrincipleRect | null;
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

export type TimelineBarsLayoutProps = Pick<
  PrincipleTimelineBarsProps,
  'lanes' | 'timeAxis' | 'compare' | 'cursor' | 'elapsedHud' | 'annotations' | 'summary'
>;

/** 估算甘特段内标签与时间标注文本像素宽。 */
export function estimateTimelineTextPx(text: string, fontPx: number): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.32;
    else em += 0.58;
  }
  return Math.max(fontPx * 1.1, em * fontPx);
}

/** 确定性计算基准组总时长、对比组总时长与加速比。 */
export function computeTimelineMetrics(
  props: Pick<PrincipleTimelineBarsProps, 'lanes' | 'compare'>,
): TimelineComparisonMetrics {
  const maxLaneEnd = (lanes: readonly PrincipleTimelineBarsProps['lanes'][number][]): number => {
    let total = 0;
    for (const lane of lanes) {
      for (const seg of lane.segments) {
        if (seg.end > total) total = seg.end;
      }
    }
    return total;
  };
  const baselineTotal = maxLaneEnd(props.lanes);
  if (!props.compare) return { baselineTotal, compareTotal: null, speedup: null };
  const compareTotal = maxLaneEnd(props.compare.lanes);
  return {
    baselineTotal,
    compareTotal,
    speedup: compareTotal > 0 ? baselineTotal / compareTotal : null,
  };
}

function pickAnnotationBox(
  placedBoxes: readonly PrincipleRect[],
  params: {
    readonly ax: number;
    readonly w: number;
    readonly minX: number;
    readonly maxX: number;
    readonly annRows: number;
    readonly annYBase: number;
    readonly annH: number;
    readonly annRowGap: number;
    readonly unit: number;
  },
): PrincipleRect {
  const { ax, w, minX, maxX, annRows, annYBase, annH, annRowGap, unit: u } = params;
  const fallback: PrincipleRect = {
    x: clampNum(ax - w / 2, minX, maxX),
    y: annYBase,
    width: w,
    height: annH,
  };
  for (let row = 0; row < Math.max(1, annRows); row++) {
    const y = annYBase + row * (annH + annRowGap);
    const preferred: PrincipleRect = {
      x: clampNum(ax - w / 2, minX, maxX),
      y,
      width: w,
      height: annH,
    };
    if (!placedBoxes.some((prev) => principleRectsOverlap(prev, preferred, 6 * u))) {
      return preferred;
    }
    const slots = [minX, maxX, minX + (maxX - minX) * 0.33, minX + (maxX - minX) * 0.67];
    const hit = slots
      .map((sx): PrincipleRect => ({ x: clampNum(sx, minX, maxX), y, width: w, height: annH }))
      .find((tryBox) => !placedBoxes.some((prev) => principleRectsOverlap(prev, tryBox, 6 * u)));
    if (hit) return hit;
  }
  return fallback;
}

/** 计算时间点标注标签位置（位于 trackRect 上方专用 1~2 行轨道，零重叠、严禁出界）。 */
export function placeTimelineAnnotations(
  annotations: PrincipleTimelineBarsProps['annotations'],
  trackRect: PrincipleRect,
  params: {
    readonly annRows: number;
    readonly annYBase: number;
    readonly tickPx: number;
    readonly unit: number;
    readonly pxOf: (val: number) => number;
  },
): PrincipleRect[] {
  const { annRows, annYBase, tickPx, unit: u, pxOf } = params;
  const annotationBoxes: PrincipleRect[] = [];
  const annH = Math.round(38 * u);
  const annRowGap = Math.round(8 * u);
  const maxAnnW = Math.min(Math.round(280 * u), Math.floor((trackRect.width - 14 * u) / 2));
  for (const ann of annotations ?? []) {
    const estW = Math.min(
      maxAnnW,
      Math.max(Math.round(112 * u), estimateTimelineTextPx(ann.label, tickPx) + 26 * u),
    );
    const w = Math.min(estW, trackRect.width);
    annotationBoxes.push(
      pickAnnotationBox(annotationBoxes, {
        ax: pxOf(ann.at),
        w,
        minX: trackRect.x,
        maxX: trackRect.x + trackRect.width - w,
        annRows,
        annYBase,
        annH,
        annRowGap,
        unit: u,
      }),
    );
  }
  return annotationBoxes;
}
