import { TICKS_PER_SECOND, type RationalFps, type TickRange } from '../shared/time.js';
import type { TransitionSpec } from './composition.js';

type ClipTiming = { readonly trackId: string; readonly range: Readonly<TickRange> };

/**
 * 顺接从切点开始，最多占前镜时长与后镜扣除一帧后的较短者，窗口不足一帧按硬切处理。
 * 重叠转场仍只用实际交集。画面、内联重音、审片和时间轴均以此半开区间为准。
 */
export function transitionWindow(
  spec: Pick<TransitionSpec, 'kind' | 'durationTicks'>,
  from: ClipTiming | undefined,
  to: ClipTiming | undefined,
  fps: Readonly<RationalFps>,
): TickRange | undefined {
  if (!from || !to || from.trackId !== to.trackId || spec.kind === 'cut' || !spec.durationTicks)
    return;
  const a = from.range;
  const { startTick, endTick } = to.range;
  if (startTick > a.endTick || startTick < a.startTick) return;
  if (startTick < a.endTick) {
    const duration = Math.min(spec.durationTicks, a.endTick - startTick, endTick - startTick);
    return { startTick, endTick: startTick + duration };
  }
  // 非整数帧长向上取整，留给后镜的区间至少包含一个绝对帧起点。
  const frames = BigInt(fps.numerator);
  const frameTicks = Number(
    (BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator) + frames - 1n) / frames,
  );
  const duration = Math.min(
    spec.durationTicks,
    a.endTick - a.startTick,
    endTick - startTick - frameTicks,
  );
  if (duration < frameTicks) return;
  return { startTick, endTick: startTick + duration };
}
