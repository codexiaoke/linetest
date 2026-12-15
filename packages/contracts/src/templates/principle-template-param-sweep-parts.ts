import { z } from 'zod';

/** 参数扫描曲线横轴定义：强制给定范围 `[min, max]` 与坐标名称，可选单位与显式刻度。 */
export const PrincipleSweepXAxisSchema = z
  .strictObject({
    label: z
      .string({ error: 'xAxis.label 必须为字符串' })
      .trim()
      .min(1, 'xAxis.label 不能为空')
      .max(24, 'xAxis.label 长度不能超过 24 字')
      .describe('横轴参数名称，例如「草稿长度 k」或「接受率 α」'),
    min: z
      .number({ error: 'xAxis.min 必须为数字' })
      .finite('xAxis.min 必须为有限数字')
      .describe('横轴下限'),
    max: z
      .number({ error: 'xAxis.max 必须为数字' })
      .finite('xAxis.max 必须为有限数字')
      .describe('横轴上限，必须大于 min'),
    unit: z
      .string({ error: 'xAxis.unit 必须为字符串' })
      .trim()
      .min(1, 'xAxis.unit 若提供则不能为空')
      .max(12, 'xAxis.unit 长度不能超过 12 字')
      .optional()
      .describe('可选横轴单位，例如「ms」或「%」'),
    ticks: z
      .array(
        z.number({ error: 'xAxis.ticks 刻度必须为数字' }).finite('xAxis.ticks 刻度必须为有限数字'),
        { error: 'xAxis.ticks 必须为数字数组' },
      )
      .min(2, 'xAxis.ticks 至少需要 2 个刻度')
      .max(8, 'xAxis.ticks 最多允许 8 个刻度')
      .optional()
      .describe('可选显式横轴刻度（严格递增且位于 [min, max] 内）；省略时自动取整生成'),
  })
  .superRefine((axis, ctx) => {
    if (axis.max <= axis.min) {
      ctx.addIssue({
        code: 'custom',
        path: ['max'],
        message: `横轴上限（${axis.max}）必须严格大于下限（${axis.min}）`,
      });
      return;
    }
    axis.ticks?.forEach((tick, i) => {
      if (tick < axis.min - 1e-9 || tick > axis.max + 1e-9) {
        ctx.addIssue({
          code: 'custom',
          path: ['ticks', i],
          message: `横轴刻度（${tick}）超出坐标范围 [${axis.min}, ${axis.max}]`,
        });
      }
      const prev = i > 0 ? axis.ticks?.[i - 1] : undefined;
      if (prev !== undefined && tick <= prev) {
        ctx.addIssue({
          code: 'custom',
          path: ['ticks', i],
          message: `横轴刻度必须严格递增，第 ${i + 1} 个刻度（${tick}）不能小于等于前一个（${prev}）`,
        });
      }
    });
  })
  .describe('横轴配置');

/** 参数扫描曲线纵轴定义：范围缺省时按点列自动取整到整洁刻度。 */
export const PrincipleSweepYAxisSchema = z
  .strictObject({
    label: z
      .string({ error: 'yAxis.label 必须为字符串' })
      .trim()
      .min(1, 'yAxis.label 不能为空')
      .max(24, 'yAxis.label 长度不能超过 24 字')
      .describe('纵轴指标名称，例如「加速比」或「吞吐量」'),
    min: z
      .number({ error: 'yAxis.min 必须为数字' })
      .finite('yAxis.min 必须为有限数字')
      .optional()
      .describe('可选纵轴下限；省略时按数据自动取整'),
    max: z
      .number({ error: 'yAxis.max 必须为数字' })
      .finite('yAxis.max 必须为有限数字')
      .optional()
      .describe('可选纵轴上限；省略时按数据自动取整'),
    unit: z
      .string({ error: 'yAxis.unit 必须为字符串' })
      .trim()
      .min(1, 'yAxis.unit 若提供则不能为空')
      .max(12, 'yAxis.unit 长度不能超过 12 字')
      .optional()
      .describe('可选纵轴单位，例如「×」或「tok/s」'),
    ticks: z
      .array(
        z.number({ error: 'yAxis.ticks 刻度必须为数字' }).finite('yAxis.ticks 刻度必须为有限数字'),
        { error: 'yAxis.ticks 必须为数字数组' },
      )
      .min(2, 'yAxis.ticks 至少需要 2 个刻度')
      .max(8, 'yAxis.ticks 最多允许 8 个刻度')
      .optional()
      .describe('可选显式纵轴刻度（严格递增）；省略时按范围自动取整生成'),
  })
  .superRefine((axis, ctx) => {
    if (axis.min !== undefined && axis.max !== undefined && axis.max <= axis.min) {
      ctx.addIssue({
        code: 'custom',
        path: ['max'],
        message: `纵轴上限（${axis.max}）必须严格大于下限（${axis.min}）`,
      });
    }
    axis.ticks?.forEach((curr, i) => {
      const prev = i > 0 ? axis.ticks?.[i - 1] : undefined;
      if (prev !== undefined && curr <= prev) {
        ctx.addIssue({
          code: 'custom',
          path: ['ticks', i],
          message: `纵轴刻度必须严格递增，第 ${i + 1} 个刻度（${curr}）不能小于等于前一个（${prev}）`,
        });
      }
    });
  })
  .describe('纵轴配置');

