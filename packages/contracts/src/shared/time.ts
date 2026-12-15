import { z } from 'zod';

/** 一秒固定六万刻度，分数帧率从绝对帧号换算，避免逐帧舍入累积。 */
export const TICKS_PER_SECOND = 60_000;
/** 安全整数刻度，语义偏移允许为负，绝对位置另行约束。 */
export const TickSchema = z.int();
/** 从零开始的绝对帧号。 */
export const FrameIndexSchema = z.int().nonnegative();
/** 每帧至少占一个整数 Tick；直接比较有理数，避免上界附近的浮点误差。 */
export const RationalFpsSchema = z
  .strictObject({
    numerator: z.int().positive(),
    denominator: z.int().positive(),
  })
  .refine(
    (fps) => BigInt(fps.numerator) <= BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator),
    '帧率不能超过每秒六万帧',
  );
/** 作品及导出可选的常用有理数帧率。 */
export const FPS_PRESETS = [
  { numerator: 24, denominator: 1 },
  { numerator: 25, denominator: 1 },
  { numerator: 30, denominator: 1 },
  { numerator: 60, denominator: 1 },
  { numerator: 24000, denominator: 1001 },
] as const satisfies readonly RationalFps[];
/** 横版与竖版共用时间轴，布局可分别覆盖。 */
export const AspectRatioSchema = z.enum(['16:9', '9:16']);
/** 绝对刻度区间采用左闭右开形式，空区间没有可播放的帧。 */
export const TickRangeSchema = z
  .strictObject({ startTick: TickSchema.nonnegative(), endTick: TickSchema.positive() })
  .refine((range) => range.endTick > range.startTick, {
    path: ['endTick'],
    message: '结束刻度必须晚于开始刻度',
  });

/** 通过校验的整数时间刻度。 */
export type Tick = z.infer<typeof TickSchema>;
/** 从零开始的帧索引。 */
export type FrameIndex = z.infer<typeof FrameIndexSchema>;
/** 有理数表示的每秒帧数。 */
export type RationalFps = z.infer<typeof RationalFpsSchema>;
/** 成片画幅。 */
export type AspectRatio = z.infer<typeof AspectRatioSchema>;
/** 以刻度表示的半开播放区间。 */
export type TickRange = z.infer<typeof TickRangeSchema>;
