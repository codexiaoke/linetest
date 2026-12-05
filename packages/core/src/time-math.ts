import {
  FrameIndexSchema,
  RationalFpsSchema,
  TickRangeSchema,
  TickSchema,
  TICKS_PER_SECOND,
  type FrameIndex,
  type RationalFps,
  type ResolvedTimeline,
  type Tick,
  type TickRange,
} from '@linetest/contracts';

function scale(fps: RationalFps) {
  RationalFpsSchema.parse(fps);
  return {
    ticks: BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator),
    frames: BigInt(fps.numerator),
  };
}

function safeInteger(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError('时间超出安全整数范围');
  return result;
}

/** 帧从理论边界上的首个整数 Tick 开始，两端均按绝对帧号向上取整；不足一个整数 Tick 的空区间不能表示。 */
export function frameToTickRange(frameIndex: FrameIndex, fps: RationalFps): TickRange {
  const frame = BigInt(FrameIndexSchema.parse(frameIndex));
  const { ticks, frames } = scale(fps);
  const boundary = (index: bigint) => safeInteger((index * ticks + frames - 1n) / frames);
  return TickRangeSchema.parse({ startTick: boundary(frame), endTick: boundary(frame + 1n) });
}

/** 返回包含该非负绝对 Tick 的帧号，计算与帧边界使用同一分数。 */
export function tickToFrameFloor(tick: Tick, fps: RationalFps): FrameIndex {
  const position = BigInt(FrameIndexSchema.parse(tick));
  const { ticks, frames } = scale(fps);
  return safeInteger((position * frames) / ticks);
}

/** 以帧起点采样，半开区间仅包含起点落在其中的帧；相邻片段不会共占切点帧。 */
export function tickRangeToFrameBounds(
  range: TickRange,
  fps: RationalFps,
): Pick<ResolvedTimeline['clips'][number], 'startFrame' | 'endFrame'> {
  TickRangeSchema.parse(range);
  const { ticks, frames } = scale(fps);
  const first = (tick: Tick) =>
    tick === 0 ? 0 : safeInteger(((BigInt(tick) - 1n) * frames) / ticks + 1n);
  return { startFrame: first(range.startTick), endFrame: first(range.endTick) };
}

/** 将有符号整数 Tick 换算成显示用毫秒。 */
export function ticksToMilliseconds(ticks: Tick): number {
  return TickSchema.parse(ticks) / (TICKS_PER_SECOND / 1000);
}

/** 毫秒舍入到最近整数 Tick，拒绝非有限数及超出安全范围的结果。 */
export function millisecondsToTicks(ms: number): Tick {
  const ticks = TickSchema.parse(Math.round(ms * (TICKS_PER_SECOND / 1000)));
  return ticks === 0 ? 0 : ticks;
}
