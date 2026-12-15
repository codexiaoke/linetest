/**
 * `principle_matrix_grid` 横竖屏网格几何计算辅助模块。
 */

import type { PrincipleMatrixGridProps } from '@linetest/contracts';
import type { PrincipleLayoutGrid, PrincipleRect } from '../principle-types.js';

/** `principle_matrix_grid` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface MatrixGridLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly gridFrame: PrincipleRect;
  readonly rowLabelBox: PrincipleRect | null;
  readonly colLabelBox: PrincipleRect | null;
  readonly rowTickBoxes: readonly PrincipleRect[];
  readonly colTickBoxes: readonly PrincipleRect[];
  readonly colHeaderStaggered: boolean;
  readonly cellSize: number;
  readonly cellGap: number;
  readonly cellBoxes: readonly (readonly PrincipleRect[])[];
  readonly regionBoxes: readonly PrincipleRect[];
  readonly infoPanelBox: PrincipleRect;
  readonly legendBox: PrincipleRect;
  readonly primaryFontPx: number;
  readonly secondaryFontPx: number;
  readonly axisFontPx: number;
  readonly cellFontPx: number;
}

export type MatrixLayoutProps = Pick<
  PrincipleMatrixGridProps,
  'rows' | 'cols' | 'rowLabel' | 'colLabel' | 'regions'
>;

interface MatrixMetrics {
  readonly rowCount: number;
  readonly colCount: number;
  readonly maxDim: number;
  readonly cellGap: number;
  readonly colLabelH: number;
  readonly colHeaderStaggered: boolean;
  readonly colTickRowH: number;
  readonly colTickRowGap: number;
  readonly colTicksH: number;
  readonly colHeaderGap: number;
  readonly topHeaderTotal: number;
  readonly rowHeaderGap: number;
  readonly primaryFontPx: number;
  readonly secondaryFontPx: number;
}

interface MatrixFramePlacement {
  readonly cellSize: number;
  readonly blockLeft: number;
  readonly blockTop: number;
  readonly rowHeaderW: number;
  readonly infoPanelBox: PrincipleRect;
  readonly legendBox: PrincipleRect;
}

function buildMatrixMetrics(grid: PrincipleLayoutGrid, props: MatrixLayoutProps): MatrixMetrics {
  const { portrait, unit } = grid;
  const rowCount = Math.max(1, props.rows.length);
  const colCount = Math.max(1, props.cols.length);
  const maxDim = Math.max(rowCount, colCount);
  const cellGap = Math.max(2, Math.round((maxDim >= 9 ? 5 : maxDim >= 6 ? 8 : 11) * unit));
  const colLabelH = props.colLabel ? Math.round(44 * unit) : 0;
  const colHeaderStaggered = portrait ? colCount >= 6 : colCount >= 7;
  const colTickRowH = Math.round(30 * unit);
  const colTickRowGap = Math.round(4 * unit);
  const colTicksH = colHeaderStaggered ? colTickRowH * 2 + colTickRowGap : Math.round(40 * unit);
  const colHeaderGap = Math.round(12 * unit);
  return {
    rowCount,
    colCount,
    maxDim,
    cellGap,
    colLabelH,
    colHeaderStaggered,
    colTickRowH,
    colTickRowGap,
    colTicksH,
    colHeaderGap,
    topHeaderTotal: colLabelH + colTicksH + colHeaderGap,
    rowHeaderGap: Math.round(14 * unit),
    primaryFontPx: Math.round(Math.max(40 * unit, (portrait ? 44 : 46) * unit)),
    secondaryFontPx: Math.round(Math.max(28 * unit, (portrait ? 29 : 30) * unit)),
  };
}

function placePortraitMatrix(grid: PrincipleLayoutGrid, m: MatrixMetrics): MatrixFramePlacement {
  const { main, unit } = grid;
  const rowHeaderW = Math.round(
    Math.min(main.width * 0.2, Math.max(104 * unit, (m.colCount >= 9 ? 116 : 138) * unit)),
  );
  const panelGap = Math.round(18 * unit);
  const minLegendH = Math.round((m.maxDim >= 8 ? 112 : 96) * unit);
  const minInfoH = Math.round(212 * unit);
  const maxGridPaneH = Math.max(240 * unit, main.height - minLegendH - minInfoH - panelGap * 2);

  const availCellsW = Math.max(60 * unit, main.width - rowHeaderW - m.rowHeaderGap - 4 * unit);
  const availCellsH = Math.max(60 * unit, maxGridPaneH - m.topHeaderTotal);
  const rawCellW = (availCellsW - (m.colCount - 1) * m.cellGap) / m.colCount;
  const rawCellH = (availCellsH - (m.rowCount - 1) * m.cellGap) / m.rowCount;
  const cellSize = Math.max(16, Math.floor(Math.min(rawCellW, rawCellH, Math.round(176 * unit))));

  const matrixW = m.colCount * cellSize + (m.colCount - 1) * m.cellGap;
  const matrixH = m.rowCount * cellSize + (m.rowCount - 1) * m.cellGap;
  const gridPaneH = Math.min(maxGridPaneH, m.topHeaderTotal + matrixH + Math.round(12 * unit));

  const remainY = main.y + gridPaneH + panelGap;
  const remainH = Math.max(minLegendH + minInfoH + panelGap, main.y + main.height - remainY);
  const legendH = Math.min(
    Math.round(140 * unit),
    Math.max(minLegendH, Math.round(remainH * 0.28)),
  );
  const infoH = Math.max(120 * unit, main.y + main.height - (remainY + legendH + panelGap));

  const legendBox: PrincipleRect = { x: main.x, y: remainY, width: main.width, height: legendH };
  const infoPanelBox: PrincipleRect = {
    x: main.x,
    y: legendBox.y + legendBox.height + panelGap,
    width: main.width,
    height: infoH,
  };
  const blockW = rowHeaderW + m.rowHeaderGap + matrixW;
  return {
    cellSize,
    blockLeft: main.x + Math.max(0, (main.width - blockW) / 2),
    blockTop: main.y + Math.max(0, (gridPaneH - (m.topHeaderTotal + matrixH)) / 2),
    rowHeaderW,
    infoPanelBox,
    legendBox,
  };
}

function placeLandscapeMatrix(grid: PrincipleLayoutGrid, m: MatrixMetrics): MatrixFramePlacement {
  const { main, unit } = grid;
  const sideW = Math.round(main.width * (m.colCount >= 9 ? 0.3 : 0.34));
  const paneGap = Math.round(32 * unit);
  const leftW = main.width - sideW - paneGap;
  const sideX = main.x + leftW + paneGap;
  const legendH = Math.round(Math.min(main.height * 0.36, 238 * unit));
  const sideGap = Math.round(22 * unit);
  const infoH = Math.max(180 * unit, main.height - legendH - sideGap);

  const infoPanelBox: PrincipleRect = { x: sideX, y: main.y, width: sideW, height: infoH };
  const legendBox: PrincipleRect = {
    x: sideX,
    y: main.y + infoH + sideGap,
    width: sideW,
    height: legendH,
  };

  const rowHeaderW = Math.round(
    Math.min(leftW * 0.22, Math.max(118 * unit, (m.colCount >= 9 ? 156 : 182) * unit)),
  );
  const availCellsW = Math.max(60 * unit, leftW - rowHeaderW - m.rowHeaderGap - 12 * unit);
  const availCellsH = Math.max(60 * unit, main.height - m.topHeaderTotal - 8 * unit);
  const rawCellW = (availCellsW - (m.colCount - 1) * m.cellGap) / m.colCount;
  const rawCellH = (availCellsH - (m.rowCount - 1) * m.cellGap) / m.rowCount;
  const cellSize = Math.max(16, Math.floor(Math.min(rawCellW, rawCellH, Math.round(164 * unit))));

  const matrixW = m.colCount * cellSize + (m.colCount - 1) * m.cellGap;
  const matrixH = m.rowCount * cellSize + (m.rowCount - 1) * m.cellGap;
  const blockW = rowHeaderW + m.rowHeaderGap + matrixW;
  return {
    cellSize,
    blockLeft: main.x + Math.max(0, (leftW - blockW) / 2),
    blockTop: main.y + Math.max(0, (main.height - (m.topHeaderTotal + matrixH)) / 2),
    rowHeaderW,
    infoPanelBox,
    legendBox,
  };
}

function buildColTickBoxes(
  m: MatrixMetrics,
  origin: { readonly cellsOriginX: number; readonly colTicksTop: number; readonly matrixW: number },
  cellSize: number,
  u: number,
): PrincipleRect[] {
  const pitch = cellSize + m.cellGap;
  const out: PrincipleRect[] = [];
  for (let c = 0; c < m.colCount; c++) {
    if (!m.colHeaderStaggered) {
      out.push({
        x: origin.cellsOriginX + c * pitch,
        y: origin.colTicksTop,
        width: cellSize,
        height: m.colTicksH,
      });
      continue;
    }
    const centerX = origin.cellsOriginX + c * pitch + cellSize / 2;
    const maxHalf = Math.min(
      pitch - 3 * u,
      centerX - origin.cellsOriginX,
      origin.cellsOriginX + origin.matrixW - centerX,
    );
    const w = Math.min(origin.matrixW, Math.max(cellSize / 2, maxHalf) * 2);
    const x = Math.max(
      origin.cellsOriginX,
      Math.min(origin.cellsOriginX + origin.matrixW - w, centerX - w / 2),
    );
    const y = origin.colTicksTop + (c % 2) * (m.colTickRowH + m.colTickRowGap);
    out.push({ x, y, width: w, height: m.colTickRowH });
  }
  return out;
}

function buildCellAndRegionBoxes(
  m: MatrixMetrics,
  origin: { readonly cellsOriginX: number; readonly cellsOriginY: number },
  cellSize: number,
  regions: PrincipleMatrixGridProps['regions'],
) {
  const pitch = cellSize + m.cellGap;
  const cellBoxes: PrincipleRect[][] = [];
  for (let r = 0; r < m.rowCount; r++) {
    const rowArr: PrincipleRect[] = [];
    for (let c = 0; c < m.colCount; c++) {
      rowArr.push({
        x: origin.cellsOriginX + c * pitch,
        y: origin.cellsOriginY + r * pitch,
        width: cellSize,
        height: cellSize,
      });
    }
    cellBoxes.push(rowArr);
  }

  const regionBoxes: PrincipleRect[] = [];
  for (const reg of regions ?? []) {
    const r0 = Math.max(0, Math.min(m.rowCount - 1, reg.rowStart));
    const r1 = Math.max(r0, Math.min(m.rowCount - 1, reg.rowEnd));
    const c0 = Math.max(0, Math.min(m.colCount - 1, reg.colStart));
    const c1 = Math.max(c0, Math.min(m.colCount - 1, reg.colEnd));
    regionBoxes.push({
      x: origin.cellsOriginX + c0 * pitch,
      y: origin.cellsOriginY + r0 * pitch,
      width: (c1 - c0 + 1) * cellSize + (c1 - c0) * m.cellGap,
      height: (r1 - r0 + 1) * cellSize + (r1 - r0) * m.cellGap,
    });
  }
  return { cellBoxes, regionBoxes };
}

/** 结合网格布局与放置策略生成完整的 `MatrixGridLayout`。 */
export function buildMatrixGridLayout(
  grid: PrincipleLayoutGrid,
  props: MatrixLayoutProps,
): MatrixGridLayout {
  const m = buildMatrixMetrics(grid, props);
  const p = grid.portrait ? placePortraitMatrix(grid, m) : placeLandscapeMatrix(grid, m);
  const u = grid.unit;
  const pitch = p.cellSize + m.cellGap;
  const cellsOriginX = p.blockLeft + p.rowHeaderW + m.rowHeaderGap;
  const colTicksTop = p.blockTop + m.colLabelH;
  const cellsOriginY = colTicksTop + m.colTicksH + m.colHeaderGap;
  const matrixW = m.colCount * p.cellSize + (m.colCount - 1) * m.cellGap;
  const matrixH = m.rowCount * p.cellSize + (m.rowCount - 1) * m.cellGap;
  const rowLabelH = Math.min(m.colTicksH, Math.round(34 * u));

  const rowTickBoxes: PrincipleRect[] = [];
  for (let r = 0; r < m.rowCount; r++) {
    rowTickBoxes.push({
      x: p.blockLeft,
      y: cellsOriginY + r * pitch,
      width: p.rowHeaderW,
      height: p.cellSize,
    });
  }
  const colTickBoxes = buildColTickBoxes(m, { cellsOriginX, colTicksTop, matrixW }, p.cellSize, u);
  const { cellBoxes, regionBoxes } = buildCellAndRegionBoxes(
    m,
    { cellsOriginX, cellsOriginY },
    p.cellSize,
    props.regions,
  );

  return {
    grid,
    header: grid.header,
    gridFrame: {
      x: p.blockLeft,
      y: p.blockTop,
      width: p.rowHeaderW + m.rowHeaderGap + matrixW,
      height: cellsOriginY + matrixH - p.blockTop,
    },
    rowLabelBox: props.rowLabel
      ? {
          x: p.blockLeft,
          y: cellsOriginY - m.colHeaderGap - rowLabelH,
          width: p.rowHeaderW,
          height: rowLabelH,
        }
      : null,
    colLabelBox: props.colLabel
      ? { x: cellsOriginX, y: p.blockTop, width: matrixW, height: m.colLabelH }
      : null,
    rowTickBoxes,
    colTickBoxes,
    colHeaderStaggered: m.colHeaderStaggered,
    cellSize: p.cellSize,
    cellGap: m.cellGap,
    cellBoxes,
    regionBoxes,
    infoPanelBox: p.infoPanelBox,
    legendBox: p.legendBox,
    primaryFontPx: m.primaryFontPx,
    secondaryFontPx: m.secondaryFontPx,
    axisFontPx: Math.round(Math.max(24 * u, Math.min(30 * u, p.cellSize * 0.44))),
    cellFontPx: Math.round(Math.max(24 * u, Math.min(42 * u, p.cellSize * 0.46))),
  };
}
