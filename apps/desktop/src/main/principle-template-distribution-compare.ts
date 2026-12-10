import type {
  PrincipleDistributionCompareProps,
  PrincipleDistributionMode,
} from '@linetest/contracts';
import {
  computePrincipleLayout,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from './principle-template-base.js';

/** 正残差分布确定性计算结果：`rawDiff = a − b`，`positive = max(0, a − b)`，`normalized = positive / sum(positive)`。 */
export interface DistributionResidualResult {
  readonly rawDiff: readonly number[];
  readonly positive: readonly number[];
  readonly positiveSum: number;
  readonly normalized: readonly number[];
  readonly percentIntegers: readonly number[];
}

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

function estimateLabelWidthPx(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.34;
    else em += 0.62;
  }
  return em * fontSize;
}

/**
 * 在有限水平区间 `[minX, maxX]` 内对多个外侧标注做贪心防重叠排布，
 * 保证任意两个外侧标签不互相压字且不越出边界。
 */
function spreadHorizontalBoxes(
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
    if (prev && x < prev.x + prev.width + effGap) {
      x = prev.x + prev.width + effGap;
    }
    placed.push({ index: item.index, x, width: w });
  }

  // 若右侧溢出则从右向左回推，同时维持最小间距。
  const last = placed[placed.length - 1];
  if (last && last.x + last.width > maxX) {
    let cursorRight = maxX;
    for (let i = placed.length - 1; i >= 0; i--) {
      const cur = placed[i];
      if (!cur) continue;
      const newX = Math.min(cur.x, cursorRight - cur.width);
      cur.x = Math.max(minX, newX);
      cursorRight = cur.x - effGap;
    }
  }

  const out = new Map<number, { readonly x: number; readonly width: number }>();
  for (const p of placed) out.set(p.index, { x: p.x, width: p.width });
  return out;
}

/**
 * 计算 `principle_distribution_compare` 横竖屏下所有关键元素的包围盒。
 *
 * 布局不变量：
 * 1. 所有面板、柱体、堆叠段、外侧数值标签、高亮卡与残差区均严格位于 `grid.safe` 内；
 * 2. 柱高/段宽与概率数值严格成正比，绝不因视觉压缩扭曲比例；
 * 3. 数值标签绝不压在窄柱或窄段内：柱状图标签统一放柱外侧，堆叠条窄段自动引线外置并防碰撞；
 * 4. 竖屏 9:16 下 `bars` 自动切为纵向堆叠的横向对比条，充满 `main` 纵向空间；
 * 5. 按 1080p 短边折算字号下限：主数值/标题 ≥ 40px，次要说明 ≥ 28px，刻度文字 ≥ 24px。
 */
