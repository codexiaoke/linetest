import type { WorkDocument } from '@linetest/contracts';
import type { FrameSurface, FrameViewport } from '@linetest/scene-runtime';
import { mediaMime } from '../../media/index.js';
import { withRasterizer } from './electron-rasterizer.js';
import { readFrameAsset } from './frame-assets.js';
import type { RasterizerFactory } from './types.js';

export interface SurfaceSmokeRenderInput {
  readonly surface: FrameSurface;
  readonly compiledSource: string;
  readonly work: WorkDocument;
  readonly workDirectory: string;
  readonly signal: AbortSignal;
  readonly factory?: RasterizerFactory | undefined;
}

async function collectSurfaceSmokeAssets(
  work: WorkDocument,
  workDirectory: string,
  signal: AbortSignal,
): Promise<{ id: string; mimeType: string; bytesBase64: string }[]> {
  const assets: { id: string; mimeType: string; bytesBase64: string }[] = [];
  for (const asset of work.assets) {
    if (asset.kind !== 'image' && asset.kind !== 'model_3d') continue;
    if (asset.kind === 'model_3d' && asset.location.kind !== 'archived') continue;
    signal.throwIfAborted();
    const mime = mediaMime(asset.location.path);
    if (!mime || (asset.kind === 'image' && !mime.startsWith('image/'))) continue;
    try {
      const bytes = await readFrameAsset({
        directory: workDirectory,
        asset,
        path: asset.location.path,
        signal,
        allowExternal: false,
      });
      assets.push({ id: asset.id, mimeType: mime, bytesBase64: bytes.toString('base64') });
    } catch {
      // 单个无关素材读取失败不阻断独立自定义画面冒烟。
      signal.throwIfAborted();
    }
  }
  return assets;
}

/** 在隐藏离屏页中对 Canvas 2D / Three.js 源码做真实渲染冒烟（首帧与中点帧），及时拦截运行期错误。 */
export async function runSurfaceSmokeRender(input: SurfaceSmokeRenderInput) {
  const { surface, compiledSource, work, workDirectory, signal, factory } = input;
  const viewport: FrameViewport = {
    aspectRatio: surface.height > surface.width ? '9:16' : '16:9',
    widthPx: surface.width,
    heightPx: surface.height,
  };
  const assets = await collectSurfaceSmokeAssets(work, workDirectory, signal);
  return withRasterizer(
    viewport,
    signal,
    async (rasterizer) => {
      if (!rasterizer.callPage) return;
      for (const item of assets) {
        await rasterizer.callPage('loadSurfaceAsset', item.id, item.mimeType, item.bytesBase64);
      }
      if (
        surface.runtime === 'canvas2d' &&
        (surface.props.actrig !== undefined || compiledSource.includes('actrig'))
      ) {
        return rasterizer.callPage('inspectActrigScene', surface, compiledSource);
      }
      const firstPng = await rasterizer.callPage(
        'renderSurfaceFrame',
        { ...surface, frameIndex: 0, localFrame: 0, progress: 0, timeSec: 0 },
        compiledSource,
      );
      if (!firstPng.startsWith('data:image/')) {
        throw new Error('自定义画面首帧试跑未返回有效图像');
      }
      const midPng = await rasterizer.callPage('renderSurfaceFrame', surface, compiledSource);
      if (!midPng.startsWith('data:image/')) {
        throw new Error('自定义画面中段帧试跑未返回有效图像');
      }
      return undefined;
    },
    { factory },
  );
}
