import type { Pose } from 'actrig';
import { draw, type DrawOptions } from 'actrig/canvas';

export type DrawActors = (poses: readonly Pose[], options?: DrawOptions) => void;

/** ActRig 会重置变换、清屏并回写像素。每个宿主复用自己的透明层，避免覆盖场景底图。 */
export class ActorLayer {
  private context: CanvasRenderingContext2D | null = null;

  composite(
    target: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    size: { width: number; height: number },
  ): DrawActors {
    return (poses, options) => {
      this.context ??= document
        .createElement('canvas')
        .getContext('2d', { willReadFrequently: true });
      if (!this.context) throw new Error('无法创建人物绘图层');
      const { canvas } = this.context;
      // 逐帧与预览降采样共用逻辑坐标，深度缓冲只按本次实际像素分配。
      if (canvas.width !== target.canvas.width) canvas.width = target.canvas.width;
      if (canvas.height !== target.canvas.height) canvas.height = target.canvas.height;
      draw(this.context, poses, { background: 'transparent', ...options });
      target.drawImage(canvas, 0, 0, size.width, size.height);
    };
  }

  dispose() {
    if (this.context) this.context.canvas.width = 0;
    this.context = null;
  }
}
