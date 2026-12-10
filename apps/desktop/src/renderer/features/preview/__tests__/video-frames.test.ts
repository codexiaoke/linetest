import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import { attachVideoProxyStore, videoMediaUrl } from '../../../shared/state/video-proxies';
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
  STALE_SEEK_RETRIES,
  VIDEO_SEEK_NUDGE_SECONDS,
  VIDEO_SEEK_TIMEOUT_MS,
  VideoFrames,
} from '../video-frames';

const originalDocument = globalThis.document;

/** 原件模式实际写入 `currentTime` 的秒数（向后微移以避开 Chromium 微秒截断落到前一帧）。 */
const nudged = (seconds: number) => seconds + VIDEO_SEEK_NUDGE_SECONDS;

interface MockMediaError {
  code?: number;
  message: string;
}

type MockLoadOutcome = string | MockMediaError | 'hang' | undefined;
type MockSeekOutcome = string | MockMediaError | 'hang' | undefined;

interface MockVideoElement {
  crossOrigin: string | null;
  crossOriginWhenSrcSet: string | null;
  muted: boolean;
  preload: string;
  duration: number;
  videoWidth: number;
  videoHeight: number;
  seeking: boolean;
  /** 可选 HAVE_* 就绪度；未设置时 VideoFrames 视为已解出当前帧。 */
  readyState?: number;
  error: MockMediaError | null;
  src: string;
  srcHistory: string[];
  currentTime: number;
  seeks: number[];
  removedSrc: boolean;
  loadedCount: number;
  emitError: (message: string, code?: number) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  removeAttribute: (name: string) => void;
  load: () => void;
}

interface MockDomOptions {
  /** 指定哪些 src 在加载时触发 error 事件（字符串默认按 404/不支持源 MEDIA_ERR_SRC_NOT_SUPPORTED，'hang' 模拟永不触发事件用于超时测试）。 */
  failLoadFor?: (src: string, index: number) => MockLoadOutcome;
  /** 指定哪些 src 在 seek 时触发 error 事件或 'hang'（永不触发 seeked，用于测试挂起 seek 期间触发 error 或 seek 超时）。 */
  failSeekFor?: (src: string, index: number, targetTime: number) => MockSeekOutcome;
  /** 自定义 seek 行为（如残留过期 seeked、seeked 后 readyState 仍低于 2）；返回 true 表示已接管本次 seek。 */
  customSeek?: (
    video: MockVideoElement,
    targetTime: number,
    emit: (type: string) => void,
  ) => boolean;
}

