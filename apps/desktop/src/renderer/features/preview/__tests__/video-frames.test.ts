import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import { attachVideoProxyStore } from '../../../shared/state/video-proxies';
import { loadMediaFrameBatch, VideoDecoderPool } from '../useMediaFrames';
import { proxySeekSeconds, VideoFrames } from '../video-frames';

const originalDocument = globalThis.document;

interface MockVideoElement {
  crossOrigin: string | null;
  crossOriginWhenSrcSet: string | null;
  muted: boolean;
  preload: string;
  duration: number;
  videoWidth: number;
  videoHeight: number;
  seeking: boolean;
  error: { message: string } | null;
  src: string;
  currentTime: number;
  seeks: number[];
  removedSrc: boolean;
  loadedCount: number;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  removeAttribute: (name: string) => void;
  load: () => void;
}

interface MockDomOptions {
  /** 指定哪些 src 在加载时触发 error 事件（模拟 404/403/解码损坏）。 */
  failLoadFor?: (src: string, index: number) => string | undefined;
  /** 指定哪些 src 在 seek 时触发 error 事件。 */
  failSeekFor?: (src: string, index: number) => string | undefined;
}

function installMockDom(
  videoWidth: number,
  videoHeight: number,
  duration: number,
  options?: MockDomOptions,
) {
  const createdVideos: MockVideoElement[] = [];
  const createElement = (tag: string) => {
    if (tag === 'canvas') {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => `data:image/jpeg;base64,${canvas.width}x${canvas.height}`,
      };
      return canvas;
    }
    const listeners = new Map<string, Set<() => void>>();
    const emit = (type: string) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    };
    const videoIndex = createdVideos.length;
    let srcValue = '';
    let timeValue = 0;
    const video: MockVideoElement = {
      crossOrigin: null,
      crossOriginWhenSrcSet: null,
      muted: false,
      preload: '',
      duration,
      videoWidth,
      videoHeight,
      seeking: false,
      error: null,
      seeks: [],
      removedSrc: false,
      loadedCount: 0,
      get src() {
        return srcValue;
      },
      set src(next: string) {
        video.crossOriginWhenSrcSet = video.crossOrigin;
        srcValue = next;
        const loadFailure = options?.failLoadFor?.(next, videoIndex);
        if (loadFailure) {
          video.error = { message: loadFailure };
          queueMicrotask(() => emit('error'));
        } else {
          queueMicrotask(() => emit('loadeddata'));
        }
      },
      get currentTime() {
        return timeValue;
      },
      set currentTime(next: number) {
        timeValue = next;
        video.seeks.push(next);
        const seekFailure = options?.failSeekFor?.(srcValue, videoIndex);
        if (seekFailure) {
          video.error = { message: seekFailure };
          queueMicrotask(() => emit('error'));
        } else {
          queueMicrotask(() => emit('seeked'));
        }
      },
      addEventListener(type, listener) {
        let bucket = listeners.get(type);
        if (!bucket) {
          bucket = new Set();
          listeners.set(type, bucket);
        }
        bucket.add(listener);
      },
      removeEventListener(type, listener) {
        listeners.get(type)?.delete(listener);
      },
      removeAttribute(name) {
        if (name === 'src') {
          srcValue = '';
          video.removedSrc = true;
        }
      },
      load() {
        video.loadedCount++;
      },
    };
    createdVideos.push(video);
    return video;
  };
  Object.defineProperty(globalThis, 'document', {
    value: { createElement },
    configurable: true,
    writable: true,
  });
  return createdVideos;
}

afterEach(() => {
  Object.defineProperty(globalThis, 'document', {
    value: originalDocument,
    configurable: true,
    writable: true,
  });
  vi.restoreAllMocks();
});

