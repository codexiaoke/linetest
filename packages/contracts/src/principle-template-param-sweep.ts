import { z } from 'zod';
import { PrincipleBeatsSchema } from './principle-template-base.js';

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
    if (axis.ticks) {
      for (let i = 0; i < axis.ticks.length; i++) {
        const tick = axis.ticks[i];
        if (tick === undefined) continue;
        if (tick < axis.min - 1e-9 || tick > axis.max + 1e-9) {
          ctx.addIssue({
            code: 'custom',
            path: ['ticks', i],
            message: `横轴刻度（${tick}）超出坐标范围 [${axis.min}, ${axis.max}]`,
          });
        }
        const prev = i > 0 ? axis.ticks[i - 1] : undefined;
        if (prev !== undefined && tick <= prev) {
          ctx.addIssue({
            code: 'custom',
            path: ['ticks', i],
            message: `横轴刻度必须严格递增，第 ${i + 1} 个刻度（${tick}）不能小于等于前一个（${prev}）`,
          });
        }
      }
    }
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
    if (axis.ticks) {
      for (let i = 1; i < axis.ticks.length; i++) {
        const prev = axis.ticks[i - 1];
        const curr = axis.ticks[i];
        if (prev !== undefined && curr !== undefined && curr <= prev) {
          ctx.addIssue({
            code: 'custom',
            path: ['ticks', i],
            message: `纵轴刻度必须严格递增，第 ${i + 1} 个刻度（${curr}）不能小于等于前一个（${prev}）`,
          });
        }
      }
    }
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

/** 参数扫描标注语义色调。 */
export const PrincipleSweepToneSchema = z
  .enum(['accent', 'positive', 'warning', 'negative', 'neutral'], {
    error: 'tone 必须为 accent、positive、warning、negative 或 neutral 之一',
  })
  .describe('标注语义色调');

/** 曲线关键点标注（如最优点、拐点）。 */
export const PrincipleSweepPointAnnotationSchema = z
  .strictObject({
    x: z
      .number({ error: '点标注 x 必须为数字' })
      .finite('点标注 x 必须为有限数字')
      .describe('标注点横坐标 x'),
    y: z
      .number({ error: '点标注 y 必须为数字' })
      .finite('点标注 y 必须为有限数字')
      .optional()
      .describe('可选纵坐标 y；省略时自动在对应曲线上线性插值求得'),
    seriesIndex: z
      .int({ error: '点标注 seriesIndex 必须为整数' })
      .min(0, '点标注 seriesIndex 不能小于 0')
      .max(2, '点标注 seriesIndex 不能超过 2')
      .optional()
      .describe('附着曲线下标（缺省为 0）'),
    label: z
      .string({ error: '点标注 label 必须为字符串' })
      .trim()
      .min(1, '点标注 label 不能为空')
      .max(24, '点标注 label 长度不能超过 24 字')
      .describe('标注文案，例如「最优 k = 4」'),
    tone: PrincipleSweepToneSchema.optional(),
  })
  .describe('关键点标注');

/** 横轴区间带标注（如收益递减区、安全区、内存瓶颈区）。 */
export const PrincipleSweepBandAnnotationSchema = z
  .strictObject({
    from: z
      .number({ error: '区间带 from 必须为数字' })
      .finite('区间带 from 必须为有限数字')
      .describe('区间带起始横坐标'),
    to: z
      .number({ error: '区间带 to 必须为数字' })
      .finite('区间带 to 必须为有限数字')
      .describe('区间带结束横坐标，必须大于 from'),
    label: z
      .string({ error: '区间带 label 必须为字符串' })
      .trim()
      .min(1, '区间带 label 不能为空')
      .max(24, '区间带 label 长度不能超过 24 字')
      .describe('区间带名称，例如「收益递减区」'),
    tone: PrincipleSweepToneSchema.optional(),
  })
  .superRefine((band, ctx) => {
    if (band.to <= band.from) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `区间带终点（${band.to}）必须严格大于起点（${band.from}）`,
      });
    }
  })
  .describe('横轴区间带标注');

/** 参数扫描曲线的标注集合：点标注与区间带各最多 4 条。 */
export const PrincipleSweepAnnotationsSchema = z
  .strictObject({
    points: z
      .array(PrincipleSweepPointAnnotationSchema, { error: 'annotations.points 必须为数组' })
      .max(4, '点标注最多允许 4 个')
      .optional()
      .describe('关键点标注列表（0–4 个）'),
    bands: z
      .array(PrincipleSweepBandAnnotationSchema, { error: 'annotations.bands 必须为数组' })
      .max(4, '区间带标注最多允许 4 个')
      .optional()
      .describe('横轴区间带标注列表（0–4 个）'),
  })
  .describe('点标注与区间带集合');

