import { FilmPreviewRequestSchema, type AspectRatio } from '@linetest/contracts';
import { createElectronRasterizer } from './electron-rasterizer.js';
import type { FrameRasterizer, RasterizerFactory } from './types.js';

/** 只在用户附加画布选区时抓取含字库的引用图，连续预览不经过离屏页。 */
export function createFilmPreview(factory: RasterizerFactory = createElectronRasterizer) {
  const controller = new AbortController();
  let current: { ratio: AspectRatio; page: FrameRasterizer } | undefined;
  let idle: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();

  function release() {
    clearTimeout(idle);
    current?.page.dispose();
    current = undefined;
  }

  async function capture(raw: unknown) {
    const { aspectRatio, svg } = FilmPreviewRequestSchema.parse(raw);
    controller.signal.throwIfAborted();
    clearTimeout(idle);
    try {
      if (current?.ratio !== aspectRatio) {
        release();
        const portrait = aspectRatio === '9:16';
        const page = await factory(
          { aspectRatio, widthPx: portrait ? 1080 : 1920, heightPx: portrait ? 1920 : 1080 },
          controller.signal,
        );
        current = { ratio: aspectRatio, page };
        controller.signal.throwIfAborted();
      }
      const png = await current.page.capture(svg);
      idle = setTimeout(release, 10000);
      return 'data:image/png;base64,' + png.toString('base64');
    } catch (error) {
      release();
      throw error;
    }
  }

  return {
    render(raw: unknown) {
      const result = queue.then(() => capture(raw));
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    dispose() {
      controller.abort();
      release();
    },
  };
}
