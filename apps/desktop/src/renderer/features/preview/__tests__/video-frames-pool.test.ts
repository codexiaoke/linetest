import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import {
  ASSET_RELOAD_BACKOFF_INITIAL_MS,
  loadMediaFrameBatch,
  VideoDecoderPool,
} from '../useMediaFrames';
import {
  ASSET_LOAD_TIMEOUT_MS,
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROXY_LOAD_TIMEOUT_MS,
  VideoFrames,
} from '../video-frames';
import {
  expectMediaUrlWithGeneration,
  installMockDom,
  nudged,
  restoreMockDom,
} from './video-frames-test-helpers';

afterEach(() => restoreMockDom());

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
  const firstBatch = await loadMediaFrameBatch({
    requests: [{ asset, frame: 1, mode: 'proxy', content }],
    pool,
    fps: { numerator: 30, denominator: 1 },
    readIndex,
    signal,
    report,
  });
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
  await loadMediaFrameBatch({
    requests: [{ asset, frame: 2, mode: 'proxy', content }],
    pool,
    fps: { numerator: 30, denominator: 1 },
    readIndex,
    signal,
    report,
  });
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
  const recoveredBatch = await loadMediaFrameBatch({
    requests: [{ asset, frame: 1, mode: 'proxy', content }],
    pool,
    fps: { numerator: 30, denominator: 1 },
    readIndex,
    signal,
    report,
  });
  expect(report).not.toHaveBeenCalled();
  expectMediaUrlWithGeneration(videos.at(-1)?.src, 'proxy', 'vid-recover');
  expect(recoveredBatch.sizes['vid-recover']).toEqual({ widthPx: 3840, heightPx: 2160 });

  pool.disposeAll();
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
  await expect(
    pool.decodeFrame({ content, mode: 'asset', seconds: 0.1, readIndex: undefined, signal }),
  ).rejects.toThrow('首次加载暂时失败');
  expect(videos[0]?.removedSrc).toBe(true);
  // 原件加载失败后进入退避窗口，窗口结束后下次请求才重建解码器。
  clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
  const recovered = await pool.decodeFrame({
    content,
    mode: 'asset',
    seconds: 0.1,
    readIndex: undefined,
    signal,
  });
  expect(recovered.widthPx).toBe(1920);
  expect(videos).toHaveLength(2);
  expectMediaUrlWithGeneration(videos[1]?.src, 'asset', 'vid-rebuild-asset');
  pool.disposeAll();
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
  await poolA.decodeFrame({ content, mode: 'asset', seconds: 0.1, readIndex: undefined, signal });
  await poolA.decodeFrame({ content, mode: 'asset', seconds: 0.4, readIndex: undefined, signal });
  await poolA.decodeFrame({ content, mode: 'asset', seconds: 0.8, readIndex: undefined, signal });
  expect(videos).toHaveLength(1);
  expect(videos[0]?.srcHistory).toHaveLength(1);
  expect(videos[0]?.seeks).toEqual([nudged(0.1), nudged(0.4), nudged(0.8)]);
  const g0 = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-gen');

  // 2. 切换为代理后创建新解码器，代数递增；多次 seek 仍复用该代理 URL
  await poolA.decodeFrame({
    content,
    mode: 'proxy',
    seconds: 2000 / TICKS_PER_SECOND,
    readIndex,
    signal,
  });
  await poolA.decodeFrame({
    content,
    mode: 'proxy',
    seconds: 4000 / TICKS_PER_SECOND,
    readIndex,
    signal,
  });
  expect(videos).toHaveLength(2);
  expect(videos[1]?.srcHistory).toHaveLength(1);
  const g1 = expectMediaUrlWithGeneration(videos[1]?.src, 'proxy', 'vid-gen');
  expect(g1).toBeGreaterThan(g0);
  poolA.disposeAll();

  // 3. 模拟同一渲染进程内关闭作品再重开（新建 VideoDecoderPool）：代数继续单调递增，不回退碰撞旧 URL
  const poolB = new VideoDecoderPool();
  await poolB.decodeFrame({ content, mode: 'asset', seconds: 0.2, readIndex: undefined, signal });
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
    const firstFrame = await pool.decodeFrame({
      content,
      mode: 'asset',
      seconds: 1.0,
      readIndex: undefined,
      signal,
    });
    expect(firstFrame.widthPx).toBe(1920);
    expect(videos).toHaveLength(1);
    const firstGen = expectMediaUrlWithGeneration(videos[0]?.src, 'asset', 'vid-post-load-err');

    // 2. 改写后拖到 13.5s：seek 挂起等待，随即 <video> 触发 error -> 必须立即拒绝，不能等 10 秒超时
    readable = false;
    let settled = false;
    const pendingSeek = pool
      .decodeFrame({ content, mode: 'asset', seconds: 13.5, readIndex: undefined, signal })
      .catch((e) => {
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
    await expect(
      pool.decodeFrame({ content, mode: 'asset', seconds: 13.6, readIndex: undefined, signal }),
    ).rejects.toThrow('Range 403');
    expect(videos).toHaveLength(1);

    // 4. 退避到期但磁盘仍不可读 -> 用新 g 重建一次并再次失败，退避翻倍至 2s
    clock += 1;
    await expect(
      pool.decodeFrame({ content, mode: 'asset', seconds: 13.7, readIndex: undefined, signal }),
    ).rejects.toThrow('原件指纹不符 403');
    expect(videos).toHaveLength(2);
    const secondGen = expectMediaUrlWithGeneration(
      videos[1]?.srcHistory[0],
      'asset',
      'vid-post-load-err',
    );
    expect(secondGen).toBeGreaterThan(firstGen);
    expect(videos[1]?.removedSrc).toBe(true);

    clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
    await expect(
      pool.decodeFrame({ content, mode: 'asset', seconds: 13.8, readIndex: undefined, signal }),
    ).rejects.toThrow('原件指纹不符 403');
    expect(videos).toHaveLength(2);

    // 5. 磁盘恢复可读且 2s 退避到期 -> 使用全新 g 重建并恢复出帧
    readable = true;
    clock += ASSET_RELOAD_BACKOFF_INITIAL_MS;
    const recovered = await pool.decodeFrame({
      content,
      mode: 'asset',
      seconds: 13.5,
      readIndex: undefined,
      signal,
    });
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
  const firstProxyFrame = await pool.decodeFrame({
    content,
    mode: 'proxy',
    seconds: 0 / TICKS_PER_SECOND,
    readIndex,
    signal,
  });
  expect(firstProxyFrame.widthPx).toBe(3840);
  const proxyGen = expectMediaUrlWithGeneration(videos2[0]?.src, 'proxy', 'vid-idle-err');

  failSecondProxySeek = true;
  const fallbackFrame = await pool.decodeFrame({
    content,
    mode: 'proxy',
    seconds: 4000 / TICKS_PER_SECOND,
    readIndex,
    signal,
  });
  expect(fallbackFrame.widthPx).toBe(1920);
  expect(videos2[0]?.removedSrc).toBe(true);
  const fallbackAssetGen = expectMediaUrlWithGeneration(videos2[1]?.src, 'asset', 'vid-idle-err');
  expect(fallbackAssetGen).toBeGreaterThan(proxyGen);
  pool.disposeAll();
});