/** 断言 URL 符合 `linetest-media://<kind>/<assetId>?g=<非负整数>` 并返回代数数值。 */
function expectMediaUrlWithGeneration(
  src: string | undefined,
  kind: 'asset' | 'proxy',
  assetId: string,
): number {
  expect(src).toBeDefined();
  const prefix = `linetest-media://${kind}/${encodeURIComponent(assetId)}?g=`;
  expect(src?.startsWith(prefix)).toBe(true);
  const rawGen = src?.slice(prefix.length) ?? '';
  expect(rawGen).toMatch(/^\d{1,15}$/);
  return Number(rawGen);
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
      srcHistory: [],
      seeks: [],
      removedSrc: false,
      loadedCount: 0,
      get src() {
        return srcValue;
      },
      set src(next: string) {
        video.crossOriginWhenSrcSet = video.crossOrigin;
        srcValue = next;
        video.srcHistory.push(next);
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
        if (options?.customSeek?.(video, next, emit)) return;
        const seekFailure = options?.failSeekFor?.(srcValue, videoIndex, next);
        if (seekFailure === 'hang') {
          video.seeking = true;
          return;
        }
        if (seekFailure) {
          video.error =
            typeof seekFailure === 'string'
              ? { code: MEDIA_ERR_DECODE, message: seekFailure }
              : seekFailure;
          queueMicrotask(() => emit('error'));
        } else {
          video.seeking = false;
          queueMicrotask(() => emit('seeked'));
        }
      },
      emitError(message: string, code?: number) {
        video.error = code === undefined ? { message } : { code, message };
        emit('error');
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
        video.error = null;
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
  expect(videos[0]?.seeks).toEqual([nudged(0.25)]);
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

  // 1. 初始状态为 pending -> 创建原件流式解码器（带加载代数 ?g=）
  const firstDecoder = await pool.resolve(content, 'asset', undefined, signal);
  const disposeSpy = vi.spyOn(firstDecoder, 'dispose');
  const assetGen = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-switch');

  // 2. 索引拉取失败时静默回退继续复用原件解码器
  const failingRead = vi.fn(async () => {
    throw new Error('网络中断');
  });
  const fallbackDecoder = await pool.resolve(content, 'proxy', failingRead, signal);
  expect(fallbackDecoder).toBe(firstDecoder);
  expect(disposeSpy).not.toHaveBeenCalled();

  // 3. 代理就绪并成功读取索引 -> 销毁旧原件解码器，切换为代理解码器（代数递增）
  const readIndex = vi.fn(async () => proxyIndex);
  const switchedDecoder = await pool.resolve(content, 'proxy', readIndex, signal);
  expect(disposeSpy).toHaveBeenCalledOnce();
  expect(switchedDecoder).not.toBe(firstDecoder);
  const proxyGen = expectMediaUrlWithGeneration(videos[1]?.src, 'proxy', 'vid-switch');
  expect(proxyGen).toBeGreaterThan(assetGen);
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
  expectMediaUrlWithGeneration(videos[1]?.src, 'asset', 'vid-recover');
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
  expectMediaUrlWithGeneration(videos.at(-1)?.src, 'proxy', 'vid-recover');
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
    expect(proxyDecoder.isFailed).toBe(true);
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
    expect(assetDecoder.isFailed).toBe(true);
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
  expectMediaUrlWithGeneration(videos[1]?.src, 'asset', 'vid-rebuild-asset');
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
    expectMediaUrlWithGeneration(videos[1]?.src, 'asset', 'vid-decode-err');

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
    expectMediaUrlWithGeneration(videos[1]?.src, 'proxy', 'vid-net-err');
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
      expectMediaUrlWithGeneration(videos[before + 2]?.src, 'asset', 'vid-net-err');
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
    expectMediaUrlWithGeneration(videos[1]?.src, 'proxy', 'vid-net-err');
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

it('videoMediaUrl 支持非负整数加载代数，拒绝负数、非整数与超限值', () => {
  expect(videoMediaUrl('asset', 'vid-1')).toBe('linetest-media://asset/vid-1');
  expect(videoMediaUrl('asset', 'vid-1', 0)).toBe('linetest-media://asset/vid-1?g=0');
  expect(videoMediaUrl('proxy', 'clip_02', 123)).toBe('linetest-media://proxy/clip_02?g=123');
  expect(videoMediaUrl('asset', 'vid-1', 999_999_999_999_999)).toBe(
    'linetest-media://asset/vid-1?g=999999999999999',
  );
  for (const invalid of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000_000_000_000]) {
    expect(() => videoMediaUrl('asset', 'vid-1', invalid)).toThrow(RangeError);
  }
});

it('解码器池为每个新建解码器分配互不相同的递增 g，且同解码器多次 seek 复用同一 URL', async () => {
  const videos = installMockDom(1920, 1080, 10.0);
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-gen',
    kind: 'video',
    sha256: '5'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/gen.mp4' },
  });
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: content.sha256,
    proxySizeBytes: 4096,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000, 6000],
  };
  const readIndex = vi.fn(async () => proxyIndex);
  const signal = new AbortController().signal;

  const poolA = new VideoDecoderPool();
  // 1. 同一原件解码器多次 seek 复用同一 URL（src 仅设置一次，Range 续读命中同一资源）
  await poolA.decodeFrame(content, 'asset', 0.1, undefined, signal);
  await poolA.decodeFrame(content, 'asset', 0.4, undefined, signal);
  await poolA.decodeFrame(content, 'asset', 0.8, undefined, signal);
  expect(videos).toHaveLength(1);
  expect(videos[0]?.srcHistory).toHaveLength(1);
  expect(videos[0]?.seeks).toEqual([nudged(0.1), nudged(0.4), nudged(0.8)]);
  const g0 = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-gen');

  // 2. 切换为代理后创建新解码器，代数递增；多次 seek 仍复用该代理 URL
  await poolA.decodeFrame(content, 'proxy', 2000 / TICKS_PER_SECOND, readIndex, signal);
  await poolA.decodeFrame(content, 'proxy', 4000 / TICKS_PER_SECOND, readIndex, signal);
  expect(videos).toHaveLength(2);
  expect(videos[1]?.srcHistory).toHaveLength(1);
  const g1 = expectMediaUrlWithGeneration(videos[1]?.src, 'proxy', 'vid-gen');
  expect(g1).toBeGreaterThan(g0);
  poolA.disposeAll();

  // 3. 模拟同一渲染进程内关闭作品再重开（新建 VideoDecoderPool）：代数继续单调递增，不回退碰撞旧 URL
  const poolB = new VideoDecoderPool();
  await poolB.decodeFrame(content, 'asset', 0.2, undefined, signal);
  const g2 = expectMediaUrlWithGeneration(videos[2]?.src, 'asset', 'vid-gen');
  expect(g2).toBeGreaterThan(g1);
  expect(new Set([g0, g1, g2]).size).toBe(3);
  poolB.disposeAll();
});

