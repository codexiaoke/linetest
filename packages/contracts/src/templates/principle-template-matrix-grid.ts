import { z } from 'zod';
import { PrincipleBeatsSchema } from './principle-template-base.js';

/** 矩阵网格单个格子的语义状态枚举。 */
export const PrincipleMatrixCellStateSchema = z
  .enum(['empty', 'active', 'masked', 'accepted', 'rejected', 'highlight'], {
    error: '格子状态必须为 empty、active、masked、accepted、rejected 或 highlight 之一',
  })
  .describe(
    '格子语义状态：empty 空白 / active 激活可见 / masked 掩码遮挡 / accepted 通过 / rejected 拒绝 / highlight 重点高亮',
  );
/** 矩阵网格单元格语义状态类型。 */
export type PrincipleMatrixCellState = z.infer<typeof PrincipleMatrixCellStateSchema>;

/**
 * 矩阵网格行简写字符到单元格状态的固定映射表。
 * 供契约校验与桌面端模板源码渲染共用，确保解析语义唯一。
 */
export const MATRIX_CELL_SHORTHAND_MAP: Readonly<Record<string, PrincipleMatrixCellState>> = {
  '.': 'empty',
  _: 'empty',
  '0': 'empty',
  '1': 'active',
  a: 'active',
  A: 'active',
  '#': 'active',
  x: 'masked',
  X: 'masked',
  '/': 'masked',
  '-': 'masked',
  m: 'masked',
  M: 'masked',
  v: 'accepted',
  V: 'accepted',
  '+': 'accepted',
  '✓': 'accepted',
  r: 'rejected',
  R: 'rejected',
  '!': 'rejected',
  '✗': 'rejected',
  '*': 'highlight',
  h: 'highlight',
  H: 'highlight',
};

/** 矩阵网格单元格对象形式（可在状态外附带简短格内文字）。 */
export const PrincipleMatrixCellObjectSchema = z
  .strictObject({
    state: PrincipleMatrixCellStateSchema,
    text: z
      .string({ error: '格内文本 text 必须为字符串' })
      .trim()
      .min(1, '格内文本 text 若提供则不能为空')
      .max(6, '格内文本 text 长度不能超过 6 字')
      .optional()
      .describe('可选格内短文本（建议 1–4 字符），提供后替代默认状态符号'),
  })
  .describe('带可选短文本的矩阵单元格定义');

/** 矩阵网格单元格输入形式：直接传状态枚举，或传带可选短文本的对象。 */
export const PrincipleMatrixCellInputSchema = z.union(
  [PrincipleMatrixCellStateSchema, PrincipleMatrixCellObjectSchema],
  {
    error: '单元格必须为合法状态枚举或包含 state（及可选 text）的对象',
  },
);

/** 矩阵高亮分区的语义色调。 */
export const PrincipleMatrixRegionToneSchema = z
  .enum(['accent', 'positive', 'negative', 'warning', 'info'], {
    error: 'tone 必须为 accent、positive、negative、warning 或 info 之一',
  })
  .describe('分区高亮色调：accent 强调 / positive 正向 / negative 警示 / warning 聚焦 / info 信息');

/** 矩阵矩形分区高亮与注释定义。 */
export const PrincipleMatrixRegionSchema = z
  .strictObject({
    rowStart: z
      .int({ error: 'rowStart 必须为整数' })
      .min(0, 'rowStart 不能小于 0')
      .describe('分区起始行下标（从 0 开始，含）'),
    rowEnd: z
      .int({ error: 'rowEnd 必须为整数' })
      .min(0, 'rowEnd 不能小于 0')
      .describe('分区结束行下标（从 0 开始，含）'),
    colStart: z
      .int({ error: 'colStart 必须为整数' })
      .min(0, 'colStart 不能小于 0')
      .describe('分区起始列下标（从 0 开始，含）'),
    colEnd: z
      .int({ error: 'colEnd 必须为整数' })
      .min(0, 'colEnd 不能小于 0')
      .describe('分区结束列下标（从 0 开始，含）'),
    label: z
      .string({ error: 'label 必须为字符串' })
      .trim()
      .min(1, '分区标题 label 不能为空')
      .max(24, '分区标题 label 长度不能超过 24 字')
      .describe('分区高亮主标题，例如「验「转」」或「KV 分块命中」'),
    note: z
      .string({ error: 'note 必须为字符串' })
      .trim()
      .min(1, '分区注释 note 若提供则不能为空')
      .max(48, '分区注释 note 长度不能超过 48 字')
      .optional()
      .describe('可选分区解释说明，揭示到该分区时展示在信息面板中'),
    tone: PrincipleMatrixRegionToneSchema.optional(),
  })
  .describe('矩阵矩形范围高亮与注释定义');

