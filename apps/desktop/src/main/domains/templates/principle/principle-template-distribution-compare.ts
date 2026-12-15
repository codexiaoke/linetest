import type { PrincipleDistributionCompareProps } from '@linetest/contracts';
import { computePrincipleLayout } from './principle-template-base.js';
import {
  buildDistributionCompareLayout,
  type BarItemLayout,
  type DistributionCompareLayout,
  type DistributionLayoutProps,
  type StackedSegmentLayout,
} from './layouts/distribution-compare-charts.js';
import distributionCompareSource from './sources/distribution-compare.tpl.js?raw';

export type { BarItemLayout, DistributionCompareLayout, StackedSegmentLayout };

/** 正残差分布确定性计算结果：`rawDiff = a − b`，`positive = max(0, a − b)`，`normalized = positive / sum(positive)`。 */
export interface DistributionResidualResult {
  readonly rawDiff: readonly number[];
  readonly positive: readonly number[];
  readonly positiveSum: number;
  readonly normalized: readonly number[];
  readonly percentIntegers: readonly number[];
}

/**
 * 从分布标签中提取数学短符号（如「大模型 p(x)」→ `p`、「草稿 q」→ `q`、「分布 π(x)」→ `π`），
 * 提取不到时原样回退为标签本身，供残差面板公式与底注使用而不再硬编码 `a` / `b`。
 */
export function extractDistributionSymbol(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return 'a';
  const match =
    /(?:^|[\s\u4e00-\u9fff（(【[：:])([A-Za-z\u0391-\u03c9](?:_[A-Za-z0-9]+)?)(?:\s*\([A-Za-z0-9,\s]+\))?(?=$|[\s\u4e00-\u9fff）)】\]，。])/.exec(
      trimmed,
    );
  const sym = match?.[1];
  return sym ?? trimmed;
}

/** 为两条对比分布推导用于残差公式与底注的符号对；若提取后重名而原标签不同，则回退为原标签。 */
export function resolveDistributionSymbols(
  labelA: string,
  labelB: string,
): readonly [string, string] {
  const symA = extractDistributionSymbol(labelA);
  const symB = extractDistributionSymbol(labelB);
  if (symA === symB && labelA.trim() !== labelB.trim()) {
    return [labelA.trim(), labelB.trim()];
  }
  return [symA, symB];
}

/**
 * 确定性计算两条概率分布的正残差与归一化结果：`norm(max(0, a − b))`。
 * 当两分布完全一致（正残差和为 0）时，返回全 0 数组且绝不产生 NaN。
 */
export function computeNormalizedResidual(
  a: readonly number[],
  b: readonly number[],
): DistributionResidualResult {
  const n = Math.min(a.length, b.length);
  const rawDiff: number[] = [];
  const positive: number[] = [];
  let positiveSum = 0;
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    rawDiff.push(d);
    const pos = d > 0 ? d : 0;
    positive.push(pos);
    positiveSum += pos;
  }
  const normalized: number[] = [];
  const percentIntegers: number[] = [];
  for (let i = 0; i < n; i++) {
    const norm = positiveSum > 1e-9 ? (positive[i] ?? 0) / positiveSum : 0;
    normalized.push(norm);
    percentIntegers.push(Math.round(norm * 100));
  }
  return { rawDiff, positive, positiveSum, normalized, percentIntegers };
}

/** 返回 `principle_distribution_compare` 的规范节拍步数。 */
export function distributionCompareStepCount(
  props: Pick<PrincipleDistributionCompareProps, 'series' | 'highlight' | 'residual'>,
): number {
  const seriesSteps = Math.max(1, props.series.length);
  const highlightStep = props.highlight ? 1 : 0;
  const residualSteps = props.residual?.show ? 2 : 0;
  return seriesSteps + highlightStep + residualSteps;
}

/** 计算 `principle_distribution_compare` 横竖屏下所有关键元素的包围盒。 */
export function computeDistributionCompareLayout(
  width: number,
  height: number,
  props: DistributionLayoutProps,
): DistributionCompareLayout {
  return buildDistributionCompareLayout(computePrincipleLayout(width, height), props);
}

/** `principle_distribution_compare` 默认演示参数（用于元素库一键插入与离线自检，严格通过 Zod 校验）。 */
export const DISTRIBUTION_COMPARE_DEFAULT_PROPS: PrincipleDistributionCompareProps = {
  title: '目标与草稿分布对比及正残差重采样',
  categories: ['晴', '阴', '雨', '雪'],
  series: [
    { label: '大模型 p(x)', values: [0.3, 0.5, 0.15, 0.05] },
    { label: '草稿模型 q(x)', values: [0.6, 0.2, 0.15, 0.05] },
  ],
  mode: 'stacked',
  residual: {
    label: '正残差重采样',
    show: true,
  },
  highlight: {
    category: '晴',
    note: '草稿高估 2 倍，按 p/q = 50% 概率接受，被拒后从正残差补采',
  },
};

/** `principle_distribution_compare` 的 Canvas 2D 模板主体源码（拼接在 `PRINCIPLE_SHARED_PRELUDE` 之后）。 */
export const DISTRIBUTION_COMPARE_TEMPLATE_BODY = distributionCompareSource;
