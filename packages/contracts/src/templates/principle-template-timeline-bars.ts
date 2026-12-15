import { z } from 'zod';
import { PrincipleBeatsSchema } from './principle-template-base.js';

/** 时间线单个时间段的语义类型枚举。 */
export const PrincipleTimelineSegmentKindSchema = z
  .enum(['compute', 'memory', 'idle', 'draft', 'verify', 'accepted', 'rejected'], {
    error: 'kind 必须为 compute、memory、idle、draft、verify、accepted 或 rejected 之一',
  })
  .describe(
    '时间段类型：compute 计算 / memory 访存 / idle 空闲或气泡 / draft 草稿 / verify 验收 / accepted 通过 / rejected 拒绝',
  );

/** 时间线单个时间段定义（时间为抽象单位，非视频秒数）。 */
export const PrincipleTimelineSegmentSchema = z
  .strictObject({
    start: z
      .number({ error: 'segment.start 必须为数字' })
      .finite('segment.start 必须为有限数字')
      .min(0, 'segment.start 不能小于 0')
      .describe('时间段起点（抽象时间单位，>= 0）'),
    end: z
      .number({ error: 'segment.end 必须为数字' })
      .finite('segment.end 必须为有限数字')
      .positive('segment.end 必须大于 0')
      .describe('时间段终点（抽象时间单位，必须严格大于 start）'),
    label: z
      .string({ error: 'segment.label 必须为字符串' })
      .trim()
      .min(1, 'segment.label 若提供则不能为空')
      .max(24, 'segment.label 长度不能超过 24 字')
      .optional()
      .describe('可选段内短标签，宽度不足时自动引出或隐藏，不溢出'),
    kind: PrincipleTimelineSegmentKindSchema,
  })
  .superRefine((seg, ctx) => {
    if (seg.end <= seg.start) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: `时间段终点（${seg.end}）必须严格大于起点（${seg.start}）`,
      });
    }
  })
  .describe('单条泳道中的单个时间段');

/** 单条时间线泳道定义（同一泳道内时间段不可重叠）。 */
export const PrincipleTimelineLaneSchema = z
  .strictObject({
    label: z
      .string({ error: 'lane.label 必须为字符串' })
      .trim()
      .min(1, 'lane.label 不能为空')
      .max(20, 'lane.label 长度不能超过 20 字')
      .describe('泳道名称，例如「GPU 计算」「HBM 访存」「串行解码」'),
    segments: z
      .array(PrincipleTimelineSegmentSchema, { error: 'lane.segments 必须为时间段数组' })
      .min(1, '每条泳道至少需要 1 个时间段')
      .max(16, '每条泳道最多允许 16 个时间段')
      .superRefine((segments, ctx) => {
        const sorted = segments
          .map((seg, index) => ({ seg, index }))
          .sort((a, b) => a.seg.start - b.seg.start || a.seg.end - b.seg.end);
        for (let i = 1; i < sorted.length; i++) {
          const prev = sorted[i - 1];
          const curr = sorted[i];
          if (prev && curr && curr.seg.start < prev.seg.end - 1e-9) {
            ctx.addIssue({
              code: 'custom',
              path: [curr.index, 'start'],
              message: `同一泳道内时间段重叠：第 ${curr.index + 1} 段起点（${curr.seg.start}）早于前一段终点（${prev.seg.end}）`,
            });
          }
        }
      })
      .describe('该泳道上的 1–16 个非重叠时间段'),
  })
  .describe('单条时间线泳道');

