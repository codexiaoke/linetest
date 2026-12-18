import { expect, vi } from 'vitest';
import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  VIDEO_SEEK_NUDGE_SECONDS,
} from '../video-frames';

const originalDocument = globalThis.document;

/** 原件模式实际写入 `currentTime` 的秒数（向后微移以避开 Chromium 微秒截断落到前一帧）。 */
export const nudged = (seconds: number) => seconds + VIDEO_SEEK_NUDGE_SECONDS;

export interface MockMediaError {
  code?: number;
  message: string;
}

export type MockLoadOutcome = string | MockMediaError | 'hang' | undefined;
export type MockSeekOutcome = string | MockMediaError | 'hang' | undefined;

export interface MockVideoElement {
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

export interface MockDomOptions {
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
export function expectMediaUrlWithGeneration(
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

export function installMockDom(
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
        getContext() {
          return { canvas: this, clearRect: vi.fn(), drawImage: vi.fn() };
        },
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
        if (loadFailure === 'hang') return;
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

export function restoreMockDom() {
  Object.defineProperty(globalThis, 'document', {
    value: originalDocument,
    configurable: true,
    writable: true,
  });
  vi.restoreAllMocks();
}
