import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import {
  prepareWorkScenes,
  type EvaluatedFrame,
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
  type VideoFrames,
} from '../video-frames';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
const originalNode = globalThis.Node;

interface ControllableVideo {
  src: string;
  crossOrigin: string | null;
  muted: boolean;
  preload: string;
  duration: number;
  videoWidth: number;
  videoHeight: number;
  seeking: boolean;
  error: { code?: number; message: string } | null;
  currentTime: number;
  removedSrc: boolean;
  loadedCount: number;
  emitLoaded: () => void;
  emitError: (message: string, code?: number) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  removeAttribute: (name: string) => void;
  load: () => void;
}

interface MiniNode {
  nodeType: number;
  nodeName: string;
  tagName: string;
  namespaceURI: string;
  ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null;
  childNodes: MiniNode[];
  style: Record<string, string>;
  attributes: Map<string, string>;
  nodeValue: string;
  readonly firstChild: MiniNode | null;
  readonly nextSibling: MiniNode | null;
  textContent: string;
  appendChild: (child: MiniNode) => MiniNode;
  removeChild: (child: MiniNode) => MiniNode;
  insertBefore: (child: MiniNode, before: MiniNode | null) => MiniNode;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  addEventListener: () => void;
  removeEventListener: () => void;
  contains: (other: MiniNode | null) => boolean;
}

interface MiniDocument {
  nodeType: number;
  nodeName: string;
  defaultView: object | null;
  documentElement: MiniNode | null;
  body: MiniNode | null;
  activeElement: MiniNode | null;
  createElement: (tag: string) => MiniNode | ControllableVideo | object;
  createTextNode: (text: string) => MiniNode;
  createComment: (text: string) => MiniNode;
  addEventListener: () => void;
  removeEventListener: () => void;
}

function createMiniNode(tag: string, nodeType: number, doc: MiniDocument | null): MiniNode {
  const node: MiniNode = {
    nodeType,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc,
    parentNode: null,
    childNodes: [],
    style: {},
    attributes: new Map(),
    nodeValue: '',
    get firstChild() {
      return node.childNodes[0] ?? null;
    },
    get nextSibling() {
      if (!node.parentNode) return null;
      const index = node.parentNode.childNodes.indexOf(node);
      return index >= 0 ? (node.parentNode.childNodes[index + 1] ?? null) : null;
    },
    get textContent() {
      return node.nodeType === 3
        ? node.nodeValue
        : node.childNodes.map((child) => child.textContent).join('');
    },
    set textContent(value: string) {
      if (node.nodeType === 3) {
        node.nodeValue = String(value);
      } else {
        node.childNodes = value ? [createMiniText(String(value), node.ownerDocument)] : [];
      }
    },
    appendChild(child: MiniNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      node.childNodes.push(child);
      return child;
    },
    removeChild(child: MiniNode) {
      const index = node.childNodes.indexOf(child);
      if (index >= 0) {
        node.childNodes.splice(index, 1);
        child.parentNode = null;
      }
      return child;
    },
    insertBefore(child: MiniNode, before: MiniNode | null) {
      if (!before) return node.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      const index = node.childNodes.indexOf(before);
      node.childNodes.splice(index >= 0 ? index : node.childNodes.length, 0, child);
      return child;
    },
    setAttribute(name: string, value: string) {
      node.attributes.set(name, String(value));
    },
    removeAttribute(name: string) {
      node.attributes.delete(name);
    },
    addEventListener() {},
    removeEventListener() {},
    contains(other: MiniNode | null) {
      let current = other;
      while (current) {
        if (current === node) return true;
        current = current.parentNode;
      }
      return false;
    },
  };
  return node;
}