/** 可选横轴时间标尺配置（抽象时间单位，如 ms / 周期 / step）。 */
export const PrincipleTimelineAxisSchema = z
  .strictObject({
    label: z
      .string({ error: 'timeAxis.label 必须为字符串' })
      .trim()
      .min(1, 'timeAxis.label 若提供则不能为空')
      .max(24, 'timeAxis.label 长度不能超过 24 字')
      .optional()
      .describe('时间轴名称，缺省为「时间」'),
    unit: z
      .string({ error: 'timeAxis.unit 必须为字符串' })
      .trim()
      .min(1, 'timeAxis.unit 若提供则不能为空')
      .max(12, 'timeAxis.unit 长度不能超过 12 字')
      .optional()
      .describe('时间单位，例如「ms」「步」「周期」'),
    max: z
      .number({ error: 'timeAxis.max 必须为数字' })
      .finite('timeAxis.max 必须为有限数字')
      .positive('timeAxis.max 必须大于 0')
      .optional()
      .describe('可选时间轴上限；省略时按全部泳道最大终点自动取整'),
    ticks: z
      .array(
        z
          .number({ error: 'timeAxis.ticks 刻度必须为数字' })
          .finite('timeAxis.ticks 刻度必须为有限数字')
          .min(0, 'timeAxis.ticks 刻度不能小于 0'),
        { error: 'timeAxis.ticks 必须为数字数组' },
      )
      .min(2, 'timeAxis.ticks 至少需要 2 个刻度')
      .max(8, 'timeAxis.ticks 最多允许 8 个刻度')
      .optional()
      .describe('可选显式时间刻度（严格递增）；省略时自动取整生成'),
  })
  .superRefine((axis, ctx) => {
    if (axis.ticks) {
      for (let i = 1; i < axis.ticks.length; i++) {
        const prev = axis.ticks[i - 1];
        const curr = axis.ticks[i];
        if (prev !== undefined && curr !== undefined && curr <= prev) {
          ctx.addIssue({
            code: 'custom',
            path: ['ticks', i],
            message: `时间轴刻度必须严格递增，第 ${i + 1} 个刻度（${curr}）不能小于等于前一个（${prev}）`,
          });
        }
      }
      if (axis.max !== undefined) {
        const axisMax = axis.max;
        axis.ticks.forEach((tick, i) => {
          if (tick > axisMax + 1e-9) {
            ctx.addIssue({
              code: 'custom',
              path: ['ticks', i],
              message: `时间轴刻度（${tick}）不能超过上限（${axisMax}）`,
            });
          }
        });
      }
    }
  })
  .describe('时间轴标尺配置');

/** 上下两组泳道对比配置：与顶层 `lanes` 共用同一时间比例尺，自动计算总时长与加速比。 */
export const PrincipleTimelineCompareSchema = z
  .strictObject({
    baselineLabel: z
      .string({ error: 'compare.baselineLabel 必须为字符串' })
      .trim()
      .min(1, 'compare.baselineLabel 不能为空')
      .max(20, 'compare.baselineLabel 长度不能超过 20 字')
      .describe('上方基准组标题（对应顶层 lanes），例如「串行解码」'),
    compareLabel: z
      .string({ error: 'compare.compareLabel 必须为字符串' })
      .trim()
      .min(1, 'compare.compareLabel 不能为空')
      .max(20, 'compare.compareLabel 长度不能超过 20 字')
      .describe('下方对比组标题（对应 compare.lanes），例如「投机解码」'),
    lanes: z
      .array(PrincipleTimelineLaneSchema, { error: 'compare.lanes 必须为泳道数组' })
      .min(1, '对比组至少需要 1 条泳道')
      .max(4, '对比组最多允许 4 条泳道')
      .describe('对比组 1–4 条泳道（与顶层 lanes 合计最多 6 条，且严格共用同一时间比例尺）'),
    speedupLabel: z
      .string({ error: 'compare.speedupLabel 必须为字符串' })
      .trim()
      .min(1, 'compare.speedupLabel 若提供则不能为空')
      .max(16, 'compare.speedupLabel 长度不能超过 16 字')
      .optional()
      .describe('可选右侧加速比指标名，缺省为「加速比」'),
  })
  .describe('上下两组同比例尺对比配置');

