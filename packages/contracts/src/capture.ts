import { z } from 'zod';
import { IdSchema } from './fields.js';
import { TickRangeSchema, TickSchema } from './time.js';

/** 原生窗口枚举只向工作台公开标识、标题与以点为单位的尺寸。 */
export const CaptureWindowSchema = z.strictObject({
  windowId: z.int().positive(),
  appName: z.string(),
  title: z.string(),
  width: z.int().positive(),
  height: z.int().positive(),
});
/** 点击时刻相对原片首帧，坐标相对视频内容左上角。 */
export const CaptureClickSchema = z.strictObject({
  tick: TickSchema.nonnegative(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
/** 原片的事件旁车，旧作品可缺帧率、时长与等待区间。 */
export const CaptureEventsSchema = z.strictObject({
  schemaVersion: z.literal(1).default(1),
  fps: z.number().positive().optional(),
  durationTicks: TickSchema.nonnegative().optional(),
  clicks: z.array(CaptureClickSchema),
  idleSpans: z.array(TickRangeSchema).default([]),
});
/** 仅在原生工具确认首帧后发布录制状态；开始时间供工作台显示计时。 */
export const CaptureStateSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('idle') }),
  z.strictObject({
    status: z.literal('recording'),
    windowId: z.int().positive(),
    windowTitle: IdSchema,
    startedAtMs: z.int().nonnegative(),
  }),
]);
/** 可供创作者选择的系统窗口。 */
export type CaptureWindow = z.infer<typeof CaptureWindowSchema>;
/** 按原片时间轴记录的鼠标点击。 */
export type CaptureClick = z.infer<typeof CaptureClickSchema>;
/** 已校验的原片点击与静止区间。 */
export type CaptureEvents = z.infer<typeof CaptureEventsSchema>;
/** 工作台当前录制状态。 */
export type CaptureState = z.infer<typeof CaptureStateSchema>;
