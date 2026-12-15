import {
  MATRIX_CELL_SHORTHAND_MAP,
  type PrincipleMatrixCellState,
  type PrincipleMatrixGridProps,
  type PrincipleMatrixSteps,
} from '@linetest/contracts';
import { computePrincipleLayout } from './principle-template-base.js';
import {
  buildMatrixGridLayout,
  type MatrixGridLayout,
  type MatrixLayoutProps,
} from './layouts/matrix-grid-geometry.js';
import matrixGridSource from './sources/matrix-grid.tpl.js?raw';

export type { MatrixGridLayout };

/** 规范化后的矩阵单元格定义（统一二维对象与字符串简写输入）。 */
export interface NormalizedMatrixCell {
  readonly state: PrincipleMatrixCellState;
  readonly text?: string;
}

function normalizeMatrixCellEntry(entry: unknown): NormalizedMatrixCell {
  if (typeof entry === 'string') {
    return { state: entry as PrincipleMatrixCellState };
  }
  if (entry && typeof entry === 'object' && 'state' in entry) {
    const obj = entry as { readonly state: PrincipleMatrixCellState; readonly text?: string };
    return { state: obj.state, ...(obj.text ? { text: obj.text } : {}) };
  }
  return { state: 'empty' };
}

function normalizeMatrixRow(
  rawRow: PrincipleMatrixGridProps['cells'][number] | undefined,
  colCount: number,
): NormalizedMatrixCell[] {
  const rowCells: NormalizedMatrixCell[] = [];
  if (typeof rawRow === 'string') {
    const chars = Array.from(rawRow.replace(/\s+/g, ''));
    for (let c = 0; c < colCount; c++) {
      const ch = chars[c] ?? '.';
      rowCells.push({ state: MATRIX_CELL_SHORTHAND_MAP[ch] ?? 'empty' });
    }
    return rowCells;
  }
  if (Array.isArray(rawRow)) {
    for (let c = 0; c < colCount; c++) {
      rowCells.push(normalizeMatrixCellEntry(rawRow[c]));
    }
    return rowCells;
  }
  for (let c = 0; c < colCount; c++) rowCells.push({ state: 'empty' });
  return rowCells;
}

/** 将 `cells`（二维数组或逐行简写字符串）归一化为 `rows × cols` 的标准单元格二维数组。 */
export function normalizeMatrixCells(
  props: Pick<PrincipleMatrixGridProps, 'rows' | 'cols' | 'cells'>,
): NormalizedMatrixCell[][] {
  const out: NormalizedMatrixCell[][] = [];
  for (let r = 0; r < props.rows.length; r++) {
    out.push(normalizeMatrixRow(props.cells[r], props.cols.length));
  }
  return out;
}

/** 解析矩阵模板实际生效的逐步揭示顺序：未显式传 `steps` 时，有分区按 `region`，否则按 `row`。 */
export function resolveMatrixStepMode(
  props: Pick<PrincipleMatrixGridProps, 'steps' | 'regions'>,
): PrincipleMatrixSteps {
  if (props.steps) return props.steps;
  return props.regions && props.regions.length > 0 ? 'region' : 'row';
}

/** 返回 `principle_matrix_grid` 的规范节拍步数，供渲染与单测共用。 */
export function matrixGridStepCount(
  props: Pick<PrincipleMatrixGridProps, 'rows' | 'cols' | 'regions' | 'steps'>,
): number {
  const mode = resolveMatrixStepMode(props);
  if (mode === 'col') return Math.max(1, props.cols.length);
  if (mode === 'diagonal') return Math.max(1, props.rows.length + props.cols.length - 1);
  if (mode === 'region') return Math.max(1, props.regions?.length ?? 1);
  return Math.max(1, props.rows.length);
}

/**
 * 计算 `principle_matrix_grid` 横竖屏下所有关键元素的包围盒。
 */
export function computeMatrixGridLayout(
  width: number,
  height: number,
  props: MatrixLayoutProps,
): MatrixGridLayout {
  return buildMatrixGridLayout(computePrincipleLayout(width, height), props);
}

/** `principle_matrix_grid` 默认演示参数（用于元素库一键插入与离线自检，严格通过 Zod 校验）。 */
export const MATRIX_GRID_DEFAULT_PROPS: PrincipleMatrixGridProps = {
  title: '因果掩码：每格只看前文，并行算分布',
  rowLabel: '预测位置',
  colLabel: '输入前文',
  rows: ['明天', '转', '晴', '。', '下一词'],
  cols: ['原文', '明天', '转', '晴', '。'],
  cells: ['1 x x x x', '1 1 x x x', '1 1 1 x x', '1 1 1 1 x', '1 1 1 1 1'],
  regions: [
    {
      rowStart: 1,
      rowEnd: 1,
      colStart: 0,
      colEnd: 1,
      label: '验「转」',
      note: '仅可见原文与「明天」，当前位置及后文被遮挡',
      tone: 'accent',
    },
    {
      rowStart: 2,
      rowEnd: 2,
      colStart: 0,
      colEnd: 2,
      label: '验「晴」',
      note: '可见原文 +「明天」「转」，后文仍被因果掩码屏蔽',
      tone: 'warning',
    },
    {
      rowStart: 4,
      rowEnd: 4,
      colStart: 0,
      colEnd: 4,
      label: '全收后预测下一词',
      note: '同一趟前向计算同时产出五个位置的完整分布',
      tone: 'positive',
    },
  ],
  steps: 'region',
  legend: {
    active: '可见前文',
    masked: '掩码遮挡',
  },
};

/** `principle_matrix_grid` 的 Canvas 2D 模板主体源码（拼接在 `PRINCIPLE_SHARED_PRELUDE` 之后）。 */
export const MATRIX_GRID_TEMPLATE_BODY = matrixGridSource;