/** 随时间扫过的竖直游标配置。 */
export const PrincipleTimelineCursorSchema = z
  .strictObject({
    from: z
      .number({ error: 'cursor.from 必须为数字' })
      .finite('cursor.from 必须为有限数字')
      .min(0, 'cursor.from 不能小于 0')
      .optional()
      .describe('游标起始时间（缺省 0）'),
    to: z
      .number({ error: 'cursor.to 必须为数字' })
      .finite('cursor.to 必须为有限数字')
      .positive('cursor.to 必须大于 0')
      .optional()
      .describe('游标终点时间（缺省为全图最大段终点）'),
    label: z
      .string({ error: 'cursor.label 必须为字符串' })
      .trim()
      .min(1, 'cursor.label 若提供则不能为空')
      .max(16, 'cursor.label 长度不能超过 16 字')
      .optional()
      .describe('可选游标头短标签，例如「时刻」'),
  })
  .superRefine((cursor, ctx) => {
    if (cursor.from !== undefined && cursor.to !== undefined && cursor.to <= cursor.from) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `游标终点（${cursor.to}）必须严格大于起点（${cursor.from}）`,
      });
    }
  })
  .describe('时间线扫动竖线游标');

/** 时间点标注（最多 4 条）。 */
export const PrincipleTimelineAnnotationSchema = z
  .strictObject({
    at: z
      .number({ error: '时间点标注 at 必须为数字' })
      .finite('时间点标注 at 必须为有限数字')
      .min(0, '时间点标注 at 不能小于 0')
      .describe('标注所在抽象时刻'),
    label: z
      .string({ error: '时间点标注 label 必须为字符串' })
      .trim()
      .min(1, '时间点标注 label 不能为空')
      .max(24, '时间点标注 label 长度不能超过 24 字')
      .describe('标注说明，例如「首字输出」或「流水线气泡」'),
    tone: z
      .enum(['accent', 'positive', 'warning', 'negative'], {
        error: 'tone 必须为 accent、positive、warning 或 negative 之一',
      })
      .optional()
      .describe('标注语义色调'),
  })
  .describe('单个时间点标注');

/** 时间线节拍揭示粒度：`lane` 按泳道/对比组揭示（默认），`segment` 按段全局顺序逐段揭示。 */
export const PrincipleTimelineStepModeSchema = z
  .enum(['lane', 'segment'], {
    error: 'stepMode 必须为 lane 或 segment 之一',
  })
  .describe(
    '节拍揭示粒度：lane 按泳道/对比组揭示（默认），segment 按全部泳道中的时间段全局顺序逐段揭示',
  );

/** 时间线节拍揭示粒度类型。 */
export type PrincipleTimelineStepMode = z.infer<typeof PrincipleTimelineStepModeSchema>;

/** 可选累计计时 HUD 配置：实时展示当前已揭示进度对应的累计时间。 */
export const PrincipleTimelineElapsedHudSchema = z
  .union(
    [
      z.boolean({ error: 'elapsedHud 必须为布尔值或配置对象' }),
      z.strictObject({
        show: z.boolean({ error: 'elapsedHud.show 必须为布尔值' }).optional(),
        label: z
          .string({ error: 'elapsedHud.label 必须为字符串' })
          .trim()
          .min(1, 'elapsedHud.label 若提供则不能为空')
          .max(16, 'elapsedHud.label 长度不能超过 16 字')
          .optional()
          .describe('可选累计计时 HUD 标签，缺省为「累计耗时」'),
      }),
    ],
    { error: 'elapsedHud 必须为布尔值或包含 show / label 的配置对象' },
  )
  .describe('可选累计计时 HUD：设为 true 或 { label } 在图卡顶栏实时显示当前已揭示的累计时间');

/** 累计计时 HUD 配置类型。 */
export type PrincipleTimelineElapsedHud = z.infer<typeof PrincipleTimelineElapsedHudSchema>;

/**
 * 原理模板：`principle_timeline_bars`（时间线 / 甘特条）严格参数 Schema。
 *
 * 适用于「谁在什么时候忙」类原理镜头（如串行解码 vs 投机解码、Prefill/Decode、GPU 计算与访存重叠、流水线并行气泡）。
 * 对比模式下两组严格共用同一时间比例尺，并由模板确定性计算总时长与加速比。
 */
