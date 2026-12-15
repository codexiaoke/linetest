import type { PrincipleParamSweepProps } from '@linetest/contracts';
import { computeNiceAxisTicks, computePrincipleLayout } from './principle-template-base.js';
import {
  buildParamSweepLayout,
  interpolateSweepY,
  type ParamSweepFontSizes,
  type ParamSweepLayout,
  type ParamSweepLayoutProps,
} from './layouts/param-sweep-layout.js';
import paramSweepSource from './sources/param-sweep.tpl.js?raw';

export { computeNiceAxisTicks, interpolateSweepY, type ParamSweepFontSizes, type ParamSweepLayout };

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
  props: ParamSweepLayoutProps,
): ParamSweepLayout {
  return buildParamSweepLayout(computePrincipleLayout(width, height), props);
}

/** `principle_param_sweep` 的 Canvas 2D 纯帧渲染主体源码（拼接在 `PRINCIPLE_SHARED_PRELUDE` 之后）。 */
export const PRINCIPLE_PARAM_SWEEP_BODY = paramSweepSource;
