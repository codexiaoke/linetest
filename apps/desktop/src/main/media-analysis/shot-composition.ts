import { join } from 'node:path';
import { ShotCompositionSchema, type Shot, type ShotComposition } from '@linetest/contracts';
import { withRasterizer } from '../offscreen-renderer.js';
import { readCompositionAssets } from './composition-assets.js';
import { extractCompositionFrame } from './keyframe-extractor.js';

/** 模型、采样、阈值或空白区算法变动时递增，独立于切镜、质量和转写。 */
export const COMPOSITION_REVISION = 1;

/** 每个素材占用一个离屏窗口，整批完成后才返回。取消立即销毁窗口并回收当前取帧进程。 */
export async function analyzeShotComposition(
  ffmpeg: string,
  path: string,
  shots: readonly Shot[],
  signal: AbortSignal,
  progress: (done: number) => void,
) {
  const { app } = await import('electron');
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'composition')
    : join(app.getAppPath(), 'resources', 'composition');
  const bytes = await readCompositionAssets(dir, signal);
  return withRasterizer(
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
        progress(result.length);
      }
      return result;
    },
  );
}
