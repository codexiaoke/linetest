import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import { attachVideoProxyStore } from '../../../shared/state/video-proxies';
import {
  ASSET_RELOAD_BACKOFF_INITIAL_MS,
  ASSET_RELOAD_BACKOFF_MAX_MS,
  loadMediaFrameBatch,
  MAX_TRANSIENT_PROXY_FAILURES,
  VideoDecoderPool,
} from '../useMediaFrames';
import {
  ASSET_LOAD_TIMEOUT_MS,
  MEDIA_ERR_ABORTED,
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROXY_LOAD_TIMEOUT_MS,
  proxySeekSeconds,
  VideoFrames,
} from '../video-frames';

const originalDocument = globalThis.document;

interface MockMediaError {
  code?: number;
  message: string;
}

type MockLoadOutcome = string | MockMediaError | 'hang' | undefined;

interface MockVideoElement {
  crossOrigin: string | null;
  crossOriginWhenSrcSet: string | null;
  muted: boolean;
  preload: string;
  duration: number;
  videoWidth: number;
  videoHeight: number;
  seeking: boolean;
  error: MockMediaError | null;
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
  /** 指定哪些 src 在加载时触发 error 事件（字符串默认按 404/不支持源 MEDIA_ERR_SRC_NOT_SUPPORTED，'hang' 模拟永不触发事件用于超时测试）。 */
  failLoadFor?: (src: string, index: number) => MockLoadOutcome;
  /** 指定哪些 src 在 seek 时触发 error 事件。 */
  failSeekFor?: (src: string, index: number) => string | MockMediaError | undefined;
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
        if (loadFailure === 'hang') {
          return;
        }
        if (loadFailure) {
          video.error =
            typeof loadFailure === 'string'
              ? { code: MEDIA_ERR_SRC_NOT_SUPPORTED, message: loadFailure }
              : loadFailure;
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
          video.error =
            typeof seekFailure === 'string'
              ? { code: MEDIA_ERR_DECODE, message: seekFailure }
              : seekFailure;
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

it('原件模式加载超时为 60 秒、代理模式为 10 秒，且 ready 失败后无论原件或代理模式均移出池并在下次请求重建', async () => {
  expect(ASSET_LOAD_TIMEOUT_MS).toBe(60_000);
  expect(PROXY_LOAD_TIMEOUT_MS).toBe(10_000);

  vi.useFakeTimers();
  try {
    installMockDom(1920, 1080, 2.0, {
      failLoadFor: () => 'hang',
    });
    const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
    const content = cache.get({
      id: 'vid-timeout',
      kind: 'video',
      sha256: '1'.repeat(64),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/big.mp4' },
    });
    const proxyIndex: VideoProxyIndex = {
      version: 2,
      sourceSha256: content.sha256,
      proxySizeBytes: 1024,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: TICKS_PER_SECOND,
      sourceFrameTicks: [0, 2000],
    };
    const signal = new AbortController().signal;

    // 1. 代理模式在 10 秒超时
    const proxyDecoder = new VideoFrames(content, { proxyIndex });
    let proxySettled = false;
    const proxyPromise = proxyDecoder.frame(0, signal).catch((error: unknown) => {
      proxySettled = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(proxySettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const proxyError = await proxyPromise;
    expect(proxyError).toBeInstanceOf(Error);
    expect((proxyError as Error).message).toContain('超时');
    expect(proxyDecoder.isLoadFailed).toBe(true);
    proxyDecoder.dispose();

    // 2. 原件模式在 10 秒不超时，到 60 秒才超时
    const assetDecoder = new VideoFrames(content);
    let assetSettled = false;
    const assetPromise = assetDecoder.frame(0, signal).catch((error: unknown) => {
      assetSettled = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(assetSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(49_999);
    expect(assetSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const assetError = await assetPromise;
    expect(assetError).toBeInstanceOf(Error);
    expect((assetError as Error).message).toContain('超时');
    expect(assetDecoder.isLoadFailed).toBe(true);
    assetDecoder.dispose();
  } finally {
    vi.useRealTimers();
  }

  // 3. 原件模式 ready 失败后必须移出池，下次请求重建新解码器并成功
  let failFirstAsset = true;
  const videos = installMockDom(1920, 1080, 2.0, {
    failLoadFor: (src) => {
      if (src.startsWith('linetest-media://asset/') && failFirstAsset) {
        failFirstAsset = false;
        return { code: MEDIA_ERR_NETWORK, message: '首次加载暂时失败' };
      }
      return undefined;
    },
  });
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-rebuild-asset',
    kind: 'video',
    sha256: '2'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/rebuild.mp4' },
  });
  let clock = 0;
  const pool = new VideoDecoderPool(undefined, () => clock);
  const signal = new AbortController().signal;
  await expect(pool.decodeFrame(content, 'asset', 0.1, undefined, signal)).rejects.toThrow(
    '首次加载暂时失败',
  );
  expect(videos[0]?.removedSrc).toBe(true);
  // 原件加载失败后进入退避窗口，窗口结束后下次请求才重建解码器。
  clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
  const recovered = await pool.decodeFrame(content, 'asset', 0.1, undefined, signal);
  expect(recovered.widthPx).toBe(1920);
  expect(videos).toHaveLength(2);
  expect(videos[1]?.src).toBe('linetest-media://asset/vid-rebuild-asset');
  pool.disposeAll();
});

it('N3 拉黑策略：MEDIA_ERR_DECODE 立即拉黑；MEDIA_ERR_NETWORK/超时先用新代理解码器重试一次不拉黑；连续暂时性失败达上限后拉黑', async () => {
  const readAsset = vi.fn(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const cache = new AssetCache(readAsset);
  const assetDecode = {
    id: 'vid-decode-err',
    kind: 'video' as const,
    sha256: '3'.repeat(64),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/decode.mp4' },
  };
  const assetNet = {
    id: 'vid-net-err',
    kind: 'video' as const,
    sha256: '4'.repeat(64),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/net.mp4' },
  };
  const contentDecode = cache.get(assetDecode);
  const contentNet = cache.get(assetNet);
  const makeIndex = (sha: string): VideoProxyIndex => ({
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  });
  const signal = new AbortController().signal;

  // 1. MEDIA_ERR_DECODE 立即拉黑（不重试代理，直接回退原件，后续请求复用原件）
  {
    const videos = installMockDom(1920, 1080, 2.0, {
      failLoadFor: (src) =>
        src.startsWith('linetest-media://proxy/')
          ? { code: MEDIA_ERR_DECODE, message: '解码损坏' }
          : undefined,
    });
    const readIndex = vi.fn(async () => makeIndex(assetDecode.sha256));
    const pool = new VideoDecoderPool();
    pool.syncProxyStates({
      [assetDecode.id]: {
        status: 'ready',
        sourceSha256: assetDecode.sha256,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    const frame1 = await pool.decodeFrame(contentDecode, 'proxy', 0.1, readIndex, signal);
    expect(frame1.widthPx).toBe(1920);
    // 只有 1 个失败代理 + 1 个回退原件（没有二次代理重试）
    expect(videos).toHaveLength(2);
    expect(videos[0]?.removedSrc).toBe(true);
    expect(videos[1]?.src).toBe('linetest-media://asset/vid-decode-err');

    // 下次请求已被拉黑，直接复用原件解码器，不再调 readIndex 或建代理
    const frame2 = await pool.decodeFrame(contentDecode, 'proxy', 0.2, readIndex, signal);
    expect(frame2.widthPx).toBe(1920);
    expect(videos).toHaveLength(2);
    expect(readIndex).toHaveBeenCalledTimes(1);
    pool.disposeAll();
  }

  // 2. MEDIA_ERR_NETWORK / MEDIA_ERR_ABORTED：先销毁旧代理并用新的代理解码器重试一次；重试成功则不回退原件
  {
    let proxyAttempts = 0;
    const videos = installMockDom(1920, 1080, 2.0, {
      failLoadFor: (src) => {
        if (!src.startsWith('linetest-media://proxy/')) return undefined;
        proxyAttempts += 1;
        return proxyAttempts === 1 ? { code: MEDIA_ERR_NETWORK, message: '网络抖动' } : undefined;
      },
    });
    const readIndex = vi.fn(async () => makeIndex(assetNet.sha256));
    const pool = new VideoDecoderPool();
    pool.syncProxyStates({
      [assetNet.id]: {
        status: 'ready',
        sourceSha256: assetNet.sha256,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    const frame = await pool.decodeFrame(contentNet, 'proxy', 0.1, readIndex, signal);
    expect(frame.widthPx).toBe(3840);
    expect(videos).toHaveLength(2);
    expect(videos[0]?.removedSrc).toBe(true);
    expect(videos[1]?.src).toBe('linetest-media://proxy/vid-net-err');
    pool.disposeAll();
  }

  // 3. 连续暂时性失败（超时 / NETWORK / ABORTED）：每次重试 1 次后本次回退原件但不拉黑，达上限（3 次）后拉黑
  {
    const transientErrors = [
      { code: MEDIA_ERR_NETWORK, message: '网络抖动' },
      { code: MEDIA_ERR_ABORTED, message: '读取被中断' },
    ];
    let failCount = 0;
    const videos = installMockDom(1920, 1080, 2.0, {
      failLoadFor: (src) => {
        if (!src.startsWith('linetest-media://proxy/')) return undefined;
        const err = transientErrors[failCount % transientErrors.length];
        failCount += 1;
        return err;
      },
    });
    const readIndex = vi.fn(async () => makeIndex(assetNet.sha256));
    const pool = new VideoDecoderPool();
    pool.syncProxyStates({
      [assetNet.id]: {
        status: 'ready',
        sourceSha256: assetNet.sha256,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });

    for (let attempt = 1; attempt <= MAX_TRANSIENT_PROXY_FAILURES; attempt++) {
      const before = videos.length;
      const frame = await pool.decodeFrame(contentNet, 'proxy', attempt * 0.1, readIndex, signal);
      expect(frame.widthPx).toBe(1920);
      // 每次请求：创建代理（失败）→ 新代理解码器重试 1 次（失败）→ 回退原件（成功）= 新增 3 个 <video>
      expect(videos.length - before).toBe(3);
      expect(videos[before]?.removedSrc).toBe(true);
      expect(videos[before + 1]?.removedSrc).toBe(true);
      expect(videos[before + 2]?.src).toBe('linetest-media://asset/vid-net-err');
    }

    // 连续达到上限（3 次）后已被拉黑：第 4 次请求不再重建代理解码器，直接复用原件
    const beforeBlacklisted = videos.length;
    const frame4 = await pool.decodeFrame(contentNet, 'proxy', 0.4, readIndex, signal);
    expect(frame4.widthPx).toBe(1920);
    expect(videos.length).toBe(beforeBlacklisted);

    // 离开 ready 再回到 ready 后解除拉黑
    pool.syncProxyStates({
      [assetNet.id]: { status: 'failed', sourceSha256: assetNet.sha256, reason: '重建中' },
    });
    pool.syncProxyStates({
      [assetNet.id]: {
        status: 'ready',
        sourceSha256: assetNet.sha256,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    const beforeAfterHeal = videos.length;
    await pool.decodeFrame(contentNet, 'proxy', 0.5, readIndex, signal);
    expect(videos.length).toBeGreaterThan(beforeAfterHeal);
    pool.disposeAll();
  }

  // 4. 代理加载超时（10 秒）属于暂时性错误：销毁旧代理并用新的代理解码器重试一次，重试成功则不拉黑也不回退原件
  vi.useFakeTimers();
  try {
    let proxyIndexCount = 0;
    const videos = installMockDom(1920, 1080, 2.0, {
      failLoadFor: (src) => {
        if (!src.startsWith('linetest-media://proxy/')) return undefined;
        proxyIndexCount += 1;
        return proxyIndexCount === 1 ? 'hang' : undefined;
      },
    });
    const readIndex = vi.fn(async () => makeIndex(assetNet.sha256));
    const pool = new VideoDecoderPool();
    pool.syncProxyStates({
      [assetNet.id]: {
        status: 'ready',
        sourceSha256: assetNet.sha256,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    const pendingFrame = pool.decodeFrame(contentNet, 'proxy', 0.1, readIndex, signal);
    await vi.advanceTimersByTimeAsync(PROXY_LOAD_TIMEOUT_MS);
    const frame = await pendingFrame;
    expect(frame.widthPx).toBe(3840);
    expect(videos).toHaveLength(2);
    expect(videos[0]?.removedSrc).toBe(true);
    expect(videos[1]?.src).toBe('linetest-media://proxy/vid-net-err');
    pool.disposeAll();
  } finally {
    vi.useRealTimers();
  }
});

it('M1 原件永久不可读时按退避重建解码器，退避期内不新建 <video>、不再发协议请求，成功后清除退避', async () => {
  let assetReadable = false;
  const videos = installMockDom(1920, 1080, 2.0, {
    failLoadFor: (src) =>
      src.startsWith('linetest-media://asset/') && !assetReadable
        ? { code: MEDIA_ERR_SRC_NOT_SUPPORTED, message: '原件不可读' }
        : undefined,
  });
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-missing-original',
    kind: 'video',
    sha256: '9'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'external', path: '/tmp/linetest-missing-original.mp4' },
  });
  let clock = 0;
  const pool = new VideoDecoderPool(undefined, () => clock);
  const signal = new AbortController().signal;
  const decode = () => pool.decodeFrame(content, 'asset', 0.1, undefined, signal);

  await expect(decode()).rejects.toThrow('原件不可读');
  expect(videos).toHaveLength(1);
  // 模拟播放时连续 30 帧请求：退避窗口内全部直接失败，不新建解码器。
  for (let i = 0; i < 30; i += 1) {
    clock += 10;
    await expect(decode()).rejects.toThrow('原件不可读');
  }
  expect(videos).toHaveLength(1);

  // 退避到期后重建一次，再次失败，退避时长翻倍。
  clock = ASSET_RELOAD_BACKOFF_INITIAL_MS;
  await expect(decode()).rejects.toThrow('原件不可读');
  expect(videos).toHaveLength(2);
  clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
  await expect(decode()).rejects.toThrow('原件不可读');
  expect(videos).toHaveLength(2);
  clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
  await expect(decode()).rejects.toThrow('原件不可读');
  expect(videos).toHaveLength(3);

  // 退避上限封顶。
  for (let i = 0; i < 10; i += 1) {
    clock += ASSET_RELOAD_BACKOFF_MAX_MS;
    await expect(decode()).rejects.toThrow('原件不可读');
  }
  const beforeCapCheck = videos.length;
  clock += ASSET_RELOAD_BACKOFF_MAX_MS - 1;
  await expect(decode()).rejects.toThrow('原件不可读');
  expect(videos).toHaveLength(beforeCapCheck);

  // 原件恢复可读后，退避到期重建成功并清除退避，后续请求复用同一解码器。
  assetReadable = true;
  clock += 1;
  const recovered = await decode();
  expect(recovered.widthPx).toBe(1920);
  const afterRecover = videos.length;
  await decode();
  expect(videos).toHaveLength(afterRecover);
  pool.disposeAll();
});