function createMiniText(text: string, doc: MiniDocument | null): MiniNode {
  const node = createMiniNode('#text', 3, doc);
  node.nodeValue = text;
  return node;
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

/** 搭建供 React 19 createRoot 在 Node 环境真实挂载的轻量 DOM，并拦截 <video> 以便精确控制事件与快照顺序。 */
function installReactDomShim(
  onVideoSrcSet: (video: ControllableVideo, src: string) => void,
  onVideoSeek?: (video: ControllableVideo, nextTime: number) => boolean | void,
) {
  const videos: ControllableVideo[] = [];
  const doc: MiniDocument = {
    nodeType: 9,
    nodeName: '#document',
    defaultView: null,
    documentElement: null,
    body: null,
    activeElement: null,
    createElement(tag: string) {
      if (tag === 'canvas') {
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: vi.fn() }),
          toDataURL: () => `data:image/jpeg;base64,${canvas.width}x${canvas.height}`,
        };
        return canvas;
      }
      if (tag === 'video') {
        const listeners = new Map<string, Set<() => void>>();
        const emit = (type: string) => {
          for (const listener of [...(listeners.get(type) ?? [])]) listener();
        };
        let srcValue = '';
        let timeValue = 0;
        const video: ControllableVideo = {
          crossOrigin: null,
          muted: false,
          preload: '',
          duration: 2.0,
          videoWidth: 1920,
          videoHeight: 1080,
          seeking: false,
          error: null,
          removedSrc: false,
          loadedCount: 0,
          get src() {
            return srcValue;
          },
          set src(next: string) {
            srcValue = next;
            onVideoSrcSet(video, next);
          },
          get currentTime() {
            return timeValue;
          },
          set currentTime(next: number) {
            timeValue = next;
            if (onVideoSeek?.(video, next) === false) {
              video.seeking = true;
              return;
            }
            video.seeking = false;
            queueMicrotask(() => emit('seeked'));
          },
          emitLoaded() {
            emit('loadeddata');
          },
          emitError(message: string, code?: number) {
            video.error = code === undefined ? { message } : { code, message };
            emit('error');
          },
          addEventListener(type: string, listener: () => void) {
            let bucket = listeners.get(type);
            if (!bucket) {
              bucket = new Set();
              listeners.set(type, bucket);
            }
            bucket.add(listener);
          },
          removeEventListener(type: string, listener: () => void) {
            listeners.get(type)?.delete(listener);
          },
          removeAttribute(name: string) {
            if (name === 'src') {
              srcValue = '';
              video.removedSrc = true;
            }
          },
          load() {
            video.error = null;
            video.loadedCount += 1;
          },
        };
        videos.push(video);
        return video;
      }
      return createMiniNode(tag, 1, doc);
    },
    createTextNode(text: string) {
      return createMiniText(text, doc);
    },
    createComment(text: string) {
      const node = createMiniNode('#comment', 8, doc);
      node.nodeValue = text;
      return node;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const html = createMiniNode('html', 1, doc);
  const body = createMiniNode('body', 1, doc);
  html.appendChild(body);
  doc.documentElement = html;
  doc.body = body;

  class MockNode {
    static ELEMENT_NODE = 1;
  }
  const win = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    Node: MockNode,
    HTMLIFrameElement: class {},
  };
  doc.defaultView = win;

  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: win.Node,
    configurable: true,
    writable: true,
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  return { container, videos };
}

function makeWorkAndFrame(assetId: string, sha256: string, sourceFrame = 1) {
  const visualTheme = {
    background: '#000000',
    foreground: '#ffffff',
    accent: '#3b82f6',
    fontFamily: 'sans-serif',
  } as const;
  const work: ProjectedWork = {
    schemaVersion: 1,
    metadata: { id: 'work-react', title: 'React 代理恢复测试' },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme,
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/demo.mp4' },
      },
    ],
    tracks: [],
    transitions: [],
    annotations: [],
    audioMix: {
      duckingEnabled: true,
      duckingGainDb: -8,
    },
    pronunciationDict: [],
  };
  const fullBox = { x: 0, y: 0, width: 1920, height: 1080 };
  const evaluated: EvaluatedFrame = {
    frameIndex: sourceFrame,
    tick: sourceFrame * 2000,
    viewport: { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    theme: visualTheme,
    layers: [
      {
        clipId: 'clip-1',
        trackId: 'track-main',
        trackKind: 'main',
        kind: 'media',
        box: fullBox,
        rotationDegrees: 0,
        opacity: 1,
        blendMode: 'normal',
        offsetX: 0,
        offsetY: 0,
        wipe: 0,
        transitionScale: 1,
        elements: [],
        effects: [],
        media: {
          assetId,
          sourceFrame,
          sourceTick: sourceFrame * 2000,
          fit: 'contain',
          crop: { x: 0, y: 0, width: 1, height: 1 },
          imageBox: fullBox,
          visibleBox: fullBox,
          backgroundBox: fullBox,
        },
      },
    ],
  };
  return { work, evaluated };
}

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

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