it('loadeddata 成功后在途 seek 遇 error 立即失败并清 src、驱逐解码器、原件退避并在到期后用新 g 恢复出帧', async () => {
  vi.useFakeTimers();
  try {
    let readable = true;
    const videos = installMockDom(1920, 1080, 20.0, {
      failLoadFor: (src) =>
        src.startsWith('linetest-media://asset/') && !readable
          ? { code: MEDIA_ERR_SRC_NOT_SUPPORTED, message: '原件指纹不符 403' }
          : undefined,
      failSeekFor: (_src, index, targetTime) =>
        index === 0 && targetTime > 5 ? 'hang' : undefined,
    });
    const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
    const content = cache.get({
      id: 'vid-post-load-err',
      kind: 'video',
      sha256: '6'.repeat(64),
      licenseStatus: 'owned',
      location: { kind: 'external', path: '/tmp/linetest-large-post-load.mp4' },
    });
    let clock = 0;
    const pool = new VideoDecoderPool(undefined, () => clock);
    const signal = new AbortController().signal;

    // 1. 首次加载并在 F30 (1.0s) 成功出帧
    const firstFrame = await pool.decodeFrame(content, 'asset', 1.0, undefined, signal);
    expect(firstFrame.widthPx).toBe(1920);
    expect(videos).toHaveLength(1);
    const firstGen = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-post-load-err');

    // 2. 改写后拖到 13.5s：seek 挂起等待，随即 <video> 触发 error -> 必须立即拒绝，不能等 10 秒超时
    readable = false;
    let settled = false;
    const pendingSeek = pool.decodeFrame(content, 'asset', 13.5, undefined, signal).catch((e) => {
      settled = true;
      return e;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    videos[0]?.emitError('Range 403', MEDIA_ERR_NETWORK);
    const seekError = await pendingSeek;
    // 未推进任何计时器即已立即失败（远早于 VIDEO_SEEK_TIMEOUT_MS）
    expect(settled).toBe(true);
    expect(seekError).toBeInstanceOf(Error);
    expect((seekError as Error).message).toContain('Range 403');
    expect(videos[0]?.removedSrc).toBe(true);
    expect(videos[0]?.src).toBe('');
    expect(videos[0]?.loadedCount).toBe(1);

    // 3. 原件退避期内不重建解码器
    clock += ASSET_RELOAD_BACKOFF_INITIAL_MS - 1;
    await expect(pool.decodeFrame(content, 'asset', 13.6, undefined, signal)).rejects.toThrow(
      'Range 403',
    );
    expect(videos).toHaveLength(1);

    // 4. 退避到期但磁盘仍不可读 -> 用新 g 重建一次并再次失败，退避翻倍至 2s
    clock += 1;
    await expect(pool.decodeFrame(content, 'asset', 13.7, undefined, signal)).rejects.toThrow(
      '原件指纹不符 403',
    );
    expect(videos).toHaveLength(2);
    const secondGen = expectMediaUrlWithGeneration(
      videos[1]?.srcHistory[0],
      'asset',
      'vid-post-load-err',
    );
    expect(secondGen).toBeGreaterThan(firstGen);
    expect(videos[1]?.removedSrc).toBe(true);

    clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
    await expect(pool.decodeFrame(content, 'asset', 13.8, undefined, signal)).rejects.toThrow(
      '原件指纹不符 403',
    );
    expect(videos).toHaveLength(2);

    // 5. 磁盘恢复可读且 2s 退避到期 -> 使用全新 g 重建并恢复出帧
    readable = true;
    clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
    const recovered = await pool.decodeFrame(content, 'asset', 13.5, undefined, signal);
    expect(recovered.widthPx).toBe(1920);
    expect(videos).toHaveLength(3);
    const thirdGen = expectMediaUrlWithGeneration(videos[2]?.src, 'asset', 'vid-post-load-err');
    expect(thirdGen).toBeGreaterThan(secondGen);
    pool.disposeAll();
  } finally {
    vi.useRealTimers();
  }
});

it('loadeddata 成功后空闲期间触发 error 立即清空 src 与帧缓存；代理模式按错误码走既有永久/暂时策略', async () => {
  const videos = installMockDom(1920, 1080, 10.0);
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-idle-err',
    kind: 'video',
    sha256: '7'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/idle.mp4' },
  });
  const signal = new AbortController().signal;

  // 1. 直接验证 VideoFrames 在 loadeddata 后空闲收到 error：立即清 src、标记 isFailed，再查同时间点绝不返回旧缓存帧
  const decoder = new VideoFrames(content, { generation: 42 });
  const ok = await decoder.frame(1.0, signal);
  expect(ok.image).toBe('data:image/jpeg;base64,1280x720');
  expect(decoder.isFailed).toBe(false);
  videos[0]?.emitError('后台缓冲 403', MEDIA_ERR_NETWORK);
  expect(decoder.isFailed).toBe(true);
  expect(videos[0]?.removedSrc).toBe(true);
  expect(videos[0]?.loadedCount).toBe(1);
  await expect(decoder.frame(1.0, signal)).rejects.toThrow('后台缓冲 403');
  decoder.dispose();

  // 2. 代理模式在 loadeddata 后 seek 触发 MEDIA_ERR_DECODE -> 立即拉黑代理并用新 g 回退原件
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: content.sha256,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };
  let failSecondProxySeek = false;
  const videos2 = installMockDom(1920, 1080, 10.0, {
    failSeekFor: (src) =>
      src.startsWith('linetest-media://proxy/') && failSecondProxySeek
        ? { code: MEDIA_ERR_DECODE, message: '代理中段损坏' }
        : undefined,
  });
  const readIndex = vi.fn(async () => proxyIndex);
  const pool = new VideoDecoderPool();
  pool.syncProxyStates({
    'vid-idle-err': {
      status: 'ready',
      sourceSha256: content.sha256,
      sourceWidthPx: 3840,
      sourceHeightPx: 2160,
      frameCount: 3,
    },
  });
  const firstProxyFrame = await pool.decodeFrame(
    content,
    'proxy',
    0 / TICKS_PER_SECOND,
    readIndex,
    signal,
  );
  expect(firstProxyFrame.widthPx).toBe(3840);
  const proxyGen = expectMediaUrlWithGeneration(videos2[0]?.src, 'proxy', 'vid-idle-err');

  failSecondProxySeek = true;
  const fallbackFrame = await pool.decodeFrame(
    content,
    'proxy',
    4000 / TICKS_PER_SECOND,
    readIndex,
    signal,
  );
  expect(fallbackFrame.widthPx).toBe(1920);
  expect(videos2[0]?.removedSrc).toBe(true);
  const fallbackAssetGen = expectMediaUrlWithGeneration(videos2[1]?.src, 'asset', 'vid-idle-err');
  expect(fallbackAssetGen).toBeGreaterThan(proxyGen);
  pool.disposeAll();
});