export function computeDistributionCompareLayout(
  width: number,
  height: number,
  props: Pick<
    PrincipleDistributionCompareProps,
    'categories' | 'series' | 'mode' | 'residual' | 'highlight'
  >,
): DistributionCompareLayout {
  const grid = computePrincipleLayout(width, height);
  const { main, portrait, unit } = grid;
  const mode: PrincipleDistributionMode = props.mode ?? 'bars';
  const showResidual = Boolean(props.residual?.show && props.series.length >= 2);
  const hasHighlight = Boolean(props.highlight);
  const catCount = Math.max(2, props.categories.length);
  const seriesCount = Math.max(1, props.series.length);

  const primaryFontPx = Math.round(Math.max(40 * unit, (portrait ? 44 : 46) * unit));
  const secondaryFontPx = Math.round(Math.max(28 * unit, (portrait ? 29 : 30) * unit));
  const axisFontPx = Math.round(Math.max(24 * unit, 25 * unit));

  let compareBox: PrincipleRect;
  let highlightBox: PrincipleRect | null = null;
  let residualBox: PrincipleRect | null = null;

  if (portrait) {
    // 竖屏 9:16：纵向依次排布对比图、可选高亮条与可选残差区，完整铺满 main 高度。
    const gapY = Math.round(22 * unit);
    if (showResidual && hasHighlight) {
      const hlH = Math.round(156 * unit);
      const cmpH = Math.round((main.height - hlH - gapY * 2) * 0.54);
      const resH = Math.max(240 * unit, main.height - cmpH - hlH - gapY * 2);
      compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
      highlightBox = {
        x: main.x,
        y: compareBox.y + compareBox.height + gapY,
        width: main.width,
        height: hlH,
      };
      residualBox = {
        x: main.x,
        y: highlightBox.y + highlightBox.height + gapY,
        width: main.width,
        height: resH,
      };
    } else if (showResidual) {
      const cmpH = Math.round((main.height - gapY) * 0.53);
      const resH = main.height - cmpH - gapY;
      compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
      residualBox = {
        x: main.x,
        y: compareBox.y + compareBox.height + gapY,
        width: main.width,
        height: resH,
      };
    } else if (hasHighlight) {
      const hlH = Math.round(224 * unit);
      const cmpH = main.height - hlH - gapY;
      compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
      highlightBox = {
        x: main.x,
        y: compareBox.y + compareBox.height + gapY,
        width: main.width,
        height: hlH,
      };
    } else {
      compareBox = { ...main };
    }
  } else {
    // 横屏 16:9：有残差时左对比右残差；仅有高亮时左对比右高亮；否则对比图铺满主区域。
    const gapX = Math.round(28 * unit);
    if (showResidual) {
      const leftW = Math.round((main.width - gapX) * 0.56);
      const rightW = main.width - leftW - gapX;
      if (hasHighlight) {
        const hlH = Math.round(132 * unit);
        const gapY = Math.round(20 * unit);
        compareBox = { x: main.x, y: main.y, width: leftW, height: main.height - hlH - gapY };
        highlightBox = {
          x: main.x,
          y: compareBox.y + compareBox.height + gapY,
          width: leftW,
          height: hlH,
        };
      } else {
        compareBox = { x: main.x, y: main.y, width: leftW, height: main.height };
      }
      residualBox = { x: main.x + leftW + gapX, y: main.y, width: rightW, height: main.height };
    } else if (hasHighlight) {
      const leftW = Math.round((main.width - gapX) * 0.65);
      const rightW = main.width - leftW - gapX;
      compareBox = { x: main.x, y: main.y, width: leftW, height: main.height };
      highlightBox = { x: main.x + leftW + gapX, y: main.y, width: rightW, height: main.height };
    } else {
      compareBox = { ...main };
    }
  }

  // 计算对比图内部几何：竖屏 bars 自动改为横向条，充满纵向空间。
  const horizontalBars = mode === 'bars' && portrait;
  const padX = Math.round(26 * unit);
  const padY = Math.round(22 * unit);
  const legendH = Math.round((mode === 'stacked' && catCount > 4 ? 74 : 46) * unit);

  const barItems: BarItemLayout[] = [];
  const stackedRows: StackedSegmentLayout[][] = [];
  let plotBox: PrincipleRect;

  if (mode === 'stacked') {
    const innerTop = compareBox.y + padY + legendH + Math.round(14 * unit);
    const innerH = Math.max(120 * unit, compareBox.y + compareBox.height - padY - innerTop);
    plotBox = {
      x: compareBox.x + padX,
      y: innerTop,
      width: compareBox.width - padX * 2,
      height: innerH,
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

    for (let s = 0; s < seriesCount; s++) {
      const ser = props.series[s];
      const vals = ser?.values ?? [];
      const sum = vals.reduce((acc, v) => acc + v, 0) || 1;
      const slotTop = plotBox.y + s * (rowSlotH + rowGap);
      const barY =
        slotTop + labelHeadH + Math.max(0, (rowSlotH - labelHeadH - calloutFootH - barH) / 2);

      const segEntries: {
        catIdx: number;
        val: number;
        rect: PrincipleRect;
        inside: boolean;
        labelText: string;
        labelW: number;
      }[] = [];

      let cursorX = plotBox.x;
      for (let c = 0; c < catCount; c++) {
        const val = vals[c] ?? 0;
        const frac = Math.max(0, val / sum);
        const segW =
          c === catCount - 1
            ? Math.max(0, plotBox.x + plotBox.width - cursorX)
            : plotBox.width * frac;
        const pct = Math.round(val * 100);
        const catName = props.categories[c] ?? '';
        const fullText = `${catName} ${pct}%`;
        const shortText = `${pct}%`;
        const fullW = estimateLabelWidthPx(fullText, segLabelFs);
        const shortW = estimateLabelWidthPx(shortText, axisFontPx);
        const rect: PrincipleRect = { x: cursorX, y: barY, width: segW, height: barH };
        if (segW >= fullW + 18 * unit) {
          segEntries.push({
            catIdx: c,
            val,
            rect,
            inside: true,
            labelText: fullText,
            labelW: fullW,
          });
        } else if (segW >= shortW + 16 * unit) {
          segEntries.push({
            catIdx: c,
            val,
            rect,
            inside: true,
            labelText: shortText,
            labelW: shortW,
          });
        } else {
          segEntries.push({
            catIdx: c,
            val,
            rect,
            inside: false,
            labelText: fullText,
            labelW: Math.min(
              plotBox.width * 0.42,
              estimateLabelWidthPx(fullText, axisFontPx) + 12 * unit,
            ),
          });
        }
        cursorX += segW;
      }

      const outsideRequests = segEntries
        .filter((e) => !e.inside)
        .map((e) => ({
          index: e.catIdx,
          cx: e.rect.x + e.rect.width / 2,
          width: e.labelW,
        }));
      const placedOutside = spreadHorizontalBoxes(
        outsideRequests,
        plotBox.x,
        plotBox.x + plotBox.width,
        Math.round(10 * unit),
      );

      const rowSegments: StackedSegmentLayout[] = segEntries.map((entry) => {
        if (entry.inside) {
          return {
            categoryIndex: entry.catIdx,
            value: entry.val,
            rect: entry.rect,
            labelPlacement: 'inside',
            labelBox: {
              x: entry.rect.x + Math.max(0, (entry.rect.width - entry.labelW) / 2),
              y: entry.rect.y + Math.max(0, (entry.rect.height - segLabelFs) / 2),
              width: Math.min(entry.rect.width, entry.labelW),
              height: segLabelFs,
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
            y: barY + barH + Math.round(14 * unit),
            width: slot.width,
            height: Math.round(28 * unit),
          },
        };
      });
      stackedRows.push(rowSegments);
    }
  } else if (horizontalBars) {
    // 竖屏 bars：纵向堆叠的横向对比条，充满纵向空间，百分比固定放右外侧。
    const catColW = Math.round(Math.min(compareBox.width * 0.22, 168 * unit));
    const rightValW = Math.round(92 * unit);
    const axisFootH = Math.round(34 * unit);
    const trackX = compareBox.x + padX + catColW + Math.round(12 * unit);
    const trackW = Math.max(
      120 * unit,
      compareBox.x + compareBox.width - padX - rightValW - trackX,
    );
    const trackTop = compareBox.y + padY + legendH + Math.round(12 * unit);
    const trackH = Math.max(
      120 * unit,
      compareBox.y + compareBox.height - padY - axisFootH - trackTop,
    );
    plotBox = { x: trackX, y: trackTop, width: trackW, height: trackH };

    const rowGap = Math.round((catCount >= 7 ? 10 : 16) * unit);
    const rowH = (trackH - rowGap * (catCount - 1)) / catCount;
    const barGap = seriesCount > 1 ? Math.round(6 * unit) : 0;
    const barH = Math.max(
      14 * unit,
      Math.min(Math.round(44 * unit), (rowH - barGap * (seriesCount - 1)) / seriesCount),
    );
    const groupH = barH * seriesCount + barGap * (seriesCount - 1);

    for (let c = 0; c < catCount; c++) {
      const rowTop = trackTop + c * (rowH + rowGap) + (rowH - groupH) / 2;
      for (let s = 0; s < seriesCount; s++) {
        const val = props.series[s]?.values[c] ?? 0;
        const barW = Math.max(0, Math.min(1, val)) * trackW;
        const by = rowTop + s * (barH + barGap);
        const barRect: PrincipleRect = { x: trackX, y: by, width: barW, height: barH };
        const valueLabelBox: PrincipleRect = {
          x: trackX + barW + Math.round(10 * unit),
          y: by + Math.max(0, (barH - axisFontPx) / 2),
          width: rightValW - Math.round(10 * unit),
          height: Math.max(barH, axisFontPx),
        };
        barItems.push({ seriesIndex: s, categoryIndex: c, value: val, barRect, valueLabelBox });
      }
    }
  } else {
    // 横屏 bars：竖向并排柱状图，0%–100% 刻度严格按值等比，数值放柱顶外侧且防碰撞。
    const yAxisW = Math.round(84 * unit);
    const topHeadroom = Math.round(52 * unit);
    const catAxisH = Math.round(48 * unit);
    const plotX = compareBox.x + padX + yAxisW;
    const plotW = Math.max(120 * unit, compareBox.x + compareBox.width - padX - plotX);
    const plotY = compareBox.y + padY + legendH + topHeadroom;
    const plotH = Math.max(120 * unit, compareBox.y + compareBox.height - padY - catAxisH - plotY);
    plotBox = { x: plotX, y: plotY, width: plotW, height: plotH };

    const groupSlotW = plotW / catCount;
    const groupPad = Math.max(8 * unit, groupSlotW * 0.14);
    const innerGroupW = Math.max(20 * unit, groupSlotW - groupPad * 2);
    const barGap =
      seriesCount > 1 ? Math.max(4 * unit, Math.min(12 * unit, innerGroupW * 0.08)) : 0;
    const barW = Math.min(
      Math.round(88 * unit),
      (innerGroupW - barGap * (seriesCount - 1)) / seriesCount,
    );
    const actualGroupW = barW * seriesCount + barGap * (seriesCount - 1);
    const labelH = Math.round(28 * unit);

    for (let c = 0; c < catCount; c++) {
      const groupStartX = plotX + c * groupSlotW + (groupSlotW - actualGroupW) / 2;
      const ys: number[] = [];
      for (let s = 0; s < seriesCount; s++) {
        const val = props.series[s]?.values[c] ?? 0;
        const clampedVal = Math.max(0, Math.min(1, val));
        const barH = clampedVal * plotH;
        const bx = groupStartX + s * (barW + barGap);
        const by = plotY + plotH - barH;
        ys.push(by);
        const labelW = Math.min(groupSlotW * 0.56, Math.max(barW, Math.round(58 * unit)));
        let labelY = by - labelH - Math.round(8 * unit);
        // 若同组两根柱高度接近且较窄，自动抬高右侧柱数值标签避免左右碰撞。
        if (s === 1 && barW < 56 * unit && Math.abs((ys[0] ?? by) - by) < labelH + 6 * unit) {
          labelY = Math.min(by, ys[0] ?? by) - labelH * 2 - Math.round(12 * unit);
        }
        labelY = Math.max(compareBox.y + padY + legendH + 2 * unit, labelY);
        const labelX = Math.max(
          plotX,
          Math.min(plotX + plotW - labelW, bx + barW / 2 - labelW / 2),
        );
        barItems.push({
          seriesIndex: s,
          categoryIndex: c,
          value: val,
          barRect: { x: bx, y: by, width: barW, height: barH },
          valueLabelBox: { x: labelX, y: labelY, width: labelW, height: labelH },
        });
      }
    }
  }

  // 残差面板内各类别行包围盒。
  const residualRowBoxes: PrincipleRect[] = [];
  if (residualBox) {
    const resHeadH = Math.round(108 * unit);
    const resFootH = Math.round(46 * unit);
    const rowsTop = residualBox.y + resHeadH;
    const rowsH = Math.max(80 * unit, residualBox.height - resHeadH - resFootH);
    const rowGap = Math.round((catCount >= 7 ? 8 : 14) * unit);
    const rowH = (rowsH - rowGap * (catCount - 1)) / catCount;
    for (let c = 0; c < catCount; c++) {
      residualRowBoxes.push({
        x: residualBox.x + padX,
        y: rowsTop + c * (rowH + rowGap),
        width: residualBox.width - padX * 2,
        height: rowH,
      });
    }
  }

  return {
    grid,
    header: grid.header,
    mode,
    horizontalBars,
    compareBox,
    highlightBox,
    residualBox,
    plotBox,
    barItems,
    stackedRows,
    residualRowBoxes,
    primaryFontPx,
    secondaryFontPx,
    axisFontPx,
  };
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
export const DISTRIBUTION_COMPARE_TEMPLATE_BODY = `function __pDistContrastInk(hex, pal) {
  const rgb = __pParseHex(hex, [56, 189, 248]);
  const luma = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return luma > 0.52 ? (pal.dark ? pal.bg : pal.ink) : (pal.dark ? pal.ink : pal.bg);
}
function __pDistColorDist(hexA, hexB) {
  const a = __pParseHex(hexA, [56, 189, 248]);
  const b = __pParseHex(hexB, [251, 191, 36]);
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}
function __pDistCategoryPalette(pal) {
  const warmAccent = __pDistColorDist(pal.accent, pal.warning) < 180;
  if (warmAccent) {
    return [
      pal.accent,
      pal.info,
      pal.positive,
      pal.negative,
      __pMixHex(pal.info, pal.negative, 0.5),
      __pMixHex(pal.positive, pal.info, 0.5),
      __pMixHex(pal.accent, pal.negative, 0.5),
      pal.warning,
    ];
  }
  return [
    pal.warning,
    pal.accent,
    pal.positive,
    pal.info,
    pal.negative,
    __pMixHex(pal.accent, pal.positive, 0.52),
    __pMixHex(pal.warning, pal.negative, 0.5),
    __pMixHex(pal.info, pal.accent, 0.52),
  ];
}
function __pDistEstWidth(str, fs) {
  let em = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0) || 0;
    if (code >= 0x2e80) em += 1.02;
    else if (ch === ' ') em += 0.34;
    else em += 0.62;
  }
  return em * fs;
}
function __pDistSpreadBoxes(items, minX, maxX, gap) {
  const sorted = items.slice().sort((a, b) => a.cx - b.cx);
  const placed = [];
  const span = Math.max(20, maxX - minX);
  const needed =
    sorted.reduce((s, it) => s + it.width, 0) + Math.max(0, sorted.length - 1) * gap;
  const scale = needed > span ? span / needed : 1;
  const effGap = gap * scale;
  for (const it of sorted) {
    const w = it.width * scale;
    let x = Math.max(minX, Math.min(maxX - w, it.cx - w / 2));
    const prev = placed[placed.length - 1];
    if (prev && x < prev.x + prev.width + effGap) x = prev.x + prev.width + effGap;
    placed.push({ index: it.index, x, width: w });
  }
  const last = placed[placed.length - 1];
  if (last && last.x + last.width > maxX) {
    let cursorRight = maxX;
    for (let i = placed.length - 1; i >= 0; i--) {
      const cur = placed[i];
      cur.x = Math.max(minX, Math.min(cur.x, cursorRight - cur.width));
      cursorRight = cur.x - effGap;
    }
  }
  const out = {};
  for (const p of placed) out[p.index] = p;
  return out;
}
function __pDistSymbol(label) {
  const trimmed = String(label || '').trim();
  if (!trimmed) return 'a';
  const match =
    /(?:^|[\\s\\u4e00-\\u9fff（(【\\[：:])([A-Za-z\\u0391-\\u03c9](?:_[A-Za-z0-9]+)?)(?:\\s*\\([A-Za-z0-9,\\s]+\\))?(?=$|[\\s\\u4e00-\\u9fff）)】\\]，。])/.exec(
      trimmed,
    );
  return match && match[1] ? match[1] : trimmed;
}
function __pDistResolveSymbols(labelA, labelB) {
  const symA = __pDistSymbol(labelA);
  const symB = __pDistSymbol(labelB);
  const cleanA = String(labelA || '').trim();
  const cleanB = String(labelB || '').trim();
  if (symA === symB && cleanA !== cleanB) return [cleanA, cleanB];
  return [symA, symB];
}
function __pDistComputeResidual(a, b) {
  const n = Math.min(a.length, b.length);
  const rawDiff = [];
  const positive = [];
  let positiveSum = 0;
  for (let i = 0; i < n; i++) {
    const d = (Number(a[i]) || 0) - (Number(b[i]) || 0);
    rawDiff.push(d);
    const pos = d > 0 ? d : 0;
    positive.push(pos);
    positiveSum += pos;
  }
  const normalized = [];
  const percentIntegers = [];
  for (let i = 0; i < n; i++) {
    const norm = positiveSum > 1e-9 ? positive[i] / positiveSum : 0;
    normalized.push(norm);
    percentIntegers.push(Math.round(norm * 100));
  }
  return { rawDiff, positive, positiveSum, normalized, percentIntegers };
}
export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || '概率分布对比与残差');
  const categories =
    Array.isArray(props.categories) && props.categories.length >= 2
      ? props.categories.slice(0, 8).map((c) => String(c))
      : ['A', 'B'];
  const catCount = categories.length;
  const series =
    Array.isArray(props.series) && props.series.length >= 1
      ? props.series.slice(0, 2).map((s) => ({
          label: String(s && s.label ? s.label : '分布'),
          values: Array.isArray(s && s.values) ? s.values.slice(0, catCount).map((v) => __pClamp(Number(v) || 0, 0, 1)) : [],
        }))
      : [{ label: '分布', values: categories.map(() => 1 / catCount) }];
  const seriesCount = series.length;
  const mode = props.mode === 'stacked' ? 'stacked' : 'bars';
  const showResidual = Boolean(props.residual && props.residual.show && seriesCount >= 2);
  const residualLabel = showResidual ? String(props.residual.label || '正残差分布') : '';
  const residualFormulaOverride =
    showResidual && typeof props.residual.formulaLabel === 'string' && props.residual.formulaLabel.trim()
      ? props.residual.formulaLabel.trim()
      : '';
  const residualFooterOverride =
    showResidual && typeof props.residual.footerNote === 'string' && props.residual.footerNote.trim()
      ? props.residual.footerNote.trim()
      : '';
  const distSyms =
    seriesCount >= 2 ? __pDistResolveSymbols(series[0].label, series[1].label) : [__pDistSymbol(series[0].label), 'b'];
  const symA = distSyms[0];
  const symB = distSyms[1];
  const hasHighlight = Boolean(props.highlight && typeof props.highlight.category === 'string');
  const highlightCategory = hasHighlight ? String(props.highlight.category) : '';
  const highlightIdx = hasHighlight ? categories.indexOf(highlightCategory) : -1;
  const highlightNote =
    hasHighlight && typeof props.highlight.note === 'string' ? props.highlight.note.trim() : '';

  const totalSteps = seriesCount + (hasHighlight ? 1 : 0) + (showResidual ? 2 : 0);
  const beats = Array.isArray(props.beats) ? props.beats : undefined;

  const seriesP = [];
  for (let s = 0; s < seriesCount; s++) {
    seriesP.push(__pBeatProgress(t, beats, s, totalSteps, dur, 0.48));
  }
  const hlStepIdx = hasHighlight ? seriesCount : -1;
  const hlP = hlStepIdx >= 0 ? __pBeatProgress(t, beats, hlStepIdx, totalSteps, dur, 0.45) : 0;
  const diffStepIdx = showResidual ? seriesCount + (hasHighlight ? 1 : 0) : -1;
  const normStepIdx = showResidual ? diffStepIdx + 1 : -1;
  const diffP = diffStepIdx >= 0 ? __pBeatProgress(t, beats, diffStepIdx, totalSteps, dur, 0.5) : 0;
  const normP = normStepIdx >= 0 ? __pBeatProgress(t, beats, normStepIdx, totalSteps, dur, 0.72) : 0;

  const residualData = showResidual ? __pDistComputeResidual(series[0].values, series[1].values) : null;

  const statusTag =
    normP > 0.2
      ? '正残差归一化'
      : diffP > 0.05
        ? '计算差值 ' + symA + ' − ' + symB
        : hlP > 0.1
          ? '重点对比'
          : seriesCount === 2 && seriesP[1] > 0.05
            ? '双分布对照'
            : seriesP[0] > 0.05
              ? series[0].label
              : '概率分布';

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();
  pen.head(title, statusTag);

  const main = layout.main;
  const portrait = layout.portrait;
  const primaryFontPx = Math.round(Math.max(40 * u, (portrait ? 44 : 46) * u));
  const secondaryFontPx = Math.round(Math.max(28 * u, (portrait ? 29 : 30) * u));
  const axisFontPx = Math.round(Math.max(24 * u, 25 * u));
  const catColors = __pDistCategoryPalette(pal);
  const seriesColors =
    __pDistColorDist(pal.accent, pal.warning) < 180 ? [pal.accent, pal.info] : [pal.accent, pal.warning];

  // 与 computeDistributionCompareLayout 严格一致的横竖屏分区。
  let compareBox;
  let highlightBox = null;
  let residualBox = null;

  if (portrait) {
    const gapY = Math.round(22 * u);
    if (showResidual && hasHighlight) {
      const hlH = Math.round(156 * u);
      const cmpH = Math.round((main.height - hlH - gapY * 2) * 0.54);
      const resH = Math.max(240 * u, main.height - cmpH - hlH - gapY * 2);
      compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
      highlightBox = { x: main.x, y: compareBox.y + compareBox.height + gapY, width: main.width, height: hlH };
      residualBox = { x: main.x, y: highlightBox.y + highlightBox.height + gapY, width: main.width, height: resH };
    } else if (showResidual) {
      const cmpH = Math.round((main.height - gapY) * 0.53);
      const resH = main.height - cmpH - gapY;
      compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
      residualBox = { x: main.x, y: compareBox.y + compareBox.height + gapY, width: main.width, height: resH };
    } else if (hasHighlight) {
      const hlH = Math.round(224 * u);
      const cmpH = main.height - hlH - gapY;
      compareBox = { x: main.x, y: main.y, width: main.width, height: cmpH };
      highlightBox = { x: main.x, y: compareBox.y + compareBox.height + gapY, width: main.width, height: hlH };
    } else {
      compareBox = { x: main.x, y: main.y, width: main.width, height: main.height };
    }
  } else {
    const gapX = Math.round(28 * u);
    if (showResidual) {
      const leftW = Math.round((main.width - gapX) * 0.56);
      const rightW = main.width - leftW - gapX;
      if (hasHighlight) {
        const hlH = Math.round(132 * u);
        const gapY = Math.round(20 * u);
        compareBox = { x: main.x, y: main.y, width: leftW, height: main.height - hlH - gapY };
        highlightBox = { x: main.x, y: compareBox.y + compareBox.height + gapY, width: leftW, height: hlH };
      } else {
        compareBox = { x: main.x, y: main.y, width: leftW, height: main.height };
      }
      residualBox = { x: main.x + leftW + gapX, y: main.y, width: rightW, height: main.height };
    } else if (hasHighlight) {
      const leftW = Math.round((main.width - gapX) * 0.65);
      const rightW = main.width - leftW - gapX;
      compareBox = { x: main.x, y: main.y, width: leftW, height: main.height };
      highlightBox = { x: main.x + leftW + gapX, y: main.y, width: rightW, height: main.height };
    } else {
      compareBox = { x: main.x, y: main.y, width: main.width, height: main.height };
    }
  }

  // 1. 绘制分布对比主面板底板。
  pen.box(compareBox.x, compareBox.y, compareBox.width, compareBox.height, {
    fill: pal.panel,
    stroke: pal.edge,
    radius: 20 * u,
    lineWidth: 2.2 * u,
  });

  const padX = Math.round(26 * u);
  const padY = Math.round(22 * u);
  const legendH = Math.round((mode === 'stacked' && catCount > 4 ? 74 : 46) * u);
  const horizontalBars = mode === 'bars' && portrait;

  if (mode === 'stacked') {
    // 顶部类别色块图例。
    const legCols = catCount <= 4 ? catCount : Math.ceil(catCount / 2);
    const legRows = Math.ceil(catCount / legCols);
    const legColW = (compareBox.width - padX * 2) / legCols;
    const legRowH = legendH / legRows;
    for (let c = 0; c < catCount; c++) {
      const lr = Math.floor(c / legCols);
      const lc = c % legCols;
      const lx = compareBox.x + padX + lc * legColW;
      const ly = compareBox.y + padY + lr * legRowH + legRowH / 2;
      const sw = 22 * u;
      pen.box(lx, ly - sw / 2, sw, sw, { fill: catColors[c % catColors.length], radius: 5 * u });
      const isHlCat = hlP > 0.1 && c === highlightIdx;
      pen.text(categories[c], lx + sw + 10 * u, ly, {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: isHlCat ? pal.warning : pal.ink,
        align: 'left',
        weight: isHlCat ? 800 : 600,
        maxWidth: legColW - sw - 18 * u,
      });
    }

    const innerTop = compareBox.y + padY + legendH + Math.round(14 * u);
    const innerH = Math.max(120 * u, compareBox.y + compareBox.height - padY - innerTop);
    const plotBox = { x: compareBox.x + padX, y: innerTop, width: compareBox.width - padX * 2, height: innerH };
    const rowGap = seriesCount > 1 ? Math.round(22 * u) : 0;
    const rowSlotH = (plotBox.height - rowGap * (seriesCount - 1)) / seriesCount;
    const labelHeadH = Math.round(36 * u);
    const calloutFootH = Math.round(44 * u);
    const barH = Math.max(
      46 * u,
      Math.min(Math.round(98 * u), rowSlotH - labelHeadH - calloutFootH - 12 * u),
    );
    const segLabelFs = Math.round(Math.max(24 * u, Math.min(28 * u, barH * 0.36)));

    for (let s = 0; s < seriesCount; s++) {
      const sp = __pEaseOutCubic(seriesP[s]);
      const ser = series[s];
      const slotTop = plotBox.y + s * (rowSlotH + rowGap);
      const barY = slotTop + labelHeadH + Math.max(0, (rowSlotH - labelHeadH - calloutFootH - barH) / 2);

      // 系列名称行与未揭示占位底槽。
      pen.text(ser.label, plotBox.x, barY - 22 * u, {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: sp > 0 ? pal.ink : pal.subtle,
        align: 'left',
        weight: 700,
        maxWidth: plotBox.width,
      });
      pen.box(plotBox.x, barY, plotBox.width, barH, {
        fill: pal.panelAlt,
        stroke: pal.edge,
        radius: 10 * u,
        lineWidth: 2 * u,
      });

      if (sp <= 0) continue;

      const sum = ser.values.reduce((acc, v) => acc + v, 0) || 1;
      const entries = [];
      let cursorX = plotBox.x;
      for (let c = 0; c < catCount; c++) {
        const val = ser.values[c] || 0;
        const frac = val / sum;
        const fullSegW =
          c === catCount - 1 ? Math.max(0, plotBox.x + plotBox.width - cursorX) : plotBox.width * frac;
        const pct = Math.round(val * 100);
        const fullText = categories[c] + ' ' + pct + '%';
        const shortText = pct + '%';
        const fullW = __pDistEstWidth(fullText, segLabelFs);
        const shortW = __pDistEstWidth(shortText, axisFontPx);
        const drawW = fullSegW * sp;
        const color = catColors[c % catColors.length];
        if (drawW > 1) {
          pen.box(cursorX + 1 * u, barY + 2 * u, Math.max(1, drawW - 2 * u), barH - 4 * u, {
            fill: color,
            radius: Math.min(8 * u, drawW / 2),
          });
          if (hlP > 0.1 && c === highlightIdx) {
            pen.highlightStroke(cursorX + 1 * u, barY + 2 * u, Math.max(2, drawW - 2 * u), barH - 4 * u, pal.ink, 8 * u, 2.8 * u);
          }
        }
        const insideFull = fullSegW >= fullW + 18 * u;
        const insideShort = !insideFull && fullSegW >= shortW + 16 * u;
        entries.push({
          catIdx: c,
          x: cursorX,
          w: fullSegW,
          color,
          inside: insideFull || insideShort,
          label: insideFull ? fullText : insideShort ? shortText : fullText,
          labelFs: insideFull ? segLabelFs : axisFontPx,
          estW: insideFull
            ? fullW
            : insideShort
              ? shortW
              : Math.min(plotBox.width * 0.42, __pDistEstWidth(fullText, axisFontPx) + 12 * u),
        });
        cursorX += fullSegW;
      }

      if (sp > 0.55) {
        const labelAlpha = __pClamp((sp - 0.55) / 0.4, 0, 1);
        g.save();
        g.globalAlpha = labelAlpha;
        const outsideItems = entries
          .filter((e) => !e.inside)
          .map((e) => ({ index: e.catIdx, cx: e.x + e.w / 2, width: e.estW }));
        const placedOutside = __pDistSpreadBoxes(outsideItems, plotBox.x, plotBox.x + plotBox.width, Math.round(10 * u));
        for (const e of entries) {
          if (e.inside) {
            pen.text(e.label, e.x + e.w / 2, barY + barH / 2, {
              size: e.labelFs,
              minSize: 22 * u,
              color: __pDistContrastInk(e.color, pal),
              align: 'center',
              weight: 800,
              maxWidth: e.w - 8 * u,
            });
          } else {
            const slot = placedOutside[e.catIdx];
            if (!slot) continue;
            const sx = e.x + e.w / 2;
            const sy = barY + barH;
            const ex = slot.x + slot.width / 2;
            const ey = barY + barH + Math.round(24 * u);
            pen.line(sx, sy, ex, ey - 10 * u, e.color, 2.2 * u);
            pen.dot(sx, sy, 4 * u, e.color);
            pen.text(e.label, ex, ey, {
              size: axisFontPx,
              minSize: 22 * u,
              color: pal.ink,
              align: 'center',
              weight: 700,
              maxWidth: slot.width,
            });
          }
        }
        g.restore();
      }
    }
  } else if (horizontalBars) {
    // 竖屏 bars：顶部图例 + 纵向铺开的横向分组对比条。
    for (let s = 0; s < seriesCount; s++) {
      const lx = compareBox.x + padX + s * ((compareBox.width - padX * 2) / seriesCount);
      const ly = compareBox.y + padY + legendH / 2;
      pen.box(lx, ly - 11 * u, 26 * u, 22 * u, { fill: seriesColors[s], radius: 5 * u });
      pen.text(series[s].label, lx + 36 * u, ly, {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: seriesP[s] > 0 ? pal.ink : pal.subtle,
        align: 'left',
        weight: 700,
        maxWidth: (compareBox.width - padX * 2) / seriesCount - 48 * u,
      });
    }

    const catColW = Math.round(Math.min(compareBox.width * 0.22, 168 * u));
    const rightValW = Math.round(92 * u);
    const axisFootH = Math.round(34 * u);
    const trackX = compareBox.x + padX + catColW + Math.round(12 * u);
    const trackW = Math.max(120 * u, compareBox.x + compareBox.width - padX - rightValW - trackX);
    const trackTop = compareBox.y + padY + legendH + Math.round(12 * u);
    const trackH = Math.max(120 * u, compareBox.y + compareBox.height - padY - axisFootH - trackTop);

    // 0% / 50% / 100% 竖向参考网格线。
    for (const tick of [0, 0.5, 1]) {
      const gx = trackX + tick * trackW;
      pen.line(gx, trackTop, gx, trackTop + trackH, __pRgba(pal.edge, tick === 0 ? 0.85 : 0.45), (tick === 0 ? 2.4 : 1.6) * u, tick === 0 ? null : [6 * u, 6 * u]);
      pen.text(Math.round(tick * 100) + '%', gx, trackTop + trackH + 18 * u, {
        size: axisFontPx,
        minSize: 24 * u,
        color: pal.muted,
        align: tick === 1 ? 'right' : tick === 0 ? 'left' : 'center',
        weight: 600,
      });
    }

    const rowGap = Math.round((catCount >= 7 ? 10 : 16) * u);
    const rowH = (trackH - rowGap * (catCount - 1)) / catCount;
    const barGap = seriesCount > 1 ? Math.round(6 * u) : 0;
    const barH = Math.max(14 * u, Math.min(Math.round(44 * u), (rowH - barGap * (seriesCount - 1)) / seriesCount));
    const groupH = barH * seriesCount + barGap * (seriesCount - 1);

    for (let c = 0; c < catCount; c++) {
      const rowTop = trackTop + c * (rowH + rowGap);
      const isHl = hlP > 0.1 && c === highlightIdx;
      if (isHl) {
        pen.box(compareBox.x + 12 * u, rowTop - 4 * u, compareBox.width - 24 * u, rowH + 8 * u, {
          fill: pal.warningSoft,
          stroke: __pRgba(pal.warning, 0.55),
          radius: 12 * u,
          lineWidth: 2 * u,
        });
      }
      pen.text(categories[c], trackX - 14 * u, rowTop + rowH / 2, {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: isHl ? pal.warning : pal.ink,
        align: 'right',
        weight: isHl ? 800 : 700,
        maxWidth: catColW,
      });
      const grpTop = rowTop + (rowH - groupH) / 2;
      for (let s = 0; s < seriesCount; s++) {
        const sp = __pEaseOutCubic(seriesP[s]);
        const val = series[s].values[c] || 0;
        const by = grpTop + s * (barH + barGap);
        pen.box(trackX, by, trackW, barH, { fill: __pRgba(pal.panelAlt, 0.55), radius: 6 * u });
        if (sp <= 0) continue;
        const barW = val * trackW * sp;
        if (barW > 1) {
          pen.box(trackX, by, barW, barH, { fill: seriesColors[s], radius: Math.min(7 * u, barH / 2) });
        }
        g.save();
        g.globalAlpha = sp;
        pen.text(Math.round(val * 100) + '%', trackX + barW + 12 * u, by + barH / 2, {
          size: Math.max(axisFontPx, Math.min(32 * u, barH * 0.85)),
          minSize: 24 * u,
          color: pal.ink,
          align: 'left',
          weight: 800,
          maxWidth: rightValW - 10 * u,
        });
        g.restore();
      }
    }
  } else {
    // 横屏 bars：顶部图例 + 竖向并排柱状图，数值标签放柱顶外侧，绝不压在窄柱内。
    for (let s = 0; s < seriesCount; s++) {
      const lx = compareBox.x + padX + s * Math.min(340 * u, (compareBox.width - padX * 2) / seriesCount);
      const ly = compareBox.y + padY + legendH / 2;
      pen.box(lx, ly - 11 * u, 28 * u, 22 * u, { fill: seriesColors[s], radius: 5 * u });
      pen.text(series[s].label, lx + 38 * u, ly, {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: seriesP[s] > 0 ? pal.ink : pal.subtle,
        align: 'left',
        weight: 700,
        maxWidth: 280 * u,
      });
    }

    const yAxisW = Math.round(84 * u);
    const topHeadroom = Math.round(52 * u);
    const catAxisH = Math.round(48 * u);
    const plotX = compareBox.x + padX + yAxisW;
    const plotW = Math.max(120 * u, compareBox.x + compareBox.width - padX - plotX);
    const plotY = compareBox.y + padY + legendH + topHeadroom;
    const plotH = Math.max(120 * u, compareBox.y + compareBox.height - padY - catAxisH - plotY);

    for (const tick of [0, 0.5, 1]) {
      const gy = plotY + plotH - tick * plotH;
      pen.line(plotX, gy, plotX + plotW, gy, __pRgba(pal.edge, tick === 0 ? 0.9 : 0.45), (tick === 0 ? 2.6 : 1.6) * u, tick === 0 ? null : [6 * u, 6 * u]);
      pen.text(Math.round(tick * 100) + '%', plotX - 14 * u, gy, {
        size: axisFontPx,
        minSize: 24 * u,
        color: pal.muted,
        align: 'right',
        weight: 600,
        maxWidth: yAxisW - 16 * u,
      });
    }

    const groupSlotW = plotW / catCount;
    const groupPad = Math.max(8 * u, groupSlotW * 0.14);
    const innerGroupW = Math.max(20 * u, groupSlotW - groupPad * 2);
    const barGap = seriesCount > 1 ? Math.max(4 * u, Math.min(12 * u, innerGroupW * 0.08)) : 0;
    const barW = Math.min(Math.round(88 * u), (innerGroupW - barGap * (seriesCount - 1)) / seriesCount);
    const actualGroupW = barW * seriesCount + barGap * (seriesCount - 1);
    const labelH = Math.round(28 * u);

    for (let c = 0; c < catCount; c++) {
      const groupCenterX = plotX + c * groupSlotW + groupSlotW / 2;
      const groupStartX = groupCenterX - actualGroupW / 2;
      const isHl = hlP > 0.1 && c === highlightIdx;
      if (isHl) {
        pen.box(groupStartX - 10 * u, plotY - 8 * u, actualGroupW + 20 * u, plotH + 12 * u, {
          fill: pal.warningSoft,
          stroke: __pRgba(pal.warning, 0.6),
          radius: 12 * u,
          lineWidth: 2 * u,
        });
      }
      pen.text(categories[c], groupCenterX, plotY + plotH + catAxisH * 0.55, {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: isHl ? pal.warning : pal.ink,
        align: 'center',
        weight: isHl ? 800 : 700,
        maxWidth: groupSlotW - 8 * u,
      });

      const tops = [];
      for (let s = 0; s < seriesCount; s++) {
        const sp = __pEaseOutCubic(seriesP[s]);
        const val = series[s].values[c] || 0;
        const bx = groupStartX + s * (barW + barGap);
        const barH = val * plotH * sp;
        const by = plotY + plotH - barH;
        tops.push(by);
        if (sp <= 0) continue;
        if (barH > 1) {
          pen.box(bx, by, barW, barH, {
            fill: seriesColors[s],
            radius: Math.min(8 * u, barW / 2),
          });
        }
        const labelW = Math.min(groupSlotW * 0.56, Math.max(barW, Math.round(58 * u)));
        let labelY = by - labelH / 2 - 8 * u;
        if (s === 1 && barW < 56 * u && Math.abs(tops[0] - by) < labelH + 6 * u) {
          labelY = Math.min(by, tops[0]) - labelH * 1.5 - 12 * u;
        }
        labelY = Math.max(compareBox.y + padY + legendH + 14 * u, labelY);
        const labelX = Math.max(plotX + labelW / 2, Math.min(plotX + plotW - labelW / 2, bx + barW / 2));
        g.save();
        g.globalAlpha = sp;
        pen.text(Math.round(val * 100) + '%', labelX, labelY, {
          size: catCount <= 5 ? Math.round(28 * u) : axisFontPx,
          minSize: 24 * u,
          color: pal.ink,
          align: 'center',
          weight: 800,
          maxWidth: labelW,
        });
        g.restore();
      }
    }
  }

  // 2. 高亮类别说明卡（严格在 highlight 节拍之后才显示，不剧透）。
  if (highlightBox && highlightIdx >= 0) {
    if (hlP > 0) {
      g.save();
      g.globalAlpha = hlP;
      pen.highlightStroke(highlightBox.x, highlightBox.y, highlightBox.width, highlightBox.height, pal.warning, 18 * u, 3 * u);
      pen.box(highlightBox.x, highlightBox.y, highlightBox.width, highlightBox.height, {
        fill: pal.warningSoft,
        stroke: pal.warning,
        radius: 18 * u,
        lineWidth: 2.6 * u,
      });
      const v0 = Math.round((series[0].values[highlightIdx] || 0) * 100);
      const v1 = seriesCount === 2 ? Math.round((series[1].values[highlightIdx] || 0) * 100) : null;
      const metricText = v1 !== null ? v0 + '% vs ' + v1 + '%' : v0 + '%';
      const tallCard = highlightBox.height > 260 * u;
      if (tallCard) {
        pen.chip('聚焦类别', highlightBox.x + 26 * u, highlightBox.y + 28 * u, 164 * u, 42 * u, {
          fill: pal.warning,
          stroke: pal.warning,
          color: pal.dark ? pal.bg : pal.ink,
          fontSize: 24 * u,
          radius: 21 * u,
          weight: 800,
        });
        pen.text('「' + highlightCategory + '」', highlightBox.x + 26 * u, highlightBox.y + highlightBox.height * 0.3, {
          size: Math.round(52 * u),
          minSize: 40 * u,
          color: pal.warning,
          align: 'left',
          weight: 800,
          maxWidth: highlightBox.width - 52 * u,
        });
        pen.text(metricText, highlightBox.x + 26 * u, highlightBox.y + highlightBox.height * 0.52, {
          size: primaryFontPx,
          minSize: 40 * u,
          color: pal.ink,
          align: 'left',
          weight: 800,
          maxWidth: highlightBox.width - 52 * u,
        });
        if (highlightNote) {
          pen.wrappedText(highlightNote, highlightBox.x + 26 * u, highlightBox.y + highlightBox.height * 0.78, highlightBox.width - 52 * u, highlightBox.height * 0.32, {
            size: secondaryFontPx,
            minSize: 26 * u,
            color: pal.ink,
            align: 'left',
            weight: 600,
            maxLines: 3,
          });
        }
      } else {
        const badgeW = Math.min(highlightBox.width * 0.38, 280 * u);
        pen.text('「' + highlightCategory + '」 ' + metricText, highlightBox.x + 24 * u, highlightBox.y + highlightBox.height * (highlightNote ? 0.34 : 0.5), {
          size: primaryFontPx,
          minSize: 38 * u,
          color: pal.warning,
          align: 'left',
          weight: 800,
          maxWidth: highlightBox.width - 48 * u,
        });
        if (highlightNote) {
          pen.wrappedText(highlightNote, highlightBox.x + 24 * u, highlightBox.y + highlightBox.height * 0.72, highlightBox.width - 48 * u, highlightBox.height * 0.44, {
            size: secondaryFontPx,
            minSize: 24 * u,
            color: pal.ink,
            align: 'left',
            weight: 600,
            maxLines: 2,
          });
        } else {
          pen.text('重点观察项', highlightBox.x + highlightBox.width - badgeW, highlightBox.y + highlightBox.height * 0.5, {
            size: secondaryFontPx,
            minSize: 24 * u,
            color: pal.muted,
            align: 'right',
            weight: 600,
          });
        }
      }
      g.restore();
    } else {
      pen.box(highlightBox.x, highlightBox.y, highlightBox.width, highlightBox.height, {
        fill: __pRgba(pal.panel, 0.5),
        stroke: __pRgba(pal.edge, 0.45),
        radius: 18 * u,
        lineWidth: 1.8 * u,
      });
    }
  }

  // 3. 正残差阶段面板：从差值 (a − b) 平滑过渡到负值归零并归一化 norm(max(0, a − b))。
  if (residualBox && residualData) {
    pen.box(residualBox.x, residualBox.y, residualBox.width, residualBox.height, {
      fill: pal.panel,
      stroke: diffP > 0 ? (normP > 0.35 ? pal.positive : pal.accent) : pal.edge,
      radius: 20 * u,
      lineWidth: (diffP > 0 ? 2.8 : 2) * u,
    });

    const resHeadH = Math.round(108 * u);
    const resFootH = Math.round(46 * u);
    const resTitleY = residualBox.y + 36 * u;
    const resFormulaY = residualBox.y + 78 * u;

    pen.text(residualLabel, residualBox.x + padX, resTitleY, {
      size: Math.round(Math.max(34 * u, secondaryFontPx + 4 * u)),
      minSize: 28 * u,
      color: diffP > 0 ? pal.ink : pal.subtle,
      align: 'left',
      weight: 800,
      maxWidth: residualBox.width - padX * 2 - 170 * u,
    });

    const stageLabel =
      diffP <= 0
        ? '待揭示'
        : normP < 0.05
          ? '1. 差值 ' + symA + ' − ' + symB
          : normP < 0.42
            ? '2. 负值归零'
            : '3. 归一化 100%';
    pen.chip(stageLabel, residualBox.x + residualBox.width - padX - 186 * u, resTitleY - 19 * u, 186 * u, 38 * u, {
      fill: normP > 0.42 ? pal.positiveSoft : diffP > 0 ? pal.accentSoft : pal.panelAlt,
      stroke: normP > 0.42 ? pal.positive : diffP > 0 ? pal.accent : pal.edge,
      color: normP > 0.42 ? pal.positive : diffP > 0 ? pal.accent : pal.subtle,
      fontSize: 22 * u,
      minSize: 18 * u,
      radius: 19 * u,
      weight: 700,
    });

    const autoFormulaText =
      normP > 0.42
        ? 'norm(max(0, ' + symA + ' − ' + symB + '))'
        : normP > 0.05
          ? 'max(0, ' + symA + ' − ' + symB + ')'
          : symA !== series[0].label || symB !== series[1].label
            ? symA + ' − ' + symB + ' = ' + series[0].label + ' − ' + series[1].label
            : symA + ' − ' + symB;
    const formulaText = residualFormulaOverride || autoFormulaText;
    pen.text(formulaText, residualBox.x + padX, resFormulaY, {
      size: axisFontPx,
      minSize: 24 * u,
      color: pal.muted,
      align: 'left',
      weight: 600,
      maxWidth: residualBox.width - padX * 2,
    });

    if (diffP <= 0) {
      pen.wrappedText(
        '待进入残差阶段，展示差值与归一化重采样',
        residualBox.x + residualBox.width / 2,
        residualBox.y + residualBox.height * 0.56,
        residualBox.width - padX * 2,
        residualBox.height * 0.4,
        { size: secondaryFontPx, minSize: 24 * u, color: pal.subtle, weight: 600, maxLines: 2 },
      );
    } else {
      const negKeep = 1 - __pRamp(normP, 0, 0.42);
      const normGrow = __pRamp(normP, 0.36, 1.0);
      const diffEase = __pEaseOutCubic(diffP);

      const rowsTop = residualBox.y + resHeadH;
      const rowsH = Math.max(80 * u, residualBox.height - resHeadH - resFootH);
      const rowGap = Math.round((catCount >= 7 ? 8 : 14) * u);
      const rowH = (rowsH - rowGap * (catCount - 1)) / catCount;
      const barH = Math.max(20 * u, Math.min(Math.round(52 * u), rowH * 0.72));

      const catW = Math.round(Math.min(residualBox.width * 0.2, 112 * u));
      const valReserveL = Math.round(104 * u);
      const valReserveR = Math.round(96 * u);
      const innerLeft = residualBox.x + padX + catW + 18 * u;
      const innerRight = residualBox.x + residualBox.width - padX - valReserveR;
      const negTrackLeft = innerLeft + valReserveL;
      const fullTrackW = Math.max(80 * u, innerRight - innerLeft);
      const divCenterX = negTrackLeft + Math.max(40 * u, innerRight - negTrackLeft) * 0.5;
      const zeroX = __pMix(divCenterX, innerLeft, normGrow);
      const halfSpan = Math.max(30 * u, innerRight - divCenterX);

      let maxAbsDiff = 0.25;
      for (let c = 0; c < catCount; c++) {
        maxAbsDiff = Math.max(maxAbsDiff, Math.abs(residualData.rawDiff[c]));
      }

      // 零轴参考线（归一化时平滑左移到 0% 起点）。
      pen.line(zeroX, rowsTop - 6 * u, zeroX, rowsTop + rowsH + 4 * u, pal.muted, 2.6 * u);

      for (let c = 0; c < catCount; c++) {
        const rowY = rowsTop + c * (rowH + rowGap);
        const cy = rowY + rowH / 2;
        const rawD = residualData.rawDiff[c];
        const normV = residualData.normalized[c];
        const isPos = rawD > 1e-6;
        const isNeg = rawD < -1e-6;

        pen.text(categories[c], residualBox.x + padX + catW, cy, {
          size: secondaryFontPx,
          minSize: 24 * u,
          color: normGrow > 0.5 && normV > 0.01 ? pal.positive : pal.ink,
          align: 'right',
          weight: normGrow > 0.5 && normV > 0.01 ? 800 : 600,
          maxWidth: catW,
        });

        if (isNeg) {
          const wNeg = (Math.abs(rawD) / maxAbsDiff) * halfSpan * diffEase * negKeep;
          if (wNeg > 1) {
            pen.box(zeroX - wNeg, cy - barH / 2, wNeg, barH, {
              fill: pal.negative,
              radius: Math.min(7 * u, wNeg / 2),
            });
          }
          const lbl =
            normP > 0.42
              ? '0%'
              : '−' + Math.round(Math.abs(rawD) * 100) + '%';
          pen.text(
            lbl,
            normP > 0.42 ? zeroX + 12 * u : zeroX - wNeg - 10 * u,
            cy,
            {
              size: axisFontPx,
              minSize: 24 * u,
              color: normP > 0.42 ? pal.subtle : pal.negative,
              align: normP > 0.42 ? 'left' : 'right',
              weight: 700,
            },
          );
        } else if (isPos) {
          const wDiff = (rawD / maxAbsDiff) * halfSpan * diffEase;
          const wNorm = normV * fullTrackW;
          const wDraw = __pMix(wDiff, wNorm, normGrow);
          if (wDraw > 1) {
            pen.box(zeroX, cy - barH / 2, wDraw, barH, {
              fill: pal.positive,
              radius: Math.min(7 * u, wDraw / 2),
            });
          }
          const pctShown =
            normP > 0.42
              ? residualData.percentIntegers[c] + '%'
              : '+' + Math.round(rawD * 100) + '%';
          pen.text(pctShown, zeroX + wDraw + 12 * u, cy, {
            size: normGrow > 0.65 && normV >= 0.5 ? Math.round(Math.max(32 * u, secondaryFontPx + 2 * u)) : axisFontPx,
            minSize: 24 * u,
            color: pal.positive,
            align: 'left',
            weight: 800,
            maxWidth: valReserveR - 8 * u,
          });
        } else {
          pen.text('0%', zeroX + 12 * u, cy, {
            size: axisFontPx,
            minSize: 24 * u,
            color: pal.subtle,
            align: 'left',
            weight: 600,
          });
        }
      }

      const autoFootMsg =
        residualData.positiveSum <= 1e-9
          ? '两分布一致，无正残差需要重采样'
          : normGrow > 0.85
            ? '归一化总和 = 100%，被拒时按此分布补采'
            : '只保留 ' + symA + ' > ' + symB + ' 的正差额并准备归一化';
      const footMsg = residualFooterOverride || autoFootMsg;
      pen.text(footMsg, residualBox.x + padX, residualBox.y + residualBox.height - 22 * u, {
        size: axisFontPx,
        minSize: 24 * u,
        color: normGrow > 0.85 ? pal.positive : pal.muted,
        align: 'left',
        weight: 600,
        maxWidth: residualBox.width - padX * 2,
      });
    }
  }

  g.restore();
}
`;