it('proxySeekSeconds 按帧区间中点、最后一帧半时长、单帧与非零首帧刻度精确换算', () => {
  const index = {
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900, 2900, 6900],
  } as const;
  // 早于首帧、恰好首帧及落在帧 0 [900, 2900) 之间：定位到帧 0 中点 (1900 - 900) / 60000
  const frame0Mid = 1000 / TICKS_PER_SECOND;
  expect(proxySeekSeconds(index, -1)).toBeCloseTo(frame0Mid, 10);
  expect(proxySeekSeconds(index, 0)).toBeCloseTo(frame0Mid, 10);
  expect(proxySeekSeconds(index, 900 / TICKS_PER_SECOND)).toBeCloseTo(frame0Mid, 10);
  expect(proxySeekSeconds(index, 2899 / TICKS_PER_SECOND)).toBeCloseTo(frame0Mid, 10);

  // 恰好落在帧 1 (2900) 及帧 1 [2900, 6900) 之间：定位到中点 (4900 - 900) / 60000
  const frame1Mid = 4000 / TICKS_PER_SECOND;
  expect(proxySeekSeconds(index, 2900 / TICKS_PER_SECOND)).toBeCloseTo(frame1Mid, 10);
  expect(proxySeekSeconds(index, 5000 / TICKS_PER_SECOND)).toBeCloseTo(frame1Mid, 10);

  // 最后一帧 (6900) 与超出末尾：起点 + 前一帧时长一半 = 6900 + (6900 - 2900) / 2 = 8900 -> (8900 - 900) / 60000
  const lastFrameSeek = 8000 / TICKS_PER_SECOND;
  expect(proxySeekSeconds(index, 6900 / TICKS_PER_SECOND)).toBeCloseTo(lastFrameSeek, 10);
  expect(proxySeekSeconds(index, 5)).toBeCloseTo(lastFrameSeek, 10);

  // 只有一帧时定位到起点（0 秒）
  const singleFrame = {
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900],
  } as const;
  expect(proxySeekSeconds(singleFrame, 0)).toBe(0);
  expect(proxySeekSeconds(singleFrame, 900 / TICKS_PER_SECOND)).toBe(0);
  expect(proxySeekSeconds(singleFrame, 2)).toBe(0);

  // 30fps 常见浮点精度边界：1/30 * 60000 = 1999.9999999999998 仍命中第 1 帧中点 (3000 / 60000)
  const cfr30 = {
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000, 6000],
  } as const;
  expect(proxySeekSeconds(cfr30, 1 / 30)).toBeCloseTo(3000 / TICKS_PER_SECOND, 10);
  expect(proxySeekSeconds(cfr30, 2 / 30)).toBeCloseTo(5000 / TICKS_PER_SECOND, 10);
  expect(proxySeekSeconds(cfr30, 3 / 30)).toBeCloseTo(7000 / TICKS_PER_SECOND, 10);
});

it('VideoFrames 在设置 src 前启用 crossOrigin=anonymous，直接走流式协议且代理模式回报原件宽高', async () => {
  const videos = installMockDom(1280, 720, 1.0);
  const readAsset = vi.fn(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const cache = new AssetCache(readAsset);
  const content = cache.get({
    id: 'vid-1',
    kind: 'video',
    sha256: 'a'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/clip.mp4' },
  });

  // 1. 无代理：走原件流式协议，设置 src 前已设置 crossOrigin，不触发整文件 readAsset
  const originalDecoder = new VideoFrames(content);
  const signal = new AbortController().signal;
  const origFrame = await originalDecoder.frame(0.25, signal);
  expect(videos[0]?.crossOrigin).toBe('anonymous');
  expect(videos[0]?.crossOriginWhenSrcSet).toBe('anonymous');
  expect(videos[0]?.src).toBe('linetest-media://asset/vid-1');
  expect(videos[0]?.seeks).toEqual([0.25]);
  expect(origFrame).toEqual({
    image: 'data:image/jpeg;base64,1280x720',
    widthPx: 1280,
    heightPx: 720,
  });
  expect(readAsset).not.toHaveBeenCalled();
  originalDecoder.dispose();
  expect(videos[0]?.removedSrc).toBe(true);
  expect(videos[0]?.loadedCount).toBe(1);

  // 2. 有代理：走代理协议，按帧区间中点换算 seek 时间，但回报原件 1920x1080 尺寸
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: content.sha256,
    proxySizeBytes: 2048,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900, 2900, 6900],
  };
  const proxyDecoder = new VideoFrames(content, { proxyIndex });
  const proxyFrame = await proxyDecoder.frame(5000 / TICKS_PER_SECOND, signal);
  expect(videos[1]?.crossOriginWhenSrcSet).toBe('anonymous');
  expect(videos[1]?.src).toBe('linetest-media://proxy/vid-1');
  expect(videos[1]?.seeks[0]).toBeCloseTo(4000 / TICKS_PER_SECOND, 10);
  expect(proxyFrame).toEqual({
    image: 'data:image/jpeg;base64,1280x720',
    widthPx: 1920,
    heightPx: 1080,
  });
  expect(readAsset).not.toHaveBeenCalled();
  proxyDecoder.dispose();
});

