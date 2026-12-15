import { join } from 'node:path';
import { ShotCompositionSchema, type Shot, type ShotComposition } from '@linetest/contracts';
import { runWithRasterizer } from '../../../infra/rasterizer-port.js';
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
      const result: ShotComposition[] = [];
      for (const shot of shots) {
        signal.throwIfAborted();
        const frame = await extractCompositionFrame(ffmpeg, path, shot, signal);
        const composition = await callPage('detectComposition', frame);
        result.push(ShotCompositionSchema.parse(composition));
        onProgress(result.length);
      }
      return result;
    },
  );
}