it('seek 超时后驱逐不可信解码器并释放 src，下次请求以新 g 重建恢复', async () => {
  vi.useFakeTimers();
  try {
    const videos = installMockDom(1920, 1080, 10.0, {
      failSeekFor: (_src, index, targetTime) =>
        index === 0 && targetTime > 2 ? 'hang' : undefined,
    });
    const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
    const content = cache.get({
      id: 'vid-seek-timeout',
      kind: 'video',
      sha256: '8'.repeat(64),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/timeout.mp4' },
    });
    const pool = new VideoDecoderPool();
    const signal = new AbortController().signal;

    await pool.decodeFrame(content, 'asset', 1.0, undefined, signal);
    const firstGen = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-seek-timeout');

    const pendingTimeout = pool
      .decodeFrame(content, 'asset', 5.0, undefined, signal)
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(VIDEO_SEEK_TIMEOUT_MS);
    const timeoutErr = await pendingTimeout;
    expect(timeoutErr).toBeInstanceOf(Error);
    expect((timeoutErr as Error).message).toContain('超时');
    // 超时解码器已被驱逐并清空 src
    expect(videos[0]?.removedSrc).toBe(true);

    // 下次请求立刻以新代数重建解码器并恢复出帧
    const recovered = await pool.decodeFrame(content, 'asset', 5.0, undefined, signal);
    expect(recovered.widthPx).toBe(1920);
    expect(videos).toHaveLength(2);
    const secondGen = expectMediaUrlWithGeneration(videos[1]?.src, 'asset', 'vid-seek-timeout');
    expect(secondGen).toBeGreaterThan(firstGen);
    pool.disposeAll();
  } finally {
    vi.useRealTimers();
  }
});

