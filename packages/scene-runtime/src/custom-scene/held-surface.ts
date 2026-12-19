import type { FrameSurface } from '../core/frame-types.js';

/** 转场延续阶段的前镜越过出点后执行失败时，退回片段最后一个合法帧重算。
 * 帧号、局部帧和秒数必须一起回到末帧，否则逐帧随机种子与时间不一致。 */
export function heldSurface(surface: FrameSurface): FrameSurface {
  const localFrame = surface.totalFrames - 1;
  return {
    ...surface,
    localFrame,
    frameIndex: surface.frameIndex - surface.localFrame + localFrame,
    timeSec: (localFrame * surface.fps.denominator) / surface.fps.numerator,
  };
}
