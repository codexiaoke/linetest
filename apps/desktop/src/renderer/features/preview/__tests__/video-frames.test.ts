import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import { attachVideoProxyStore, videoMediaUrl } from '../../../shared/state/video-proxies';
import { VideoDecoderPool } from '../useMediaFrames';
import {
  proxySeekSeconds,
  STALE_SEEK_RETRIES,
  VIDEO_SEEK_TIMEOUT_MS,
  VideoFrames,
} from '../video-frames';
import {
  expectMediaUrlWithGeneration,
  installMockDom,
  nudged,
  restoreMockDom,
} from './video-frames-test-helpers';

afterEach(() => restoreMockDom());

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

    await pool.decodeFrame({ content, mode: 'asset', seconds: 1.0, readIndex: undefined, signal });
    const firstGen = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-seek-timeout');

    const pendingTimeout = pool
      .decodeFrame({ content, mode: 'asset', seconds: 5.0, readIndex: undefined, signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(VIDEO_SEEK_TIMEOUT_MS);
    const timeoutErr = await pendingTimeout;
    expect(timeoutErr).toBeInstanceOf(Error);
    expect((timeoutErr as Error).message).toContain('超时');
    // 超时解码器已被驱逐并清空 src
    expect(videos[0]?.removedSrc).toBe(true);

    // 下次请求立刻以新代数重建解码器并恢复出帧
    const recovered = await pool.decodeFrame({
      content,
      mode: 'asset',
      seconds: 5.0,
      readIndex: undefined,
      signal,
    });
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
