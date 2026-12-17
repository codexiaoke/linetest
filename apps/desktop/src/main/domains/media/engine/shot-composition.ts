import { join } from 'node:path';
import { ShotCompositionSchema, type Shot, type ShotComposition } from '@linetest/contracts';
import { runWithRasterizer, type OffscreenPageCaller } from '../../../infra/rasterizer-port.js';
import { readCompositionAssets } from './composition-assets.js';
import { extractCompositionFrame } from './keyframe-extractor.js';
export { COMPOSITION_REVISION } from './types.js';

/** `analyzeShotComposition` 运行选项。 */
export interface AnalyzeShotCompositionOptions {
  readonly signal: AbortSignal;
  readonly onProgress: (done: number) => void;
}

/** 每个素材占用一个离屏窗口，整批完成后才返回。取消立即销毁窗口并回收当前取帧进程。 */
export async function analyzeShotComposition(
  ffmpeg: string,
  path: string,
  shots: readonly Shot[],
  options: AnalyzeShotCompositionOptions,
) {
  const { signal, onProgress } = options;
  return withCompositionModels(signal, async (callPage) => {
    const result: ShotComposition[] = [];
    for (const shot of shots) {
      signal.throwIfAborted();
      const frame = await extractCompositionFrame(ffmpeg, path, shot, signal);
      const composition = await callPage('detectComposition', frame);
      result.push(ShotCompositionSchema.parse(composition));
      onProgress(result.length);
    }
    return result;
  });
}

/** 整图和视频共用同一套权重校验、检测与资源释放流程。 */
export function analyzeImageComposition(jpeg: Uint8Array, signal: AbortSignal) {
  return withCompositionModels(signal, async (callPage) =>
    ShotCompositionSchema.parse(await callPage('detectComposition', jpeg)),
  );
}

async function withCompositionModels<T>(
  signal: AbortSignal,
  run: (callPage: OffscreenPageCaller) => Promise<T>,
) {
  const { app } = await import('electron');
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'composition')
    : join(app.getAppPath(), 'resources', 'composition');
  const bytes = await readCompositionAssets(dir, signal);
  return runWithRasterizer(
    { aspectRatio: '16:9', widthPx: 320, heightPx: 180 },
    signal,
    async ({ callPage }) => {
      if (!callPage) throw new Error('离屏构图检测不可用');
      await callPage('loadCompositionModels', bytes);
      return run(callPage);
    },
  );
}
