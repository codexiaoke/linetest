import { vi } from 'vitest';
import { createMiniNode, createMiniText, type MiniDocument, type MiniNode } from './mini-node';
export type { MiniNode } from './mini-node';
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
    static TEXT_NODE = 3;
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