it('代理在会话中途变为就绪时销毁旧原件解码器并换用代理，索引读取失败时静默回退', async () => {
  const videos = installMockDom(1280, 720, 1.0);
  const readAsset = vi.fn(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const cache = new AssetCache(readAsset);
  const content = cache.get({
    id: 'vid-switch',
    kind: 'video',
    sha256: 'b'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/demo.mp4' },
  });
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: content.sha256,
    proxySizeBytes: 1024,
    sourceWidthPx: 2560,
    sourceHeightPx: 1440,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };
  const signal = new AbortController().signal;
  const pool = new VideoDecoderPool();

  // 1. 初始状态为 pending -> 创建原件流式解码器
  const firstDecoder = await pool.resolve(content, 'asset', undefined, signal);
  const disposeSpy = vi.spyOn(firstDecoder, 'dispose');
  expect(videos[0]?.src).toBe('linetest-media://asset/vid-switch');

  // 2. 索引拉取失败时静默回退继续复用原件解码器
  const failingRead = vi.fn(async () => {
    throw new Error('网络中断');
  });
  const fallbackDecoder = await pool.resolve(content, 'proxy', failingRead, signal);
  expect(fallbackDecoder).toBe(firstDecoder);
  expect(disposeSpy).not.toHaveBeenCalled();

  // 3. 代理就绪并成功读取索引 -> 销毁旧原件解码器，切换为代理解码器
  const readIndex = vi.fn(async () => proxyIndex);
  const switchedDecoder = await pool.resolve(content, 'proxy', readIndex, signal);
  expect(disposeSpy).toHaveBeenCalledOnce();
  expect(switchedDecoder).not.toBe(firstDecoder);
  expect(videos[1]?.src).toBe('linetest-media://proxy/vid-switch');
  const frame = await switchedDecoder.frame(2000 / TICKS_PER_SECOND, signal);
  expect(frame.widthPx).toBe(2560);
  expect(frame.heightPx).toBe(1440);

  // 4. 卸载时销毁代理解码器
  const proxyDisposeSpy = vi.spyOn(switchedDecoder, 'dispose');
  pool.disposeAll();
  expect(proxyDisposeSpy).toHaveBeenCalledOnce();
});

