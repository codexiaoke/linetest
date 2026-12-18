import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import { AssetCache, AssetReaderContext } from '../../../shared/state';
import { attachVideoProxyStore } from '../../../shared/state/video-proxies';
import {
  ASSET_RELOAD_BACKOFF_INITIAL_MS,
  useMediaFrames,
  VideoDecoderPool,
} from '../useMediaFrames';
import { useSceneFrame } from '../useSceneFrame';
import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  VideoFrameError,
} from '../video-frames';
import {
  flushMicrotasks,
  installReactDomShim,
  makeVideoWorkAndFrame,
  restoreReactDomShim,
} from './mini-dom-test-helpers';
import { expectMediaUrlWithGeneration } from './video-frames-test-helpers';

function SceneFrameHarness(props: {
  work: ProjectedWork;
  scene: PreparedWorkScenes;
  frame: number;
  report: (e: unknown) => void;
}) {
  const state = useSceneFrame({
    work: props.work,
    scene: props.scene,
    playhead: props.frame,
    playing: false,
    viewport: { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    report: props.report,
  });
  return <div>{state.svg}</div>;
}

afterEach(() => restoreReactDomShim());

it('预览取帧失败时回到“素材帧待解码”空态，不继续展示上一帧的旧画面', async () => {
  const assetId = 'vid-stale-frame';
  const sha = 'f'.repeat(64);
  const visualTheme = {
    background: '#000000',
    foreground: '#ffffff',
    accent: '#3b82f6',
    fontFamily: 'sans-serif',
  } as const;
  const durationTicks = 20 * TICKS_PER_SECOND;
  const work: ProjectedWork = {
    schemaVersion: 1,
    metadata: { id: 'work-stale-check', title: '取帧失败防旧帧测试' },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme,
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256: sha,
        durationTicks,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/demo.mp4' },
      },
    ],
    tracks: [
      {
        id: 'main',
        kind: 'main',
        title: '主画',
        clips: [
          {
            id: 'clip-1',
            title: '视频片段',
            range: { startTick: 0, endTick: durationTicks },
            cues: [],
            aspectOverrides: {},
            activeTakeId: 'take-1',
            takes: [
              {
                id: 'take-1',
                label: '原片',
                payload: { kind: 'media', assetId, stream: 'visual' },
              },
            ],
            locks: { locked: false, elementIds: [] },
            effects: [],
            provenance: [],
          },
        ],
      },
    ],
    transitions: [],
    annotations: [],
    audioMix: { duckingEnabled: true, duckingGainDb: -8 },
    pronunciationDict: [],
  };
  const scene = await prepareWorkScenes(work, {
    clips: [
      {
        clipId: 'clip-1',
        trackId: 'main',
        range: { startTick: 0, endTick: durationTicks },
        startFrame: 0,
        endFrame: 600,
      },
    ],
    unresolved: [],
  });

  let fakeNow = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
  let diskCorrupted = false;
  const srcHistory: string[] = [];
  const { container, videos } = installReactDomShim({
    onVideoSrcSet: (video, src) => {
      srcHistory.push(src);
      video.duration = 20.0;
      if (diskCorrupted) {
        queueMicrotask(() => video.emitError('原件 403', MEDIA_ERR_SRC_NOT_SUPPORTED));
      } else {
        queueMicrotask(() => video.emitLoaded());
      }
    },
    onVideoSeek: (video, nextTime) => {
      // 模拟在 F30 (1.0s) 正常出帧后，磁盘被改写并拖到 13.5s (F406) 遇到 403 触发 error 事件
      if (diskCorrupted && nextTime > 5) {
        queueMicrotask(() => video.emitError('Range 403', MEDIA_ERR_NETWORK));
        return false;
      }
      return true;
    },
  });

  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const root = createRoot(container);

  try {
    // 1. F30 正常解码出图，SVG 包含真实位图且不含“素材帧待解码”
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <SceneFrameHarness work={work} scene={scene} frame={30} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks(16);
    });
    expect(report).not.toHaveBeenCalled();
    expect(container.textContent).toContain('data:image/jpeg;base64,1280x720');
    expect(container.textContent).not.toContain('素材帧待解码');
    expect(videos).toHaveLength(1);
    const firstGen = expectMediaUrlWithGeneration(srcHistory[0], 'asset', assetId);

    // 2. 磁盘被改写后切到 F406 触发 loadeddata 后 error -> 必须立刻回到“素材帧待解码”，绝不能保留 F30 旧图
    diskCorrupted = true;
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <SceneFrameHarness work={work} scene={scene} frame={406} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks(16);
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(videos[0]?.removedSrc).toBe(true);
    expect(container.textContent).toContain('素材帧待解码');
    expect(container.textContent).not.toContain('data:image/jpeg;base64,1280x720');

    // 3. 退避窗口内切到 F407 -> 仍展示“素材帧待解码”，不展示 F30，也不重建 <video>
    fakeNow += ASSET_RELOAD_BACKOFF_INITIAL_MS - 1;
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <SceneFrameHarness work={work} scene={scene} frame={407} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks(16);
    });
    expect(videos).toHaveLength(1);
    expect(container.textContent).toContain('素材帧待解码');
    expect(container.textContent).not.toContain('data:image/jpeg;base64,1280x720');

    // 4. 磁盘恢复且退避到期后切到 F408 -> 用新代数 g 重建 <video> 并恢复真实画面
    diskCorrupted = false;
    fakeNow += 1;
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <SceneFrameHarness work={work} scene={scene} frame={408} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks(16);
    });
    expect(videos).toHaveLength(2);
    const secondGen = expectMediaUrlWithGeneration(srcHistory[1], 'asset', assetId);
    expect(secondGen).toBeGreaterThan(firstGen);
    expect(container.textContent).toContain('data:image/jpeg;base64,1280x720');
    expect(container.textContent).not.toContain('素材帧待解码');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('VideoDecoderPool 仅在永久解码失败时上报主进程：同一 ready 代数只报一次，代数变化后允许再报', async () => {
  const assetId = 'vid-report-once';
  const sha = 'd'.repeat(64);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySha256: 'e'.repeat(64),
    proxySizeBytes: 2048,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const content = cache.get({
    id: assetId,
    kind: 'video',
    sha256: sha,
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/a.mp4' },
  });

  let nextProxyError: VideoFrameError | undefined;
  const onProxyDecodeFailure = vi.fn();
  const pool = new VideoDecoderPool(
    (_c, options) => {
      const isProxy = Boolean(options?.proxyIndex);
      let failed = false;
      return {
        get isFailed() {
          return failed;
        },
        frame: async () => {
          if (isProxy && nextProxyError) {
            failed = true;
            throw nextProxyError;
          }
          return {
            image: isProxy ? 'proxy-img' : 'asset-img',
            widthPx: 1920,
            heightPx: 1080,
          };
        },
        dispose: vi.fn(),
      };
    },
    () => 0,
    onProxyDecodeFailure,
  );

  const readyState = {
    status: 'ready' as const,
    sourceSha256: sha,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    frameCount: 3,
  };
  const readIndex = vi.fn(async () => proxyIndex);
  const ac = new AbortController();

  try {
    // 1. 暂时性网络错误（MEDIA_ERR_NETWORK）不应触发永久解码失败上报
    pool.syncProxyStates({ [assetId]: readyState }, { [assetId]: 1 });
    nextProxyError = new VideoFrameError('network', {
      kind: 'media_error',
      stage: 'seek',
      mediaErrorCode: MEDIA_ERR_NETWORK,
    });
    await expect(
      pool.decodeFrame({ content, mode: 'proxy', seconds: 0, readIndex, signal: ac.signal }),
    ).resolves.toMatchObject({ image: 'asset-img' });
    expect(onProxyDecodeFailure).not.toHaveBeenCalled();

    // 2. 同一 ready 代数（rev=1）并发触发两次 MEDIA_ERR_DECODE -> 只上报 1 次
    nextProxyError = new VideoFrameError('decode err', {
      kind: 'media_error',
      stage: 'seek',
      mediaErrorCode: MEDIA_ERR_DECODE,
    });
    const [r1, r2] = await Promise.all([
      pool.decodeFrame({ content, mode: 'proxy', seconds: 0, readIndex, signal: ac.signal }),
      pool.decodeFrame({ content, mode: 'proxy', seconds: 0.1, readIndex, signal: ac.signal }),
    ]);
    expect(r1).toMatchObject({ image: 'asset-img' });
    expect(r2).toMatchObject({ image: 'asset-img' });
    expect(onProxyDecodeFailure).toHaveBeenCalledTimes(1);
    expect(onProxyDecodeFailure).toHaveBeenLastCalledWith({ assetId, sourceSha256: sha });

    // 3. 同一 ready 代数下再次同步（rev 仍为 1），即使代理离开再回到相同 rev=1 也不重复上报
    pool.syncProxyStates(
      { [assetId]: { status: 'failed', sourceSha256: sha, reason: '重建中' } },
      { [assetId]: 1 },
    );
    pool.syncProxyStates({ [assetId]: readyState }, { [assetId]: 1 });
    nextProxyError = new VideoFrameError('src not supported', {
      kind: 'media_error',
      stage: 'load',
      mediaErrorCode: MEDIA_ERR_SRC_NOT_SUPPORTED,
    });
    await pool.decodeFrame({ content, mode: 'proxy', seconds: 0, readIndex, signal: ac.signal });
    expect(onProxyDecodeFailure).toHaveBeenCalledTimes(1);

    // 4. ready 代数递增为 rev=2（自愈重新生成后）再次遇到永久解码失败 -> 允许再上报 1 次
    pool.syncProxyStates({ [assetId]: readyState }, { [assetId]: 2 });
    await pool.decodeFrame({ content, mode: 'proxy', seconds: 0, readIndex, signal: ac.signal });
    expect(onProxyDecodeFailure).toHaveBeenCalledTimes(2);
    expect(onProxyDecodeFailure).toHaveBeenLastCalledWith({ assetId, sourceSha256: sha });
  } finally {
    pool.disposeAll();
  }
});

