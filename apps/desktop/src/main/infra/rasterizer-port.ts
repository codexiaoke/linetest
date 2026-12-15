import type { FrameViewport } from '@linetest/scene-runtime';
import type { OffscreenControls } from '../../offscreen/protocol.js';
export type { OffscreenControls };

/** 离屏页面受控过程调用签名，供构图检测等非导出子域经基础设施端口调用离屏页。 */
export type OffscreenPageCaller = <K extends keyof OffscreenControls>(
  method: K,
  ...args: Parameters<OffscreenControls[K]>
) => Promise<Awaited<ReturnType<OffscreenControls[K]>>>;

export interface RasterizerPageHandle {
  callPage?: OffscreenPageCaller;
}

export type RasterizerRunner = <T>(
  viewport: FrameViewport,
  signal: AbortSignal,
  render: (handle: RasterizerPageHandle) => Promise<T>,
) => Promise<T>;

let registeredRunner: RasterizerRunner | undefined;

/** 由 export 域的离屏渲染器在加载时注册真实实现，避免 media 域反向依赖 export 域。 */
export function registerRasterizerRunner(runner: RasterizerRunner): void {
  registeredRunner = runner;
}

/** 通过已注册的离屏光栅化端口执行一次性页面任务。 */
export async function runWithRasterizer<T>(
  viewport: FrameViewport,
  signal: AbortSignal,
  render: (handle: RasterizerPageHandle) => Promise<T>,
): Promise<T> {
  if (!registeredRunner) throw new Error('离屏渲染端口尚未初始化');
  return registeredRunner(viewport, signal, render);
}