/** 矩阵网格逐步揭示顺序枚举。 */
export const PrincipleMatrixStepsSchema = z
  .enum(['row', 'col', 'diagonal', 'region'], {
    error: 'steps 必须为 row、col、diagonal 或 region 之一',
  })
  .describe(
    '揭示顺序：row 按行逐步点亮 / col 按列逐步点亮 / diagonal 按反对角线推进 / region 按分区依次聚焦',
  );
/** 矩阵网格揭示顺序类型。 */
export type PrincipleMatrixSteps = z.infer<typeof PrincipleMatrixStepsSchema>;

const LegendLabelSchema = z
  .string({ error: '图例说明必须为字符串' })
  .trim()
  .min(1, '图例说明若提供则不能为空')
  .max(16, '图例说明长度不能超过 16 字');

/** 矩阵网格自定义状态图例映射（仅允许登记合法单元格状态键）。 */
export const PrincipleMatrixLegendSchema = z
  .strictObject({
    empty: LegendLabelSchema.optional(),
    active: LegendLabelSchema.optional(),
    masked: LegendLabelSchema.optional(),
    accepted: LegendLabelSchema.optional(),
    rejected: LegendLabelSchema.optional(),
    highlight: LegendLabelSchema.optional(),
  })
  .describe('可选状态到图例文字映射，省略时按网格实际出现的状态自动生成');

/**
 * 模板 `principle_matrix_grid`（矩阵 / 掩码网格）严格参数 Schema。
 *
 * 适用于注意力因果掩码、批量验收掩码、KV 缓存分块占用、权重稀疏矩阵等
 * 「行×列正方格 + 分区着色 + 逐步点亮」类原理镜头。
 *
 * `beats` 步骤映射：
 * - `steps: 'row'`（无 regions 时默认）：第 i 步点亮第 i 行（共 `rows.length` 步）；
 * - `steps: 'col'`：第 i 步点亮第 i 列（共 `cols.length` 步）；
 * - `steps: 'diagonal'`：第 k 步点亮满足 `r + c === k` 的对角线（共 `rows.length + cols.length - 1` 步）；
 * - `steps: 'region'`（提供 regions 时默认）：第 i 步聚焦并揭示 `regions[i]` 的框选与说明（共 `regions.length` 步）。
 */
export const PrincipleMatrixGridPropsSchema = z
  .strictObject({
    title: z
      .string({ error: 'title 必须为字符串' })
      .trim()
      .min(1, 'title 不能为空')
      .max(48, 'title 长度不能超过 48 字')
      .describe('画面顶部主标题，建议 4–18 字'),
    rowLabel: z
      .string({ error: 'rowLabel 必须为字符串' })
      .trim()
      .min(1, 'rowLabel 若提供则不能为空')
      .max(16, 'rowLabel 长度不能超过 16 字')
      .optional()
      .describe('可选行轴名称，例如「验哪格」或「Query」'),
    colLabel: z
      .string({ error: 'colLabel 必须为字符串' })
      .trim()
      .min(1, 'colLabel 若提供则不能为空')
      .max(16, 'colLabel 长度不能超过 16 字')
      .optional()
      .describe('可选列轴名称，例如「可见前文」或「Key」'),
    rows: z
      .array(
        z
          .string({ error: '行标签必须为字符串' })
          .trim()
          .min(1, '行标签不能为空')
          .max(12, '单个行标签长度不能超过 12 字'),
        { error: 'rows 必须为行标签字符串数组' },
      )
      .min(1, 'rows 至少需要 1 行')
      .max(12, 'rows 最多允许 12 行')
      .describe('1–12 个行标签（短文本）'),
    cols: z
      .array(
        z
          .string({ error: '列标签必须为字符串' })
          .trim()
          .min(1, '列标签不能为空')
          .max(12, '单个列标签长度不能超过 12 字'),
        { error: 'cols 必须为列标签字符串数组' },
      )
      .min(1, 'cols 至少需要 1 列')
      .max(12, 'cols 最多允许 12 列')
      .describe('1–12 个列标签（短文本）'),
    cells: z
      .union(
        [
          z
            .array(
              z.string({ error: 'cells 简写行必须为字符串' }).trim().min(1, 'cells 简写行不能为空'),
              { error: 'cells 必须为二维数组或每行简写字符串数组' },
            )
            .min(1, 'cells 至少需要 1 行')
            .max(12, 'cells 最多允许 12 行'),
          z
            .array(
              z
                .array(PrincipleMatrixCellInputSchema, {
                  error: 'cells 每一行必须为单元格数组',
                })
                .min(1, 'cells 每行至少需要 1 列')
                .max(12, 'cells 每行最多允许 12 列'),
              { error: 'cells 必须为二维数组或每行简写字符串数组' },
            )
            .min(1, 'cells 至少需要 1 行')
            .max(12, 'cells 最多允许 12 行'),
        ],
        { error: 'cells 必须为行×列二维数组或每行一个简写字符行数组' },
      )
      .describe(
        '按行给出的单元格状态：支持二维数组（元素为状态枚举或 { state, text }），或每行一串简写字符（空白自动忽略：.=empty, 1/a=active, x/m=masked, v/+=accepted, r/!=rejected, */h=highlight）',
      ),
    regions: z
      .array(PrincipleMatrixRegionSchema, { error: 'regions 必须为分区对象数组' })
      .min(1, 'regions 若提供则至少需要 1 个分区')
      .max(8, 'regions 最多允许 8 个分区')
      .optional()
      .describe('可选 1–8 个矩形高亮分区及短注释'),
    steps: PrincipleMatrixStepsSchema.optional(),
    legend: PrincipleMatrixLegendSchema.optional(),
    beats: PrincipleBeatsSchema.optional(),
  })
  .superRefine((data, ctx) => validateMatrixGrid(data, ctx))
  .describe('矩阵 / 掩码网格原理模板参数');

