import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AssetCache } from '../../../shared/state';
import {
  ASSET_RELOAD_BACKOFF_INITIAL_MS,
  ASSET_RELOAD_BACKOFF_MAX_MS,
  MAX_TRANSIENT_PROXY_FAILURES,
  VideoDecoderPool,
} from '../useMediaFrames';
import {
  MEDIA_ERR_ABORTED,
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROXY_LOAD_TIMEOUT_MS,
} from '../video-frames';
import {
  expectMediaUrlWithGeneration,
  installMockDom,
  restoreMockDom,
} from './video-frames-test-helpers';

afterEach(() => restoreMockDom());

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
    const frame1 = await pool.decodeFrame({
      content: contentDecode,
      mode: 'proxy',
      seconds: 0.1,
      readIndex,
      signal,
    });
    expect(frame1.widthPx).toBe(1920);
    // 只有 1 个失败代理 + 1 个回退原件（没有二次代理重试）
    expect(videos).toHaveLength(2);
    expect(videos[0]?.removedSrc).toBe(true);
    expectMediaUrlWithGeneration(videos[1]?.src, 'asset', 'vid-decode-err');

    // 下次请求已被拉黑，直接复用原件解码器，不再调 readIndex 或建代理
    const frame2 = await pool.decodeFrame({
      content: contentDecode,
      mode: 'proxy',
      seconds: 0.2,
      readIndex,
      signal,
    });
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
    const frame = await pool.decodeFrame({
      content: contentNet,
      mode: 'proxy',
      seconds: 0.1,
      readIndex,
      signal,
    });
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
      const frame = await pool.decodeFrame({
        content: contentNet,
        mode: 'proxy',
        seconds: attempt * 0.1,
        readIndex,
        signal,
      });
      expect(frame.widthPx).toBe(1920);
      // 每次请求：创建代理（失败）→ 新代理解码器重试 1 次（失败）→ 回退原件（成功）= 新增 3 个 <video>
      expect(videos.length - before).toBe(3);
      expect(videos[before]?.removedSrc).toBe(true);
      expect(videos[before + 1]?.removedSrc).toBe(true);
      expectMediaUrlWithGeneration(videos[before + 2]?.src, 'asset', 'vid-net-err');
    }

    // 连续达到上限（3 次）后已被拉黑：第 4 次请求不再重建代理解码器，直接复用原件
    const beforeBlacklisted = videos.length;
    const frame4 = await pool.decodeFrame({
      content: contentNet,
      mode: 'proxy',
      seconds: 0.4,
      readIndex,
      signal,
    });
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
    await pool.decodeFrame({
      content: contentNet,
      mode: 'proxy',
      seconds: 0.5,
      readIndex,
      signal,
    });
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
    const pendingFrame = pool.decodeFrame({
      content: contentNet,
      mode: 'proxy',
      seconds: 0.1,
      readIndex,
      signal,
    });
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
  const decode = () =>
    pool.decodeFrame({ content, mode: 'asset', seconds: 0.1, readIndex: undefined, signal });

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