it('useMediaFrames 遇到代理永久解码失败时通过 window.linetest.reportProxyDecodeFailure 上报主进程', async () => {
  const assetId = 'vid-hook-report';
  const sha = 'e'.repeat(64);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySha256: 'c'.repeat(64),
    proxySizeBytes: 2048,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };
  const { container } = installReactDomShim({
    onVideoSrcSet: (video, src) => {
      video.duration = 2.0;
      if (src.startsWith('linetest-media://proxy/')) {
        queueMicrotask(() => video.emitError('decode failed', MEDIA_ERR_DECODE));
      } else {
        queueMicrotask(() => video.emitLoaded());
      }
    },
  });
  const reportProxyDecodeFailure = vi.fn(async () => {});
  Object.assign(globalThis.window, {
    linetest: { reportProxyDecodeFailure },
  });

  const store = attachVideoProxyStore(async () => proxyIndex);
  store.update({
    [assetId]: {
      status: 'ready',
      sourceSha256: sha,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      frameCount: 3,
    },
  });
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const { work, evaluated } = makeVideoWorkAndFrame(assetId, sha, 0);
  const report = vi.fn();

  function HookHarness() {
    useMediaFrames(work, evaluated, report);
    return null;
  }

  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <HookHarness />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks(20);
    });
    expect(report).not.toHaveBeenCalled();
    expect(reportProxyDecodeFailure).toHaveBeenCalledTimes(1);
    expect(reportProxyDecodeFailure).toHaveBeenCalledWith({ assetId, sourceSha256: sha });
  } finally {
    await act(async () => {
      root.unmount();
    });
    store.dispose();
  }
});
