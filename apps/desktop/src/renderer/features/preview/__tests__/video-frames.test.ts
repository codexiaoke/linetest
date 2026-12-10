import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import { attachVideoProxyStore } from '../../../shared/state/video-proxies';
import { VideoDecoderPool } from '../useMediaFrames';
import { proxySeekSeconds, VideoFrames } from '../video-frames';

const originalDocument = globalThis.document;

interface MockVideoElement {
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

function installMockDom(videoWidth: number, videoHeight: number, duration: number) {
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
    let srcValue = '';
    let timeValue = 0;
    const video: MockVideoElement = {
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
        srcValue = next;
        queueMicrotask(() => emit('loadeddata'));
      },
      get currentTime() {
        return timeValue;
      },
      set currentTime(next: number) {
        timeValue = next;
        video.seeks.push(next);
        queueMicrotask(() => emit('seeked'));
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

it('proxySeekSeconds 精确换算首帧、帧上、两帧之间、超出末尾与非零首帧刻度', () => {
  const index = {
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900, 2900, 6900],
  } as const;
  // 早于首帧与恰好首帧（非零起始刻度 900 映射为代理 0 秒）
  expect(proxySeekSeconds(index, -1)).toBe(0);
  expect(proxySeekSeconds(index, 0)).toBe(0);
  expect(proxySeekSeconds(index, 900 / TICKS_PER_SECOND)).toBe(0);
  // 落在帧 0 (900) 与帧 1 (2900) 之间：取不晚于目标时间的帧 0
  expect(proxySeekSeconds(index, 2899 / TICKS_PER_SECOND)).toBe(0);
  // 恰好落在帧 1 (2900)：代理时间为 (2900 - 900) / 60000
  expect(proxySeekSeconds(index, 2900 / TICKS_PER_SECOND)).toBeCloseTo(2000 / TICKS_PER_SECOND, 10);
  // 落在帧 1 (2900) 与帧 2 (6900) 之间：取帧 1
  expect(proxySeekSeconds(index, 5000 / TICKS_PER_SECOND)).toBeCloseTo(2000 / TICKS_PER_SECOND, 10);
  // 恰好落在末帧与超出末尾：均取末帧 (6900 - 900) / 60000
  expect(proxySeekSeconds(index, 6900 / TICKS_PER_SECOND)).toBeCloseTo(6000 / TICKS_PER_SECOND, 10);
  expect(proxySeekSeconds(index, 5)).toBeCloseTo(6000 / TICKS_PER_SECOND, 10);

  // 30fps 常见浮点精度边界：1/30 * 60000 = 1999.9999999999998 仍应精准命中第 1 帧 (2000)
  const cfr30 = {
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000, 6000],
  } as const;
  expect(proxySeekSeconds(cfr30, 1 / 30)).toBeCloseTo(2000 / TICKS_PER_SECOND, 10);
  expect(proxySeekSeconds(cfr30, 2 / 30)).toBeCloseTo(4000 / TICKS_PER_SECOND, 10);
});

it('VideoFrames 直接设置流式协议地址而不调用 blob()，代理模式换算时间并回报原件宽高', async () => {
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

  // 1. 无代理：走原件流式协议，不触发整文件 readAsset
  const originalDecoder = new VideoFrames(content);
  const signal = new AbortController().signal;
  const origFrame = await originalDecoder.frame(0.25, signal);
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

  // 2. 有代理：走代理协议，按索引换算 seek 时间，但回报原件 1920x1080 尺寸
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
  expect(videos[1]?.src).toBe('linetest-media://proxy/vid-1');
  expect(videos[1]?.seeks[0]).toBeCloseTo(2000 / TICKS_PER_SECOND, 10);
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

it('attachVideoProxyStore 按素材指纹缓存索引，指纹不匹配时拒绝并清理', async () => {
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
  } finally {
    store.dispose();
  }
});