export const PrincipleTimelineBarsPropsSchema = z
  .strictObject({
    title: z
      .string({ error: 'title 必须为字符串' })
      .trim()
      .min(1, 'title 不能为空')
      .max(48, 'title 长度不能超过 48 字')
      .describe('画面顶部主标题，建议 4–18 字'),
    lanes: z
      .array(PrincipleTimelineLaneSchema, { error: 'lanes 必须为泳道数组' })
      .min(1, 'lanes 至少需要 1 条泳道')
      .max(6, 'lanes 最多允许 6 条泳道')
      .describe('1–6 条泳道（对比模式下为上方基准组泳道，与 compare.lanes 合计不超过 6 条）'),
    timeAxis: PrincipleTimelineAxisSchema.optional(),
    compare: PrincipleTimelineCompareSchema.optional(),
    cursor: PrincipleTimelineCursorSchema.optional(),
    stepMode: PrincipleTimelineStepModeSchema.optional(),
    elapsedHud: PrincipleTimelineElapsedHudSchema.optional(),
    annotations: z
      .array(PrincipleTimelineAnnotationSchema, { error: 'annotations 必须为数组' })
      .max(4, '时间点标注最多允许 4 个')
      .optional()
      .describe('0–4 个关键时间点标注'),
    summary: z
      .string({ error: 'summary 必须为字符串' })
      .trim()
      .min(1, 'summary 若提供则不能为空')
      .max(48, 'summary 长度不能超过 48 字')
      .optional()
      .describe('可选结论栏文案，在最后一步揭示'),
    beats: PrincipleBeatsSchema.optional(),
  })
  .superRefine((props, ctx) => {
    if (props.compare) {
      const totalLanes = props.lanes.length + props.compare.lanes.length;
      if (totalLanes > 6) {
        ctx.addIssue({
          code: 'custom',
          path: ['compare', 'lanes'],
          message: `对比模式下基准组（${props.lanes.length} 条）与对比组（${props.compare.lanes.length} 条）泳道总数不能超过 6 条`,
        });
      }
    }

    if (props.timeAxis?.max !== undefined) {
      const axisMax = props.timeAxis.max;
      const checkLanes = (
        lanes: readonly { segments: readonly { end: number }[] }[],
        basePath: PropertyKey[],
      ) => {
        lanes.forEach((lane, lIdx) => {
          lane.segments.forEach((seg, sIdx) => {
            if (seg.end > axisMax + 1e-9) {
              ctx.addIssue({
                code: 'custom',
                path: [...basePath, lIdx, 'segments', sIdx, 'end'],
                message: `时间段终点（${seg.end}）超过 timeAxis.max（${axisMax}）`,
              });
            }
          });
        });
      };
      checkLanes(props.lanes, ['lanes']);
      if (props.compare) checkLanes(props.compare.lanes, ['compare', 'lanes']);

      if (props.cursor?.to !== undefined && props.cursor.to > axisMax + 1e-9) {
        ctx.addIssue({
          code: 'custom',
          path: ['cursor', 'to'],
          message: `游标终点（${props.cursor.to}）超过 timeAxis.max（${axisMax}）`,
        });
      }
      if (props.annotations) {
        props.annotations.forEach((ann, idx) => {
          if (ann.at > axisMax + 1e-9) {
            ctx.addIssue({
              code: 'custom',
              path: ['annotations', idx, 'at'],
              message: `第 ${idx + 1} 个时间点标注（${ann.at}）超过 timeAxis.max（${axisMax}）`,
            });
          }
        });
      }
    }
  })
  .describe('时间线与甘特条原理模板参数');

/** 时间线/甘特条校验后的强类型参数。 */
export type PrincipleTimelineBarsProps = z.infer<typeof PrincipleTimelineBarsPropsSchema>;
export type PrincipleTimelineSegmentKind = z.infer<typeof PrincipleTimelineSegmentKindSchema>;
