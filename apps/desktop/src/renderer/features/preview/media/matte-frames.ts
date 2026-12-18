import type { AssetMatteRequest } from '@linetest/contracts';
import { inlineMediaImageKey } from '@linetest/scene-runtime';
import { bytesToBase64 } from '../../../shared/media/wav-recorder';
import type { VideoDecoderPool } from './video-decoder-pool';

interface MatteCache {
  readonly frames: Map<string, string>;
  tail: Promise<void>;
  chars: number;
}

const caches = new WeakMap<VideoDecoderPool, MatteCache>();

/** 按预览池限制在途 IPC。拖动时跳过尚未启动的旧帧，避免连续打开大量离屏窗口。 */
export async function readMatteFrame(
  pool: VideoDecoderPool,
  sourceKey: string,
  request: AssetMatteRequest,
  signal: AbortSignal,
) {
  const cache: MatteCache = caches.get(pool) ?? {
    frames: new Map(),
    tail: Promise.resolve(),
    chars: 0,
  };
  caches.set(pool, cache);
  const { matte, matteQuality, frameIndex } = request;
  const key =
    inlineMediaImageKey({ assetId: sourceKey, matte, ...(matteQuality ? { matteQuality } : {}) }) +
    ':' +
    frameIndex;
  const task = cache.tail.then(async () => {
    signal.throwIfAborted();
    const hit = cache.frames.get(key);
    if (hit) {
      cache.frames.delete(key);
      cache.frames.set(key, hit);
      return hit;
    }
    const read = window.linetest?.readAssetMatte;
    if (!read) throw new Error('当前工作台不支持人像抠像');
    const { bytes } = await read(request);
    const image = 'data:image/png;base64,' + bytesToBase64(bytes);
    cache.frames.set(key, image);
    cache.chars += image.length;
    // 同时限制条数和数据量，避免高分辨率画面占满渲染进程内存。
    while (cache.frames.size > 24 || cache.chars > 32 * 1024 * 1024) {
      const oldest = cache.frames.entries().next();
      if (oldest.done) break;
      cache.chars -= oldest.value[1].length;
      cache.frames.delete(oldest.value[0]);
    }
    return image;
  });
  cache.tail = task.then(
    () => {},
    () => {},
  );
  return task;
}