afterEach(() => {
  Object.defineProperty(globalThis, 'document', {
    value: originalDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: originalWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: originalNode,
    configurable: true,
    writable: true,
  });
  vi.restoreAllMocks();
});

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
  const { container, videos } = installReactDomShim((video, src) => {
    if (src.startsWith('linetest-media://proxy/') && failProxy) {
      queueMicrotask(() => video.emitError('404 Not Found', MEDIA_ERR_SRC_NOT_SUPPORTED));
    } else {
      queueMicrotask(() => video.emitLoaded());
    }
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const { work, evaluated } = makeWorkAndFrame(assetId, sha, 1);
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
  const { container, videos } = installReactDomShim((video, src) => {
    if (src.startsWith('linetest-media://proxy/') && failProxy) {
      queueMicrotask(() => video.emitError('404 Not Found', MEDIA_ERR_SRC_NOT_SUPPORTED));
    } else {
      queueMicrotask(() => video.emitLoaded());
    }
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const { work, evaluated } = makeWorkAndFrame(assetId, sha, 1);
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
  const { container, videos } = installReactDomShim((video, src) => {
    if (src.startsWith('linetest-media://proxy/') && !firstProxyVideo) {
      // 挂起首个代理加载，等待主进程 failed 快照先到达后再补发 error 事件。
      firstProxyVideo = video;
      return;
    }
    queueMicrotask(() => video.emitLoaded());
  });

  const store = attachVideoProxyStore(vi.fn(async () => proxyIndex));
  const cache = new AssetCache(async () => ({ mimeType: 'video/mp4', bytes: Uint8Array.of(1) }));
  const report = vi.fn();
  const { work, evaluated } = makeWorkAndFrame(assetId, sha, 1);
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

function SceneFrameHarness(props: {
  work: ProjectedWork;
  scene: PreparedWorkScenes;
  frame: number;
  report: (e: unknown) => void;
}) {
  const state = useSceneFrame(
    props.work,
    props.scene,
    props.frame,
    false,
    { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    null,
    undefined,
    props.report,
  );
  return <div>{state.svg}</div>;
}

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
  const { container, videos } = installReactDomShim(
    (video, src) => {
      srcHistory.push(src);
      video.duration = 20.0;
      if (diskCorrupted) {
        queueMicrotask(() => video.emitError('原件 403', MEDIA_ERR_SRC_NOT_SUPPORTED));
      } else {
        queueMicrotask(() => video.emitLoaded());
      }
    },
    (video, nextTime) => {
      // 模拟在 F30 (1.0s) 正常出帧后，磁盘被改写并拖到 13.5s (F406) 遇到 403 触发 error 事件
      if (diskCorrupted && nextTime > 5) {
        queueMicrotask(() => video.emitError('Range 403', MEDIA_ERR_NETWORK));
        return false;
      }
      return true;
    },
  );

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
      } as unknown as VideoFrames;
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
      pool.decodeFrame(content, 'proxy', 0, readIndex, ac.signal),
    ).resolves.toMatchObject({ image: 'asset-img' });
    expect(onProxyDecodeFailure).not.toHaveBeenCalled();

    // 2. 同一 ready 代数（rev=1）并发触发两次 MEDIA_ERR_DECODE -> 只上报 1 次
    nextProxyError = new VideoFrameError('decode err', {
      kind: 'media_error',
      stage: 'seek',
      mediaErrorCode: MEDIA_ERR_DECODE,
    });
    const [r1, r2] = await Promise.all([
      pool.decodeFrame(content, 'proxy', 0, readIndex, ac.signal),
      pool.decodeFrame(content, 'proxy', 0.1, readIndex, ac.signal),
    ]);
    expect(r1.image).toBe('asset-img');
    expect(r2.image).toBe('asset-img');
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
    await pool.decodeFrame(content, 'proxy', 0, readIndex, ac.signal);
    expect(onProxyDecodeFailure).toHaveBeenCalledTimes(1);

    // 4. ready 代数递增为 rev=2（自愈重新生成后）再次遇到永久解码失败 -> 允许再上报 1 次
    pool.syncProxyStates({ [assetId]: readyState }, { [assetId]: 2 });
    await pool.decodeFrame(content, 'proxy', 0, readIndex, ac.signal);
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
  const { container } = installReactDomShim((video, src) => {
    video.duration = 2.0;
    if (src.startsWith('linetest-media://proxy/')) {
      queueMicrotask(() => video.emitError('decode failed', MEDIA_ERR_DECODE));
    } else {
      queueMicrotask(() => video.emitLoaded());
    }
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
  const work = {
    fps: { numerator: 30, denominator: 1 },
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256: sha,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/a.mp4' },
      },
    ],
  } as unknown as ProjectedWork;
  const evaluated = {
    layers: [{ media: { assetId, sourceFrame: 0 } }],
  } as unknown as EvaluatedFrame;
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