it('代理解码失败后销毁代理解码器、立即回退原件且不调用 report，状态重新变为 ready 后恢复代理', async () => {
  let proxyBroken = true;
  const videos = installMockDom(1920, 1080, 2.0, {
    failLoadFor: (src) =>
      src.startsWith('linetest-media://proxy/') && proxyBroken ? '404 Not Found' : undefined,
  });
  const readAsset = vi.fn(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const cache = new AssetCache(readAsset);
  const asset = {
    id: 'vid-recover',
    kind: 'video' as const,
    sha256: 'e'.repeat(64),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/recover.mp4' },
  };
  const content = cache.get(asset);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: asset.sha256,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };
  const readIndex = vi.fn(async () => proxyIndex);
  const report = vi.fn();
  const pool = new VideoDecoderPool();
  const signal = new AbortController().signal;

  // 1. 首次请求走代理但 404 失败 -> 销毁坏代理解码器、立刻用原件解码器重试成功、绝不调用 report
  const firstBatch = await loadMediaFrameBatch(
    [{ asset, frame: 1, mode: 'proxy', content }],
    pool,
    { numerator: 30, denominator: 1 },
    readIndex,
    signal,
    report,
  );
  expect(report).not.toHaveBeenCalled();
  expect(videos[0]?.removedSrc).toBe(true);
  expect(videos[1]?.src).toBe('linetest-media://asset/vid-recover');
  expect(firstBatch.sizes['vid-recover']).toEqual({ widthPx: 1920, heightPx: 1080 });
  expect(firstBatch.frames['vid-recover']?.[1]).toBe('data:image/jpeg;base64,1280x720');

  // 2. 快照尚未离开 ready 时，后续请求直接复用原件解码器，不再尝试代理
  const countBefore = videos.length;
  pool.syncProxyStates({
    'vid-recover': {
      status: 'ready',
      sourceSha256: asset.sha256,
      sourceWidthPx: 3840,
      sourceHeightPx: 2160,
      frameCount: 3,
    },
  });
  await loadMediaFrameBatch(
    [{ asset, frame: 2, mode: 'proxy', content }],
    pool,
    { numerator: 30, denominator: 1 },
    readIndex,
    signal,
    report,
  );
  expect(report).not.toHaveBeenCalled();
  expect(videos.length).toBe(countBefore);
  expect(readIndex).toHaveBeenCalledTimes(1);

  // 3. 主进程广播 failed -> 再次变为 ready（此时代理已修复）-> 恢复切换代理解码器
  proxyBroken = false;
  pool.syncProxyStates({
    'vid-recover': {
      status: 'failed',
      sourceSha256: asset.sha256,
      reason: '视频代理缓存缺失或已损坏',
    },
  });
  pool.syncProxyStates({
    'vid-recover': {
      status: 'ready',
      sourceSha256: asset.sha256,
      sourceWidthPx: 3840,
      sourceHeightPx: 2160,
      frameCount: 3,
    },
  });
  const recoveredBatch = await loadMediaFrameBatch(
    [{ asset, frame: 1, mode: 'proxy', content }],
    pool,
    { numerator: 30, denominator: 1 },
    readIndex,
    signal,
    report,
  );
  expect(report).not.toHaveBeenCalled();
  expect(videos.at(-1)?.src).toBe('linetest-media://proxy/vid-recover');
  expect(recoveredBatch.sizes['vid-recover']).toEqual({ widthPx: 3840, heightPx: 2160 });

  pool.disposeAll();
});

it('attachVideoProxyStore 按素材指纹缓存索引，指纹不匹配拒绝并清理，代理离开 ready 后失效重读', async () => {
  const sha = 'c'.repeat(64);
  const index: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 512,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000],
  };
  const rawRead = vi.fn(async () => index);
  const store = attachVideoProxyStore(rawRead);
  try {
    store.update({
      'vid-1': {
        status: 'ready',
        sourceSha256: sha,
        sourceWidthPx: 1920,
        sourceHeightPx: 1080,
        frameCount: 2,
      },
    });
    const reader = store.snapshot().readIndex;
    if (!reader) throw new Error('缺少索引读取器');
    const [first, second] = await Promise.all([reader('vid-1', sha), reader('vid-1', sha)]);
    expect(first).toEqual(index);
    expect(second).toEqual(index);
    expect(rawRead).toHaveBeenCalledTimes(1);
    await expect(reader('vid-1', 'd'.repeat(64))).rejects.toThrow('指纹不一致');

    // 代理失败后再次就绪，应清掉旧缓存并重新读取最新索引
    store.update({
      'vid-1': { status: 'failed', sourceSha256: sha, reason: '视频代理缓存缺失或已损坏' },
    });
    store.update({
      'vid-1': {
        status: 'ready',
        sourceSha256: sha,
        sourceWidthPx: 1920,
        sourceHeightPx: 1080,
        frameCount: 2,
      },
    });
    await reader('vid-1', sha);
    expect(rawRead).toHaveBeenCalledTimes(3);
  } finally {
    store.dispose();
  }
});
