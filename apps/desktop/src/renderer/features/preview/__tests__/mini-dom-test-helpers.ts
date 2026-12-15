import { vi } from 'vitest';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  prepareWorkScenes,
  type EvaluatedFrame,
  type ProjectedWork,
} from '@linetest/scene-runtime';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
const originalNode = globalThis.Node;

export interface ControllableVideo {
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

export interface MiniNode {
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
  load?: () => void;
  addEventListener: (type: string, listen: (event: object) => void) => void;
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
    addEventListener(type, listen) {
      if (type === 'load') node.load = () => listen({ type, target: node });
    },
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

function createControllableVideo(
  onVideoSrcSet?: (video: ControllableVideo, src: string) => void,
  onVideoSeek?: (video: ControllableVideo, nextTime: number) => boolean | void,
): ControllableVideo {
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
      onVideoSrcSet?.(video, next);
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
      video.loadedCount += 1;
    },
  };
  return video;
}

/** 搭建供 React 19 createRoot 在 Node 环境真实挂载的轻量 DOM，可选拦截 <video> 以便精确控制事件与快照顺序。 */
export function installReactDomShim(options?: {
  onVideoSrcSet?: (video: ControllableVideo, src: string) => void;
  onVideoSeek?: (video: ControllableVideo, nextTime: number) => boolean | void;
}) {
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
      if (tag === 'video' && options?.onVideoSrcSet) {
        const video = createControllableVideo(options.onVideoSrcSet, options.onVideoSeek);
        videos.push(video);
        return video;
      }
      return createMiniNode(tag, 1, doc);
    },
    createTextNode: (text) => createMiniText(text, doc),
    createComment: (text) => {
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
    setTimeout,
    clearTimeout,
    requestAnimationFrame: vi.fn(() => 1),
    cancelAnimationFrame: vi.fn(),
  };
  doc.defaultView = win;

  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', {
    value: MockNode,
    configurable: true,
    writable: true,
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const collectIframes = (node: MiniNode): MiniNode[] =>
    node.nodeName === 'IFRAME' ? [node] : node.childNodes.flatMap(collectIframes);
  const iframes = () => body.childNodes.flatMap(collectIframes);
  return { container, videos, iframes };
}

export function restoreReactDomShim() {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
}

export async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

export function makeVideoWorkAndFrame(assetId: string, sha256: string, sourceFrame = 1) {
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
    audioMix: { duckingEnabled: true, duckingGainDb: -8 },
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

export async function createPreviewWork(id: string, htmlPath?: string) {
  const assetId = `vid-${id}`;
  const durationTicks = 20 * TICKS_PER_SECOND;
  const work: ProjectedWork = {
    schemaVersion: 1,
    metadata: { id: `work-${id}`, title: `旧帧滞留测试-${id}` },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: {
      background: '#000000',
      foreground: '#ffffff',
      accent: '#3b82f6',
      fontFamily: 'sans-serif',
    },
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256: 'a'.repeat(64),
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
                payload: htmlPath
                  ? { kind: 'custom_scene', runtime: 'html', path: htmlPath, props: {} }
                  : { kind: 'media', assetId, stream: 'visual' },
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
  const timeline = {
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
  };
  return { assetId, work, scene: await prepareWorkScenes(work, timeline), timeline };
}
