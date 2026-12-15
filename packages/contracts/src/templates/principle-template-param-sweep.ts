import { z } from 'zod';
import { PrincipleBeatsSchema } from './principle-template-base.js';
import {
  PrincipleSweepFormulaSchema,
  PrincipleSweepMarkerSchema,
  PrincipleSweepSeriesSchema,
  PrincipleSweepXAxisSchema,
  PrincipleSweepYAxisSchema,
} from './principle-template-param-sweep-parts.js';

export {
  PrincipleSweepFormulaObjectSchema,
  PrincipleSweepFormulaSchema,
  PrincipleSweepMarkerSchema,
  PrincipleSweepPointSchema,
  PrincipleSweepSeriesSchema,
  PrincipleSweepXAxisSchema,
  PrincipleSweepYAxisSchema,
  type PrincipleSweepFormula,
} from './principle-template-param-sweep-parts.js';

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

const EPS = 1e-9;

function outOfRange(value: number, min: number, max: number): boolean {
  return value < min - EPS || value > max + EPS;
}

function validateSweepMarker(
  marker: z.infer<typeof PrincipleSweepMarkerSchema> | undefined,
  bounds: { min: number; max: number; seriesCount: number },
  ctx: z.RefinementCtx,
): void {
  if (!marker) return;
  if (outOfRange(marker.from, bounds.min, bounds.max)) {
    ctx.addIssue({
      code: 'custom',
      path: ['marker', 'from'],
      message: `游标起点（${marker.from}）超出横轴范围 [${bounds.min}, ${bounds.max}]`,
    });
  }
  if (outOfRange(marker.to, bounds.min, bounds.max)) {
    ctx.addIssue({
      code: 'custom',
      path: ['marker', 'to'],
      message: `游标终点（${marker.to}）超出横轴范围 [${bounds.min}, ${bounds.max}]`,
    });
  }
  if (marker.seriesIndex !== undefined && marker.seriesIndex >= bounds.seriesCount) {
    ctx.addIssue({
      code: 'custom',
      path: ['marker', 'seriesIndex'],
      message: `游标绑定的曲线下标（${marker.seriesIndex}）超出 series 数量（共 ${bounds.seriesCount} 条）`,
    });
  }
}

function validateSweepAnnotations(
  annotations: z.infer<typeof PrincipleSweepAnnotationsSchema> | undefined,
  bounds: { min: number; max: number; seriesCount: number },
  ctx: z.RefinementCtx,
): void {
  annotations?.points?.forEach((pt, idx) => {
    if (outOfRange(pt.x, bounds.min, bounds.max)) {
      ctx.addIssue({
        code: 'custom',
        path: ['annotations', 'points', idx, 'x'],
        message: `第 ${idx + 1} 个点标注的 x=${pt.x} 超出横轴范围 [${bounds.min}, ${bounds.max}]`,
      });
    }
    if (pt.seriesIndex !== undefined && pt.seriesIndex >= bounds.seriesCount) {
      ctx.addIssue({
        code: 'custom',
        path: ['annotations', 'points', idx, 'seriesIndex'],
        message: `第 ${idx + 1} 个点标注的 seriesIndex（${pt.seriesIndex}）超出 series 数量（共 ${bounds.seriesCount} 条）`,
      });
    }
  });
  annotations?.bands?.forEach((band, idx) => {
    if (outOfRange(band.from, bounds.min, bounds.max)) {
      ctx.addIssue({
        code: 'custom',
        path: ['annotations', 'bands', idx, 'from'],
        message: `第 ${idx + 1} 个区间带起点（${band.from}）超出横轴范围 [${bounds.min}, ${bounds.max}]`,
      });
    }
    if (outOfRange(band.to, bounds.min, bounds.max)) {
      ctx.addIssue({
        code: 'custom',
        path: ['annotations', 'bands', idx, 'to'],
        message: `第 ${idx + 1} 个区间带终点（${band.to}）超出横轴范围 [${bounds.min}, ${bounds.max}]`,
      });
    }
  });
}

/**
 * 原理模板：`principle_param_sweep`（参数扫描曲线）严格参数 Schema。
 * 仅接受显式点列，不做任何表达式求值，确保绝对安全与帧确定性。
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
    const bounds = { min: props.xAxis.min, max: props.xAxis.max, seriesCount: props.series.length };
    props.series.forEach((s, sIdx) => {
      s.points.forEach((pt, pIdx) => {
        if (outOfRange(pt[0], bounds.min, bounds.max)) {
          ctx.addIssue({
            code: 'custom',
            path: ['series', sIdx, 'points', pIdx, 0],
            message: `第 ${sIdx + 1} 条曲线第 ${pIdx + 1} 个点的 x=${pt[0]} 超出横轴范围 [${bounds.min}, ${bounds.max}]`,
          });
        }
      });
    });
    validateSweepMarker(props.marker, bounds, ctx);
    validateSweepAnnotations(props.annotations, bounds, ctx);
  })
  .describe('参数扫描曲线原理模板参数');

/** 参数扫描曲线校验后的强类型参数。 */
export type PrincipleParamSweepProps = z.infer<typeof PrincipleParamSweepPropsSchema>;