/** 矩阵 / 掩码网格模板校验后的参数类型。 */
export type PrincipleMatrixGridProps = z.infer<typeof PrincipleMatrixGridPropsSchema>;

function validateMatrixRow(
  row: string | readonly unknown[],
  rowIndex: number,
  colCount: number,
  ctx: z.RefinementCtx,
): void {
  if (typeof row === 'string') {
    const compact = Array.from(row.replace(/\s+/g, ''));
    if (compact.length !== colCount) {
      ctx.addIssue({
        code: 'custom',
        path: ['cells', rowIndex],
        message: `cells[${rowIndex}] 简写字符数（${compact.length}）必须与 cols 长度（${colCount}）一致`,
      });
    }
    const invalidIndex = compact.findIndex(
      (ch) => ch !== undefined && MATRIX_CELL_SHORTHAND_MAP[ch] === undefined,
    );
    if (invalidIndex >= 0) {
      const ch = compact[invalidIndex];
      ctx.addIssue({
        code: 'custom',
        path: ['cells', rowIndex],
        message: `cells[${rowIndex}] 第 ${invalidIndex + 1} 个字符 "${ch}" 不是合法状态简写（支持 ./_/0、1/a/#、x/m/-、v/+、r/!、*/h）`,
      });
    }
    return;
  }
  if (row.length !== colCount) {
    ctx.addIssue({
      code: 'custom',
      path: ['cells', rowIndex],
      message: `cells[${rowIndex}] 列数（${row.length}）必须与 cols 长度（${colCount}）一致`,
    });
  }
}

function validateMatrixRegion(
  region: z.infer<typeof PrincipleMatrixRegionSchema>,
  index: number,
  bounds: { rowCount: number; colCount: number },
  ctx: z.RefinementCtx,
): void {
  if (region.rowStart > region.rowEnd) {
    ctx.addIssue({
      code: 'custom',
      path: ['regions', index, 'rowEnd'],
      message: `regions[${index}] 的 rowEnd（${region.rowEnd}）不能小于 rowStart（${region.rowStart}）`,
    });
  }
  if (region.rowEnd >= bounds.rowCount) {
    ctx.addIssue({
      code: 'custom',
      path: ['regions', index, 'rowEnd'],
      message: `regions[${index}] 的 rowEnd（${region.rowEnd}）越界，最大有效行下标为 ${bounds.rowCount - 1}`,
    });
  }
  if (region.colStart > region.colEnd) {
    ctx.addIssue({
      code: 'custom',
      path: ['regions', index, 'colEnd'],
      message: `regions[${index}] 的 colEnd（${region.colEnd}）不能小于 colStart（${region.colStart}）`,
    });
  }
  if (region.colEnd >= bounds.colCount) {
    ctx.addIssue({
      code: 'custom',
      path: ['regions', index, 'colEnd'],
      message: `regions[${index}] 的 colEnd（${region.colEnd}）越界，最大有效列下标为 ${bounds.colCount - 1}`,
    });
  }
}

function validateMatrixGrid(
  data: {
    rows: readonly string[];
    cols: readonly string[];
    cells: readonly (string | readonly unknown[])[];
    steps?: string | undefined;
    regions?: readonly z.infer<typeof PrincipleMatrixRegionSchema>[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const rowCount = data.rows.length;
  const colCount = data.cols.length;
  if (data.cells.length !== rowCount) {
    ctx.addIssue({
      code: 'custom',
      path: ['cells'],
      message: `cells 行数（${data.cells.length}）必须与 rows 长度（${rowCount}）一致`,
    });
  }
  data.cells.forEach((row, r) => validateMatrixRow(row, r, colCount, ctx));
  if (data.steps === 'region' && (!data.regions || data.regions.length === 0)) {
    ctx.addIssue({
      code: 'custom',
      path: ['steps'],
      message: 'steps 为 "region" 时必须提供至少一个 regions 分区',
    });
  }
  data.regions?.forEach((region, i) =>
    validateMatrixRegion(region, i, { rowCount, colCount }, ctx),
  );
}