it('快速拖动残留的过期 seeked 落在本次监听窗口时继续等待真正的 seeked，不误报尚未解码', async () => {
  const videos = installMockDom(1920, 1080, 60.0, {
    customSeek: (video, _target, emit) => {
      // 上一次被取消的 seek 残留一个 seeked：此刻 <video> 仍在 seeking，真正的 seeked 稍后才到。
      video.seeking = true;
      video.readyState = 1;
      queueMicrotask(() => emit('seeked'));
      setTimeout(() => {
        video.seeking = false;
        video.readyState = 4;
        emit('seeked');
      }, 5);
      return true;
    },
  });
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-stale-seeked',
    kind: 'video',
    sha256: 'c'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/longgop.mp4' },
  });
  const decoder = new VideoFrames(content);
  const frame = await decoder.frame(2.0, new AbortController().signal);
  expect(frame.image).toBe('data:image/jpeg;base64,1280x720');
  // 只等待、不重发 seek
  expect(videos[0]?.seeks).toEqual([nudged(2.0)]);
  decoder.dispose();
});

it('seeked 后仍未解出当前帧时重发 seek 补救，补救用尽才报尚未解码就绪', async () => {
  let notDecodedSeeks = 1;
  const videos = installMockDom(1920, 1080, 60.0, {
    customSeek: (video, _target, emit) => {
      video.seeking = false;
      video.readyState = notDecodedSeeks > 0 ? 1 : 4;
      notDecodedSeeks--;
      queueMicrotask(() => emit('seeked'));
      return true;
    },
  });
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-not-decoded',
    kind: 'video',
    sha256: 'd'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/longgop.mp4' },
  });
  const decoder = new VideoFrames(content);
  const signal = new AbortController().signal;

  // 首次 seeked 后 readyState=1，重发一次后就绪
  const frame = await decoder.frame(2.0, signal);
  expect(frame.image).toBe('data:image/jpeg;base64,1280x720');
  expect(videos[0]?.seeks).toEqual([nudged(2.0), nudged(2.0)]);

  // 持续未就绪：首发 + STALE_SEEK_RETRIES 次补救后仍未就绪才报错
  notDecodedSeeks = Number.POSITIVE_INFINITY;
  await expect(decoder.frame(3.0, signal)).rejects.toThrow('当前视频帧尚未解码就绪');
  expect(videos[0]?.seeks.filter((t) => t === nudged(3.0))).toHaveLength(1 + STALE_SEEK_RETRIES);
  decoder.dispose();
});

it('原件模式 seek 向后微移，循环小数帧起点（30 fps 第 860 帧）不落到前一帧且微移小于任何帧间隔', async () => {
  const videos = installMockDom(1920, 1080, 60.0);
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: 'vid-nudge',
    kind: 'video',
    sha256: 'e'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/cfr30.mp4' },
  });
  const decoder = new VideoFrames(content);
  const frameStart = 860 / 30;
  await decoder.frame(frameStart, new AbortController().signal);
  const seek = videos[0]?.seeks[0] ?? 0;
  // Chromium 截断到整微秒后仍不早于就近舍入的帧时间戳 28666667 µs
  expect(Math.trunc(seek * 1_000_000)).toBeGreaterThanOrEqual(Math.round(frameStart * 1_000_000));
  // 仍处在第 860 帧区间内，远离下一帧（含 240 fps 素材）
  expect(seek - frameStart).toBeLessThan(1 / 240 / 2);
  decoder.dispose();
});