/** 参数扫描曲线单个坐标点 `[x, y]`。 */
export const PrincipleSweepPointSchema = z
  .tuple(
    [
      z.number({ error: '点坐标 x 必须为数字' }).finite('点坐标 x 必须为有限数字'),
      z.number({ error: '点坐标 y 必须为数字' }).finite('点坐标 y 必须为有限数字'),
    ],
    { error: '曲线点必须为 [x, y] 二元数字数组' },
  )
  .describe('曲线采样点 [x, y]');

/** 单条参数扫描曲线数据（仅接受显式点列，严禁表达式求值以保证安全与确定性）。 */
export const PrincipleSweepSeriesSchema = z
  .strictObject({
    label: z
      .string({ error: 'series.label 必须为字符串' })
      .trim()
      .min(1, 'series.label 不能为空')
      .max(24, 'series.label 长度不能超过 24 字')
      .describe('曲线图例名称，例如「α = 0.85」或「吞吐量」'),
    points: z
      .array(PrincipleSweepPointSchema, { error: 'series.points 必须为点列数组' })
      .min(2, '每条曲线至少需要 2 个采样点')
      .max(40, '每条曲线最多允许 40 个采样点')
      .superRefine((points, ctx) => {
        for (let i = 1; i < points.length; i++) {
          const prev = points[i - 1];
          const curr = points[i];
          if (prev && curr && curr[0] <= prev[0]) {
            ctx.addIssue({
              code: 'custom',
              path: [i, 0],
              message: `曲线点的 x 坐标必须严格单调递增，第 ${i + 1} 个点（x=${curr[0]}）不能小于等于前一个点（x=${prev[0]}）`,
            });
          }
        }
      })
      .describe('按 x 严格递增排列的 2–40 个 [x, y] 采样点'),
  })
  .describe('单条参数扫描曲线');

/** 沿曲线扫动的游标配置，实时展示当前 x 与对应曲线 y 读数。 */
export const PrincipleSweepMarkerSchema = z
  .strictObject({
    from: z
      .number({ error: 'marker.from 必须为数字' })
      .finite('marker.from 必须为有限数字')
      .describe('游标扫动起始 x 值'),
    to: z
      .number({ error: 'marker.to 必须为数字' })
      .finite('marker.to 必须为有限数字')
      .describe('游标扫动终止 x 值'),
    seriesIndex: z
      .int({ error: 'marker.seriesIndex 必须为整数' })
      .min(0, 'marker.seriesIndex 不能小于 0')
      .max(2, 'marker.seriesIndex 不能超过 2')
      .optional()
      .describe('主聚焦曲线下标（0–2，缺省为 0）'),
    label: z
      .string({ error: 'marker.label 必须为字符串' })
      .trim()
      .min(1, 'marker.label 若提供则不能为空')
      .max(20, 'marker.label 长度不能超过 20 字')
      .optional()
      .describe('可选游标参数短名，例如「k」或「α」；缺省沿用 xAxis.label'),
    syncWithCurve: z
      .boolean({ error: 'marker.syncWithCurve 必须为布尔值' })
      .optional()
      .describe('为 true 时游标与曲线描线同步推进（曲线随游标生长），默认 false（先描线再扫游标）'),
  })
  .describe('沿曲线扫动的实时读数游标');

/** 参数扫描侧栏静态公式说明块配置（对象形式，支持 `^` / `_` 上下标标记）。 */
export const PrincipleSweepFormulaObjectSchema = z
  .strictObject({
    label: z
      .string({ error: 'formula.label 必须为字符串' })
      .trim()
      .min(1, 'formula.label 若提供则不能为空')
      .max(24, 'formula.label 长度不能超过 24 字')
      .optional()
      .describe('可选公式卡片标题，缺省为「理论公式」'),
    expression: z
      .string({ error: 'formula.expression 必须为字符串' })
      .trim()
      .min(1, 'formula.expression 不能为空')
      .max(64, 'formula.expression 长度不能超过 64 字')
      .describe('静态公式表达式，支持 ^ / _ 上下标（如 E[N] = (1 − α^{k+1}) / (1 − α)）'),
    note: z
      .string({ error: 'formula.note 必须为字符串' })
      .trim()
      .min(1, 'formula.note 若提供则不能为空')
      .max(64, 'formula.note 长度不能超过 64 字')
      .optional()
      .describe('可选公式直观解释说明'),
  })
  .describe('侧栏静态公式说明块对象配置');

/** 参数扫描可选侧栏静态公式说明块：支持直接传公式字符串或 `{ label, expression, note }` 对象。 */
export const PrincipleSweepFormulaSchema = z
  .union(
    [
      z
        .string({ error: 'formula 必须为公式字符串或配置对象' })
        .trim()
        .min(1, 'formula 不能为空')
        .max(64, 'formula 长度不能超过 64 字'),
      PrincipleSweepFormulaObjectSchema,
    ],
    { error: 'formula 必须为非空公式字符串或包含 expression 的对象' },
  )
  .describe('可选侧栏静态公式说明块（支持 ^ / _ 上下标标记）');

/** 参数扫描静态公式配置类型。 */
export type PrincipleSweepFormula = z.infer<typeof PrincipleSweepFormulaSchema>;
