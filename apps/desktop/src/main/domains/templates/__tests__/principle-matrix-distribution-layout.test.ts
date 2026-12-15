import { describe, expect, it } from 'vitest';
import { computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';
import type {
  PrincipleDistributionCompareProps,
  PrincipleMatrixGridProps,
} from '@linetest/contracts';
import { PRINCIPLE_SUBTITLE_GAP_PX } from '../principle/principle-template-base.js';
import {
  computeDistributionCompareLayout,
  type DistributionCompareLayout,
} from '../principle/principle-template-distribution-compare.js';
import { computeMatrixGridLayout } from '../principle/principle-template-matrix-grid.js';
import type { PrincipleRect } from '../principle/principle-templates.js';
import { assertInsideSafe, assertNoOverlap } from './principle-test-harness.js';

function assertMatrixLayoutOnViewport(
  vp: { readonly width: number; readonly height: number },
  mp: PrincipleMatrixGridProps,
  maxSafeBottom: number,
) {
  const lay = computeMatrixGridLayout(vp.width, vp.height, mp);
  expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
  assertInsideSafe(lay.header, lay.grid.safe, 'matrix.header');
  assertInsideSafe(lay.gridFrame, lay.grid.safe, 'matrix.gridFrame');
  if (lay.rowLabelBox) assertInsideSafe(lay.rowLabelBox, lay.grid.safe, 'matrix.rowLabel');
  if (lay.colLabelBox) assertInsideSafe(lay.colLabelBox, lay.grid.safe, 'matrix.colLabel');
  lay.rowTickBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `rowTick[${i}]`));
  lay.colTickBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `colTick[${i}]`));
  assertNoOverlap(lay.rowTickBoxes, 'matrix.rowTicks');
  assertNoOverlap(lay.colTickBoxes, 'matrix.colTicks');

  const flatCells: PrincipleRect[] = [];
  lay.cellBoxes.forEach((row, r) => {
    row.forEach((cell, c) => {
      expect(cell.width, `cell[${r}][${c}] square`).toBe(lay.cellSize);
      expect(cell.height, `cell[${r}][${c}] square`).toBe(lay.cellSize);
      assertInsideSafe(cell, lay.grid.safe, `cell[${r}][${c}]`);
      flatCells.push(cell);
    });
  });
  assertNoOverlap(flatCells, 'matrix.cells');
  lay.regionBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `region[${i}]`));
  assertInsideSafe(lay.infoPanelBox, lay.grid.safe, 'matrix.infoPanel');
  assertInsideSafe(lay.legendBox, lay.grid.safe, 'matrix.legend');

  const unit = Math.min(vp.width, vp.height) / 1080;
  expect(lay.primaryFontPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
  expect(lay.secondaryFontPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
  expect(lay.axisFontPx).toBeGreaterThanOrEqual(Math.round(24 * unit));
  if (vp.height > vp.width) {
    const usedSpan = lay.infoPanelBox.y + lay.infoPanelBox.height - lay.grid.main.y;
    expect(usedSpan / lay.grid.main.height).toBeGreaterThanOrEqual(0.92);
  }
}

function assertStackedRowsLayout(lay: DistributionCompareLayout) {
  for (let s = 0; s < lay.stackedRows.length; s++) {
    const row = lay.stackedRows[s] ?? [];
    const outsideLabels: PrincipleRect[] = [];
    for (const seg of row) {
      assertInsideSafe(seg.rect, lay.grid.safe, `stacked[${s}][${seg.categoryIndex}]`);
      assertInsideSafe(seg.labelBox, lay.grid.safe, `stackedLabel[${s}][${seg.categoryIndex}]`);
      if (seg.labelPlacement === 'inside') {
        expect(seg.labelBox.width).toBeLessThanOrEqual(seg.rect.width + 0.5);
      } else {
        outsideLabels.push(seg.labelBox);
      }
    }
    if (s === 0) expect(outsideLabels.length).toBeGreaterThan(0);
    assertNoOverlap(outsideLabels, `stackedOutside[${s}]`);
    const seg0 = row[0];
    const seg7 = row[7];
    if (seg0 && seg7 && seg0.value > 0) {
      expect(seg7.rect.width / seg0.rect.width).toBeCloseTo(seg7.value / seg0.value, 2);
    }
  }
}

function assertDistributionLayoutOnViewport(
  vp: { readonly width: number; readonly height: number },
  maxDistProps: PrincipleDistributionCompareProps,
  mode: 'bars' | 'stacked',
  maxSafeBottom: number,
) {
  const lay = computeDistributionCompareLayout(vp.width, vp.height, { ...maxDistProps, mode });
  expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
  assertInsideSafe(lay.header, lay.grid.safe, `dist(${mode}).header`);
  assertInsideSafe(lay.compareBox, lay.grid.safe, `dist(${mode}).compareBox`);
  if (lay.highlightBox) {
    assertInsideSafe(lay.highlightBox, lay.grid.safe, `dist(${mode}).highlightBox`);
  }
  if (lay.residualBox) {
    assertInsideSafe(lay.residualBox, lay.grid.safe, `dist(${mode}).residualBox`);
  }
  lay.residualRowBoxes.forEach((b, i) =>
    assertInsideSafe(b, lay.grid.safe, `dist(${mode}).residualRow[${i}]`),
  );

  const unit = Math.min(vp.width, vp.height) / 1080;
  expect(lay.primaryFontPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
  expect(lay.secondaryFontPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
  expect(lay.axisFontPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

  if (mode === 'stacked') {
    assertStackedRowsLayout(lay);
  } else {
    expect(lay.horizontalBars).toBe(vp.height > vp.width);
    const s0Items = lay.barItems.filter((item) => item.seriesIndex === 0);
    const first = s0Items[0];
    const last = s0Items[7];
    if (first && last && first.value > 0) {
      const ratio = lay.horizontalBars
        ? last.barRect.width / first.barRect.width
        : last.barRect.height / first.barRect.height;
      expect(ratio).toBeCloseTo(last.value / first.value, 2);
    }
    lay.barItems.forEach((item, i) => {
      assertInsideSafe(item.valueLabelBox, lay.grid.safe, `barValLabel[${i}]`);
    });
  }

  if (vp.height > vp.width && lay.residualBox) {
    const usedSpan = lay.residualBox.y + lay.residualBox.height - lay.grid.main.y;
    expect(usedSpan / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
  }
}

describe('P2 原理模板极限数据量布局安全区校验', () => {
  it('16:9 与 9:16 极限数据量布局安全区、正方格、无重叠、竖屏纵向铺满与 1080p 字号下限校验', () => {
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 },
      { width: 1080, height: 1920 },
    ];

    const maxMatrixProps: PrincipleMatrixGridProps = {
      title: '十二乘十二极限矩阵与最密集标签压力测试',
      rowLabel: '行轴长名称测试',
      colLabel: '列轴长名称测试',
      rows: Array.from({ length: 12 }, (_, i) => `行标签长文本${i + 1}`),
      cols: Array.from({ length: 12 }, (_, i) => `列标签长文本${i + 1}`),
      cells: Array.from({ length: 12 }, (_, r) =>
        Array.from({ length: 12 }, (_, c) => (c <= r ? 'active' : 'masked')),
      ),
      regions: Array.from({ length: 8 }, (_, i) => ({
        rowStart: i,
        rowEnd: i,
        colStart: 0,
        colEnd: i,
        label: `第${i + 1}分区标题`,
        note: `第${i + 1}分区详细说明文字用于检查自动折行`,
      })),
      legend: {
        active: '可见状态',
        masked: '掩码遮挡',
        accepted: '验收通过',
        rejected: '验收拒绝',
        highlight: '重点聚焦',
        empty: '空白槽位',
      },
    };

    const smallMatrixProps: PrincipleMatrixGridProps = {
      title: '五乘五因果掩码',
      rowLabel: '预测',
      colLabel: '前文',
      rows: ['明天', '转', '晴', '。', '下一词'],
      cols: ['原文', '明天', '转', '晴', '。'],
      cells: ['1 x x x x', '1 1 x x x', '1 1 1 x x', '1 1 1 1 x', '1 1 1 1 1'],
    };

    const maxDistProps: PrincipleDistributionCompareProps = {
      title: '八类别极限概率分布对比与残差压力测试',
      categories: [
        '类别甲极长名',
        '类别乙极长名',
        '类别丙极长名',
        '类别丁极长名',
        '类别戊极长名',
        '类别己极长名',
        '类别庚极长名',
        '类别辛极长名',
      ],
      series: [
        { label: '目标模型完整分布 p(x)', values: [0.02, 0.03, 0.05, 0.05, 0.1, 0.15, 0.25, 0.35] },
        { label: '草稿模型提议分布 q(x)', values: [0.2, 0.15, 0.15, 0.1, 0.1, 0.1, 0.1, 0.1] },
      ],
      residual: { label: '正残差归一化重采样分布', show: true },
      highlight: {
        category: '类别辛极长名',
        note: '目标分布显著高于草稿分布，残差重采样占比最高',
      },
    };

    for (const vp of viewports) {
      const subtitleTopPx = computeSubtitleOccupiedBounds({
        widthPx: vp.width,
        heightPx: vp.height,
        aspectRatio: vp.height > vp.width ? '9:16' : '16:9',
      }).topPx;
      const maxSafeBottom =
        subtitleTopPx - PRINCIPLE_SUBTITLE_GAP_PX * (Math.min(vp.width, vp.height) / 1080);
      for (const mp of [smallMatrixProps, maxMatrixProps]) {
        assertMatrixLayoutOnViewport(vp, mp, maxSafeBottom);
      }
      for (const mode of ['bars', 'stacked'] as const) {
        assertDistributionLayoutOnViewport(vp, maxDistProps, mode, maxSafeBottom);
      }
    }
  });
});
