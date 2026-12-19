import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import {
  evalFrame,
  prepareWorkScenes,
  type EvaluatedFrame,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import { AssetCache, AssetReaderContext } from '../../../shared/state';
import { attachVideoProxyStore } from '../../../shared/state/video-proxies';
import { useMediaFrames } from '../useMediaFrames';
import { MEDIA_ERR_SRC_NOT_SUPPORTED } from '../video-frames';
import {
  createPreviewWork,
  flushMicrotasks,
  installReactDomShim,
  makeVideoWorkAndFrame,
  restoreReactDomShim,
  type ControllableVideo,
} from './mini-dom-test-helpers';
import { expectMediaUrlWithGeneration } from './video-frames-test-helpers';

function MediaFrameHarness(props: {
  work: ProjectedWork;
  evaluated: EvaluatedFrame;
  report: (e: unknown) => void;
}) {
  const state = useMediaFrames(props.work, props.evaluated, props.report);
  const firstAssetId = props.work.assets[0]?.id ?? '';
  const size = state.sizes[firstAssetId];
  return (
    <div>{state.pending ? 'pending' : size ? `${size.widthPx}x${size.heightPx}` : 'empty'}</div>
  );
}

afterEach(() => restoreReactDomShim());

it('真实 React 渲染（错误先到）：代理 404 错误先于 failed 快照到达时回退原件，主进程自愈重新 ready 后恢复使用代理', async () => {
  const assetId = 'vid-error-first';
  const sha = 'a'.repeat(64);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };

  let failProxy = true;
  const { container, videos } = installReactDomShim({
    onVideoSrcSet: (video, src) => {
      if (src.startsWith('linetest-media://proxy/') && failProxy) {
        queueMicrotask(() => video.emitError('404 Not Found', MEDIA_ERR_SRC_NOT_SUPPORTED));
      } else {
        queueMicrotask(() => video.emitLoaded());
      }
    },
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const { work, evaluated } = makeVideoWorkAndFrame(assetId, sha, 1);
  const root = createRoot(container);

  try {
    // 1. 初始快照为 ready，代理先 404 报错 -> 立即回退原件（1920x1080）且不调用 report
    store.update({
      [assetId]: {
        status: 'ready',
        sourceSha256: sha,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <MediaFrameHarness work={work} evaluated={evaluated} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks();
    });
    expect(report).not.toHaveBeenCalled();
    expect(container.textContent).toBe('1920x1080');
    expect(videos[0]?.src).toBe('');
    expect(videos[0]?.removedSrc).toBe(true);
    const assetGen = expectMediaUrlWithGeneration(videos[1]?.src, 'asset', assetId);

    // 2. 主进程随后广播 failed -> pending -> ready（此时代理已修复）-> 恢复切换回代理（3840x2160）
    failProxy = false;
    await act(async () => {
      store.update({
        [assetId]: { status: 'failed', sourceSha256: sha, reason: '视频代理缓存缺失或已损坏' },
      });
      await flushMicrotasks();
    });
    await act(async () => {
      store.update({ [assetId]: { status: 'pending', sourceSha256: sha } });
      await flushMicrotasks();
    });
    await act(async () => {
      store.update({
        [assetId]: {
          status: 'ready',
          sourceSha256: sha,
          sourceWidthPx: 3840,
          sourceHeightPx: 2160,
          frameCount: 3,
        },
      });
      await flushMicrotasks();
    });
    expect(report).not.toHaveBeenCalled();
    expect(container.textContent).toBe('3840x2160');
    const recoveredProxyGen = expectMediaUrlWithGeneration(videos.at(-1)?.src, 'proxy', assetId);
    expect(recoveredProxyGen).toBeGreaterThan(assetGen);
  } finally {
    await act(async () => {
      root.unmount();
    });
    store.dispose();
  }
});

it('真实 React 渲染（错误先到 + failed→ready 同批推送）：凭借 readyRevisions 仍可解除拉黑恢复代理', async () => {
  const assetId = 'vid-batched-heal';
  const sha = 'c'.repeat(64);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };

  let failProxy = true;
  const { container, videos } = installReactDomShim({
    onVideoSrcSet: (video, src) => {
      if (src.startsWith('linetest-media://proxy/') && failProxy) {
        queueMicrotask(() => video.emitError('404 Not Found', MEDIA_ERR_SRC_NOT_SUPPORTED));
      } else {
        queueMicrotask(() => video.emitLoaded());
      }
    },
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const { work, evaluated } = makeVideoWorkAndFrame(assetId, sha, 1);
  const root = createRoot(container);

  try {
    store.update({
      [assetId]: {
        status: 'ready',
        sourceSha256: sha,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <MediaFrameHarness work={work} evaluated={evaluated} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks();
    });
    expect(container.textContent).toBe('1920x1080');

    // 单次批处理内连续推送 failed 与新 ready -> 凭借 readyRevisions 仍恢复代理
    failProxy = false;
    await act(async () => {
      store.update({
        [assetId]: { status: 'failed', sourceSha256: sha, reason: '视频代理缓存缺失或已损坏' },
      });
      store.update({
        [assetId]: {
          status: 'ready',
          sourceSha256: sha,
          sourceWidthPx: 3840,
          sourceHeightPx: 2160,
          frameCount: 3,
        },
      });
      await flushMicrotasks();
    });
    expect(report).not.toHaveBeenCalled();
    expect(container.textContent).toBe('3840x2160');
    expectMediaUrlWithGeneration(videos.at(-1)?.src, 'proxy', assetId);
  } finally {
    await act(async () => {
      root.unmount();
    });
    store.dispose();
  }
});

it('真实 React 渲染（快照先到）：failed 快照先于代理 error 事件到达，主进程自愈重新 ready 后恢复使用代理', async () => {
  const assetId = 'vid-snapshot-first';
  const sha = 'b'.repeat(64);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };

  let firstProxyVideo: ControllableVideo | undefined;
  const { container, videos } = installReactDomShim({
    onVideoSrcSet: (video, src) => {
      if (src.startsWith('linetest-media://proxy/') && !firstProxyVideo) {
        // 挂起首个代理加载，等待主进程 failed 快照先到达后再补发 error 事件。
        firstProxyVideo = video;
        return;
      }
      queueMicrotask(() => video.emitLoaded());
    },
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const { work, evaluated } = makeVideoWorkAndFrame(assetId, sha, 1);
  const root = createRoot(container);

  try {
    // 1. 初始快照 ready -> 挂起创建的首个代理解码器
    store.update({
      [assetId]: {
        status: 'ready',
        sourceSha256: sha,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <MediaFrameHarness work={work} evaluated={evaluated} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks();
    });
    expect(firstProxyVideo).toBeDefined();
    expect(container.textContent).toBe('pending');

    // 2. 主进程 failed 快照先到达 -> 渲染层切回原件（1920x1080），随后旧代理才补发 error 事件
    await act(async () => {
      store.update({
        [assetId]: { status: 'failed', sourceSha256: sha, reason: '视频代理缓存缺失或已损坏' },
      });
      await flushMicrotasks();
    });
    expect(container.textContent).toBe('1920x1080');
    await act(async () => {
      firstProxyVideo?.emitError('404 Not Found', MEDIA_ERR_SRC_NOT_SUPPORTED);
      await flushMicrotasks();
    });
    expect(report).not.toHaveBeenCalled();

    // 3. 主进程自愈完成重新广播 ready -> 组件自动恢复使用代理（3840x2160）
    await act(async () => {
      store.update({
        [assetId]: {
          status: 'ready',
          sourceSha256: sha,
          sourceWidthPx: 3840,
          sourceHeightPx: 2160,
          frameCount: 3,
        },
      });
      await flushMicrotasks();
    });
    expect(report).not.toHaveBeenCalled();
    expect(container.textContent).toBe('3840x2160');
    expectMediaUrlWithGeneration(videos.at(-1)?.src, 'proxy', assetId);
  } finally {
    await act(async () => {
      root.unmount();
    });
    store.dispose();
  }
});

it('HTML 代码图层通过 inlineMedia 内嵌 lt-asset:// 视频时，预览钩子同样走代理解码供帧', async () => {
  const assetId = 'vid-inline-html';
  const sha = 'd'.repeat(64);
  const proxyIndex: VideoProxyIndex = {
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 2048,
    sourceWidthPx: 3840,
    sourceHeightPx: 2160,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [0, 2000, 4000],
  };

  const { container, videos } = installReactDomShim({
    onVideoSrcSet: (video) => {
      queueMicrotask(() => video.emitLoaded());
    },
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const base = makeVideoWorkAndFrame(assetId, sha, 2);
  const inlineEvaluated: EvaluatedFrame = {
    ...base.evaluated,
    layers: base.evaluated.layers.map((layer) => {
      const copy = { ...layer, kind: 'custom_scene' as const };
      delete copy.media;
      return {
        ...copy,
        inlineMedia: [
          { token: `lt-asset://${assetId}?in=0`, assetId, sourceTick: 4000, sourceFrame: 2 },
        ],
      };
    }),
  };
  const root = createRoot(container);

  try {
    store.update({
      [assetId]: {
        status: 'ready',
        sourceSha256: sha,
        sourceWidthPx: 3840,
        sourceHeightPx: 2160,
        frameCount: 3,
      },
    });
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <MediaFrameHarness work={base.work} evaluated={inlineEvaluated} report={report} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks();
    });
    expect(report).not.toHaveBeenCalled();
    expect(container.textContent).toBe('3840x2160');
    expectMediaUrlWithGeneration(videos.at(-1)?.src, 'proxy', assetId);
  } finally {
    await act(async () => {
      root.unmount();
    });
    store.dispose();
  }
});

it.each([60, 120])(
  '顺接时 React 预览从 F29 跳到 F30，%i fps 原件按源出点重新定位',
  async (rate) => {
    const { work, assetId } = await createPreviewWork('fast');
    const track = work.tracks[0];
    const first = track?.clips[0];
    if (!track || !first) throw Error('缺少视频');
    const a = {
      ...first,
      range: { startTick: 0, endTick: 60000 },
      takes: [
        {
          id: first.activeTakeId,
          label: 'A',
          payload: {
            kind: 'media' as const,
            stream: 'visual' as const,
            assetId,
            sourceRange: { startTick: 0, endTick: 60000 },
          },
        },
      ],
    };
    const b = {
      ...first,
      id: 'b',
      range: { startTick: 60000, endTick: 120000 },
      takes: [
        {
          id: first.activeTakeId,
          label: 'B',
          payload: {
            kind: 'primitive_scene' as const,
            objects: [],
            actions: [],
          },
        },
      ],
    };
    const doc = {
      ...work,
      tracks: [{ ...track, clips: [a, b] }],
      transitions: [
        { id: 't', kind: 'fade' as const, fromClipId: a.id, toClipId: b.id, durationTicks: 24000 },
      ],
    };
    const prepared = await prepareWorkScenes(doc, {
      clips: [a, b].map((c, i) => ({
        clipId: c.id,
        trackId: track.id,
        range: c.range,
        startFrame: 30 * i,
        endFrame: 30 * i + 30,
      })),
      unresolved: [],
    });
    const { container, videos } = installReactDomShim({
      onVideoSrcSet: (video) => queueMicrotask(() => video.emitLoaded()),
    });
    const cache = new AssetCache(vi.fn());
    const root = createRoot(container);
    const report = vi.fn();
    try {
      for (const frame of [29, 30, 36]) {
        const evaluated = evalFrame(prepared, frame, {
          aspectRatio: '16:9',
          widthPx: 320,
          heightPx: 180,
        });
        await act(async () => {
          root.render(
            <AssetReaderContext.Provider value={cache}>
              <MediaFrameHarness work={doc} evaluated={evaluated} report={report} />
            </AssetReaderContext.Provider>,
          );
          await flushMicrotasks();
        });
        expect(report).not.toHaveBeenCalled();
        const seek = videos[0]?.currentTime ?? -1;
        expect(Math.floor(seek * rate)).toBe(
          frame === 29 ? Math.floor((29 * rate) / 30) : rate - 1,
        );
      }
    } finally {
      await act(async () => root.unmount());
    }
  },
);
