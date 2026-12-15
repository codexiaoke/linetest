/**
 * `principle_param_sweep` 线性插值与区间带/关键点标注防重叠排布辅助模块。
 */

import type { PrincipleParamSweepProps } from '@linetest/contracts';
import { clampNum, principleRectsOverlap, type PrincipleRect } from '../principle-types.js';

export type ParamSweepLayoutProps = Pick<
  PrincipleParamSweepProps,
  'xAxis' | 'yAxis' | 'series' | 'marker' | 'formula' | 'annotations'
>;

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
      return dx <= 1e-12 ? p1[1] : p0[1] + ((p1[1] - p0[1]) * (x - p0[0])) / dx;
    }
  }
  return last[1];
}

/** 计算区间带标签位置（严格在 plotRect 内且彼此错峰不重叠）。 */
export function placeSweepBandLabels(
  bands: NonNullable<PrincipleParamSweepProps['annotations']>['bands'],
  plotRect: PrincipleRect,
  pxOf: (xv: number) => number,
  metrics: { readonly tickPx: number; readonly unit: number },
): PrincipleRect[] {
  const { tickPx, unit: u } = metrics;
  const out: PrincipleRect[] = [];
  const bandH = Math.round(40 * u);
  const bandPad = Math.round(8 * u);
  for (const band of bands ?? []) {
    const center = (pxOf(band.from) + pxOf(band.to)) / 2;
    const estW = Math.min(
      Math.round(280 * u),
      Math.max(Math.round(124 * u), estimateLabelWidthPx(band.label, tickPx) + 28 * u),
    );
    const clampedW = Math.min(estW, plotRect.width - bandPad * 2);
    const x = clampNum(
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
        !out.some((prev) => principleRectsOverlap(prev, cand, 4 * u))
      ) {
        chosen = cand;
        break;
      }
    }
    out.push(chosen);
  }
  return out;
}

function buildPointCandidates(
  target: { readonly tx: number; readonly ty: number; readonly w: number; readonly ptH: number },
  bounds: {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  },
  u: number,
): PrincipleRect[] {
  const { tx, ty, w, ptH } = target;
  const { minX, maxX, minY, maxY } = bounds;
  const candidates: PrincipleRect[] = [
    {
      x: clampNum(tx - w / 2, minX, maxX),
      y: clampNum(ty - ptH - 22 * u, minY, maxY),
      width: w,
      height: ptH,
    },
    {
      x: clampNum(tx - w / 2, minX, maxX),
      y: clampNum(ty + 22 * u, minY, maxY),
      width: w,
      height: ptH,
    },
    {
      x: clampNum(tx + 24 * u, minX, maxX),
      y: clampNum(ty - ptH / 2, minY, maxY),
      width: w,
      height: ptH,
    },
    {
      x: clampNum(tx - w - 24 * u, minX, maxX),
      y: clampNum(ty - ptH / 2, minY, maxY),
      width: w,
      height: ptH,
    },
    {
      x: clampNum(tx - w / 2, minX, maxX),
      y: clampNum(ty - ptH * 2 - 34 * u, minY, maxY),
      width: w,
      height: ptH,
    },
    {
      x: clampNum(tx - w / 2, minX, maxX),
      y: clampNum(ty + ptH + 34 * u, minY, maxY),
      width: w,
      height: ptH,
    },
  ];
  for (let gy = 0; gy < 5; gy++) {
    for (let gx = 0; gx < 3; gx++) {
      candidates.push({
        x: minX + ((maxX - minX) * gx) / 2,
        y: minY + ((maxY - minY) * gy) / 4,
        width: w,
        height: ptH,
      });
    }
  }
  return candidates;
}

/** 计算关键点标注气泡位置（自动避让区间带标签与其它点标注，严禁越界与重叠）。 */
export function placeSweepPointLabels(
  props: ParamSweepLayoutProps,
  plotRect: PrincipleRect,
  coords: {
    readonly pxOf: (xv: number) => number;
    readonly pyOf: (yv: number) => number;
    readonly yMid: number;
  },
  context: {
    readonly portrait: boolean;
    readonly secondaryPx: number;
    readonly unit: number;
    readonly initialObstacles: readonly PrincipleRect[];
  },
): PrincipleRect[] {
  const { portrait, secondaryPx, unit: u } = context;
  const out: PrincipleRect[] = [];
  const obstacles: PrincipleRect[] = [...context.initialObstacles];
  const ptH = Math.round(48 * u);
  const ptPad = Math.round(10 * u);

  for (const ann of props.annotations?.points ?? []) {
    const sIdx = clampNum(ann.seriesIndex ?? 0, 0, props.series.length - 1);
    const targetSeries = props.series[sIdx];
    const yVal =
      ann.y !== undefined
        ? ann.y
        : targetSeries
          ? interpolateSweepY(targetSeries.points, ann.x)
          : coords.yMid;
    const tx = coords.pxOf(ann.x);
    const ty = coords.pyOf(yVal);
    const estW = Math.min(
      Math.round((portrait ? 290 : 310) * u),
      Math.max(Math.round(140 * u), estimateLabelWidthPx(ann.label, secondaryPx) + 32 * u),
    );
    const w = Math.min(estW, plotRect.width - ptPad * 2);
    const bounds = {
      minX: plotRect.x + ptPad,
      maxX: plotRect.x + plotRect.width - w - ptPad,
      minY: plotRect.y + ptPad,
      maxY: plotRect.y + plotRect.height - ptH - ptPad,
    };
    const candidates = buildPointCandidates({ tx, ty, w, ptH }, bounds, u);
    const dotBox: PrincipleRect = { x: tx - 14 * u, y: ty - 14 * u, width: 28 * u, height: 28 * u };
    const picked = candidates.find(
      (cand) =>
        !principleRectsOverlap(dotBox, cand, 4 * u) &&
        !obstacles.some((ob) => principleRectsOverlap(ob, cand, 6 * u)),
    ) ??
      candidates[0] ?? { x: bounds.minX, y: bounds.minY, width: w, height: ptH };
    out.push(picked);
    obstacles.push(picked);
  }
  return out;
}