/**
 * 原理模板：`principle_param_sweep`（参数扫描曲线）严格参数 Schema。
 *
 * 适用于「参数变化 → 指标如何演化」类原理镜头（如草稿长度与加速比、batch size 与吞吐、学习率与 loss）。
 * 仅接受显式点列，不做任何表达式求值，确保绝对安全与帧确定性。
 * `beats` 步骤映射：第 0 步坐标轴；第 1..S 步逐条按路径长度描线；若有 `marker` 则下一步游标扫动；若有 `annotations` 则最后一步揭示区间带与点标注。
 */
export const PrincipleParamSweepPropsSchema = z
  .strictObject({
    title: z
      .string({ error: 'title 必须为字符串' })
      .trim()
      .min(1, 'title 不能为空')
      .max(48, 'title 长度不能超过 48 字')
      .describe('画面顶部主标题，建议 4–18 字'),
    xAxis: PrincipleSweepXAxisSchema,
    yAxis: PrincipleSweepYAxisSchema,
    series: z
      .array(PrincipleSweepSeriesSchema, { error: 'series 必须为曲线数组' })
      .min(1, 'series 至少需要 1 条曲线')
      .max(3, 'series 最多允许 3 条曲线')
      .describe('1–3 条参数扫描曲线（自动分配主题派生色盲友好配色、线型与端点形状）'),
    marker: PrincipleSweepMarkerSchema.optional(),
    formula: PrincipleSweepFormulaSchema.optional(),
    annotations: PrincipleSweepAnnotationsSchema.optional(),
    beats: PrincipleBeatsSchema.optional(),
  })
  .superRefine((props, ctx) => {
    const { min: xMin, max: xMax } = props.xAxis;
    const eps = 1e-9;

    props.series.forEach((s, sIdx) => {
      s.points.forEach((pt, pIdx) => {
        if (pt[0] < xMin - eps || pt[0] > xMax + eps) {
          ctx.addIssue({
            code: 'custom',
            path: ['series', sIdx, 'points', pIdx, 0],
            message: `第 ${sIdx + 1} 条曲线第 ${pIdx + 1} 个点的 x=${pt[0]} 超出横轴范围 [${xMin}, ${xMax}]`,
          });
        }
      });
    });

    if (props.marker) {
      if (props.marker.from < xMin - eps || props.marker.from > xMax + eps) {
        ctx.addIssue({
          code: 'custom',
          path: ['marker', 'from'],
          message: `游标起点（${props.marker.from}）超出横轴范围 [${xMin}, ${xMax}]`,
        });
      }
      if (props.marker.to < xMin - eps || props.marker.to > xMax + eps) {
        ctx.addIssue({
          code: 'custom',
          path: ['marker', 'to'],
          message: `游标终点（${props.marker.to}）超出横轴范围 [${xMin}, ${xMax}]`,
        });
      }
      if (
        props.marker.seriesIndex !== undefined &&
        props.marker.seriesIndex >= props.series.length
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['marker', 'seriesIndex'],
          message: `游标绑定的曲线下标（${props.marker.seriesIndex}）超出 series 数量（共 ${props.series.length} 条）`,
        });
      }
    }

    if (props.annotations?.points) {
      props.annotations.points.forEach((pt, idx) => {
        if (pt.x < xMin - eps || pt.x > xMax + eps) {
          ctx.addIssue({
            code: 'custom',
            path: ['annotations', 'points', idx, 'x'],
            message: `第 ${idx + 1} 个点标注的 x=${pt.x} 超出横轴范围 [${xMin}, ${xMax}]`,
          });
        }
        if (pt.seriesIndex !== undefined && pt.seriesIndex >= props.series.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['annotations', 'points', idx, 'seriesIndex'],
            message: `第 ${idx + 1} 个点标注的 seriesIndex（${pt.seriesIndex}）超出 series 数量（共 ${props.series.length} 条）`,
          });
        }
      });
    }

    if (props.annotations?.bands) {
      props.annotations.bands.forEach((band, idx) => {
        if (band.from < xMin - eps || band.from > xMax + eps) {
          ctx.addIssue({
            code: 'custom',
            path: ['annotations', 'bands', idx, 'from'],
            message: `第 ${idx + 1} 个区间带起点（${band.from}）超出横轴范围 [${xMin}, ${xMax}]`,
          });
        }
        if (band.to < xMin - eps || band.to > xMax + eps) {
          ctx.addIssue({
            code: 'custom',
            path: ['annotations', 'bands', idx, 'to'],
            message: `第 ${idx + 1} 个区间带终点（${band.to}）超出横轴范围 [${xMin}, ${xMax}]`,
          });
        }
      });
    }
  })
  .describe('参数扫描曲线原理模板参数');

/** 参数扫描曲线校验后的强类型参数。 */
export type PrincipleParamSweepProps = z.infer<typeof PrincipleParamSweepPropsSchema>;
