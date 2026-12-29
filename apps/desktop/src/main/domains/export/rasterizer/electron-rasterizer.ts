import { fileURLToPath } from 'node:url';
import type { FrameViewport } from '@linetest/scene-runtime';
import { registerRasterizerRunner } from '../../../infra/rasterizer-port.js';
import type { OffscreenControls, SurfaceSlotDescriptor } from '../export-bridge.js';
import type { ExportTimingRecorder } from '../export-timing.js';
import {
  captureSurface,
  capturedViewport,
  cropInspection,
  readViewportImage,
  pinPixelViewport,
} from './pixel-viewport.js';
import { cacheShutterSamples } from './shutter-samples.js';
import type {
  CallPage,
  FrameRasterizer,
  RasterizerFactory,
  WithRasterizerOptions,
} from './types.js';

const INITIAL_PAINT_SETTLE_TIMEOUT_MS = 1_500;
const PAINT_FALLBACK_TIMEOUT_MS = 1_500;
// HTML 变更也可能只改变画外内容。已收到相同像素时给迟到的新图留出合成时间，再回读当前表面。
const DUPLICATE_PAINT_TIMEOUT_MS = 100;

const windows = new Set<Electron.BrowserWindow>();

/** 程序退出时主动销毁仍在加载或等待合成的隐藏窗口。 */
export function destroyOffscreenWindows(): void {
  for (const window of windows) if (!window.isDestroyed()) window.destroy();
}

type OffscreenReply =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

function createPaintSync(window: Electron.BrowserWindow, view: FrameViewport) {
  let initialPaintSettled = false;
  let pendingInitialPaint: (() => void) | undefined;
  let pendingPaint: ((image?: Electron.NativeImage) => void) | undefined;

  window.webContents.on('paint', (_event, _dirty, image) => {
    initialPaintSettled = true;
    pendingInitialPaint?.();
    pendingPaint?.(image);
  });

  return {
    async ensureInitialPaintSettled() {
      // 首次抓帧前先等空页面初始 paint 落定，避免首帧被 loadFile 的空白帧抢先满足。
      if (initialPaintSettled) return;
      initialPaintSettled = true;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => pendingInitialPaint?.(), INITIAL_PAINT_SETTLE_TIMEOUT_MS);
        pendingInitialPaint = () => {
          pendingInitialPaint = undefined;
          clearTimeout(timer);
          resolve();
        };
        if (typeof window.webContents.invalidate === 'function') window.webContents.invalidate();
      });
    },
    armNextPaint(previous: Buffer | undefined) {
      const promise = new Promise<{
        image: Electron.NativeImage | undefined;
        bitmap: Buffer | undefined;
      }>((resolve) => {
        let duplicate = false;
        const finish = (image?: Electron.NativeImage, bitmap?: Buffer) => {
          pendingPaint = undefined;
          clearTimeout(timer);
          resolve({ image, bitmap });
        };
        let timer = setTimeout(finish, PAINT_FALLBACK_TIMEOUT_MS);
        pendingPaint = (image) => {
          if (!image || !previous || image.isEmpty()) return finish(image);
          try {
            // 倾斜镜头可能重复提交上一帧。快门底图不含光标，错收一次就会把后续样本也错开。
            const visible = capturedViewport(image, view.widthPx, view.heightPx);
            const pixels = visible.toBitmap({ scaleFactor: 1 });
            if (!pixels.equals(previous)) return finish(visible, pixels);
            if (!duplicate) {
              duplicate = true;
              clearTimeout(timer);
              timer = setTimeout(finish, DUPLICATE_PAINT_TIMEOUT_MS);
            }
          } catch {
            // 不在 Electron 回调内抛错，交给正常的视口和位图校验路径。
            finish(image);
          }
        };
      });
      return { promise, cancel: () => pendingPaint?.() };
    },
    cleanup() {
      pendingInitialPaint?.();
      pendingPaint?.();
    },
  };
}

function createIpcCaller(
  window: Electron.BrowserWindow,
  ipcMain: Electron.IpcMain,
  ready: Promise<void>,
  signal: AbortSignal,
) {
  const senderId = window.webContents.id;
  let nextCallId = 1;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const onReply = (event: Electron.IpcMainEvent, payload: OffscreenReply) => {
    if (event.sender.id !== senderId) return;
    const entry = pending.get(payload.id);
    if (!entry) return;
    pending.delete(payload.id);
    if (payload.ok) entry.resolve(payload.value);
    else entry.reject(new Error(payload.error));
  };
  ipcMain.on('linetest:offscreen:reply', onReply);

  /** 通过结构化克隆 IPC 调用离屏页面方法，避免逐帧 executeJavaScript 导致 V8 脚本缓存无限膨胀。 */
  const callPage: CallPage = async <K extends keyof OffscreenControls>(
    method: K,
    ...args: Parameters<OffscreenControls[K]>
  ): Promise<Awaited<ReturnType<OffscreenControls[K]>>> => {
    await ready;
    signal.throwIfAborted();
    if (window.isDestroyed()) throw new Error('离屏渲染窗口已销毁');
    const id = nextCallId++;
    const result = await new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      window.webContents.send('linetest:offscreen:call', { id, method, args });
    });
    return result as Awaited<ReturnType<OffscreenControls[K]>>;
  };

  const cleanup = (reason: string) => {
    ipcMain.removeListener('linetest:offscreen:reply', onReply);
    for (const entry of pending.values()) entry.reject(new Error(reason));
    pending.clear();
  };
  return { callPage, cleanup };
}

function loadOffscreenPage(window: Electron.BrowserWindow, isPackaged: boolean): Promise<void> {
  const devBase = !isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  const devUrl = devBase
    ? new URL('offscreen/index.html', devBase.endsWith('/') ? devBase : devBase + '/')
    : undefined;
  const useDevUrl =
    devUrl &&
    devUrl.protocol === 'http:' &&
    (devUrl.hostname === 'localhost' || devUrl.hostname === '127.0.0.1');
  return useDevUrl
    ? window.loadURL(devUrl.href)
    : window.loadFile(fileURLToPath(new URL('../renderer/offscreen/index.html', import.meta.url)));
}

interface CaptureState {
  image: Electron.NativeImage | undefined;
  png: Buffer | undefined;
  rawBitmap: Buffer | undefined;
}

function resetCaptureCache(cache: CaptureState): void {
  cache.image = undefined;
  cache.png = undefined;
  cache.rawBitmap = undefined;
}

function runMeasured<T>(
  timing: ExportTimingRecorder | undefined,
  stage: 'renderSceneHtmlMs' | 'capturePageMs' | 'imageEncodeMs',
  task: () => Promise<T> | T,
): Promise<T> | T {
  return timing ? timing.measure(stage, task) : task();
}

interface SyncedCaptureDeps {
  readonly window: Electron.BrowserWindow;
  readonly ready: Promise<void>;
  readonly signal: AbortSignal;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly callPage: CallPage;
  readonly paintSync: ReturnType<typeof createPaintSync>;
  readonly cache: CaptureState;
  readonly timing: ExportTimingRecorder | undefined;
}

/**
 * 统一的两阶段确定性 `paint` 抓帧入口（供 `capture` 与 `captureRaw` 共用）：
 * 1. 先执行 `prepareSceneFrame` 完成图片预解码、字体就绪与表面离屏绘制（不触碰可见 DOM）；
 * 2. 若外层 HTML 与全部表面均未变化则直接复用上一完整帧，零等待；
 * 3. 确认变化后再挂接 `paint` 等待器并调用纯同步 `commitPreparedScene`，等待 Viz 真实提交后再读出像素。
 */
async function captureSyncedImage(
  deps: SyncedCaptureDeps,
  html: string,
  surfaces?: readonly SurfaceSlotDescriptor[],
): Promise<{ image: Electron.NativeImage; reused: boolean }> {
  const { window, ready, signal, widthPx, heightPx, callPage, paintSync, cache, timing } = deps;
  await ready;
  signal.throwIfAborted();
  await paintSync.ensureInitialPaintSettled();
  signal.throwIfAborted();

  let changed: boolean;
  try {
    changed = await runMeasured(timing, 'renderSceneHtmlMs', () =>
      callPage('prepareSceneFrame', html, widthPx, heightPx, surfaces ?? []),
    );
  } catch (error) {
    resetCaptureCache(cache);
    throw error;
  }
  signal.throwIfAborted();
  if (!changed) {
    const image = cache.image ?? capturedViewport(await captureSurface(window), widthPx, heightPx);
    cache.image = image;
    return { image, reused: true };
  }

  const previous = html.includes('data-lt-camera=')
    ? (cache.rawBitmap ?? cache.image?.toBitmap({ scaleFactor: 1 }))
    : undefined;
  const waiter = paintSync.armNextPaint(previous);
  try {
    await runMeasured(timing, 'renderSceneHtmlMs', () => callPage('commitPreparedScene'));
  } catch (error) {
    waiter.cancel();
    resetCaptureCache(cache);
    throw error;
  }
  signal.throwIfAborted();
  const { image, bitmap } = await runMeasured(timing, 'capturePageMs', async () => {
    const painted = await waiter.promise;
    const surface = await readViewportImage(window, painted.image, !cache.image);
    return { image: capturedViewport(surface, widthPx, heightPx), bitmap: painted.bitmap };
  });
  cache.image = image;
  cache.png = undefined;
  cache.rawBitmap = bitmap;
  return { image, reused: false };
}

function createOffscreenBrowserWindow(
  BrowserWindow: typeof Electron.BrowserWindow,
  viewport: FrameViewport,
): Electron.BrowserWindow {
  const preloadPath = fileURLToPath(new URL('../preload/offscreen.cjs', import.meta.url));
  const window = new BrowserWindow({
    show: false,
    transparent: viewport.overlayClipIds !== undefined,
    frame: false,
    useContentSize: true,
    enableLargerThanScreen: true,
    width: viewport.widthPx,
    height: viewport.heightPx,
    webPreferences: {
      offscreen: true,
      // 仅离屏成片需要原生子树绘制记录，工作台不启用实验接口。
      enableBlinkFeatures: 'CanvasDrawElement',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload: preloadPath,
    },
  });
  windows.add(window);
  // 离屏导出窗口提高合成帧率至 240Hz，将每帧双 rAF 同步屏障耗时从 ~33ms 降至 ~8ms。
  if (typeof window.webContents.setFrameRate === 'function') window.webContents.setFrameRate(240);
  return window;
}

/** 创建基于 Electron 隐藏离屏窗口的光栅化器。 */
export const createElectronRasterizer: RasterizerFactory = async (viewport, signal, timing) => {
  const { widthPx, heightPx } = viewport;
  const { app, BrowserWindow, ipcMain, nativeImage } = await import('electron');
  signal.throwIfAborted();
  const window = createOffscreenBrowserWindow(BrowserWindow, viewport);

  const ready = loadOffscreenPage(window, app.isPackaged).then(() => {
    signal.throwIfAborted();
    return pinPixelViewport(window, widthPx, heightPx);
  });
  // 初始化即可能取消，加载被销毁窗口的拒绝仍由实际调用方取得。
  ready.catch(() => {});
  const ipc = createIpcCaller(window, ipcMain, ready, signal);
  const paintSync = createPaintSync(window, viewport);
  const cache: CaptureState = { image: undefined, png: undefined, rawBitmap: undefined };
  const cleanupAll = (reason: string) => {
    paintSync.cleanup();
    ipc.cleanup(reason);
  };
  window.once('closed', () => {
    windows.delete(window);
    cleanupAll('离屏渲染窗口已关闭');
  });
  window.webContents.once('render-process-gone', (_event, details) => {
    cleanupAll(`离屏渲染进程异常退出（${details.reason}）`);
  });

  const deps: SyncedCaptureDeps = {
    window,
    ready,
    signal,
    widthPx,
    heightPx,
    callPage: ipc.callPage,
    paintSync,
    cache,
    timing,
  };
  const samples = cacheShutterSamples(async (html, surfaces) => {
    const { image, reused } = await captureSyncedImage(deps, html, surfaces);
    const bitmap =
      cache.rawBitmap ??
      (await runMeasured(timing, 'imageEncodeMs', () => image.toBitmap({ scaleFactor: 1 })));
    const expectedBytes = widthPx * heightPx * 4;
    if (bitmap.length !== expectedBytes) {
      throw new Error(`离屏原始位图字节数不匹配：期望 ${expectedBytes}，实际 ${bitmap.length}`);
    }
    cache.rawBitmap = bitmap;
    return { bytes: bitmap, reused };
  }, signal);
  return {
    callPage: ipc.callPage,
    bitmapToPng: (bytes) =>
      nativeImage.createFromBitmap(bytes, { width: widthPx, height: heightPx }).toPNG(),
    pngToBitmap: (png) => nativeImage.createFromBuffer(png).toBitmap(),
    async capture(html, region) {
      samples.clear();
      const { image, reused } = await captureSyncedImage(deps, html);
      // 缓存键只认整帧。相同场景可在同一批次中先裁局部再抓整张拼图。
      if (region) return cropInspection(image, region).toPNG({ scaleFactor: 1 });
      if (reused && cache.png) return cache.png;
      const png = await runMeasured(timing, 'imageEncodeMs', () => image.toPNG({ scaleFactor: 1 }));
      cache.png = png;
      return png;
    },
    captureRaw: samples.captureRaw,
    dispose() {
      samples.clear();
      resetCaptureCache(cache);
      cleanupAll('离屏渲染任务已释放');
      if (!window.isDestroyed()) window.destroy();
    },
  };
};

/** 取消立即销毁窗口并唤醒等待方，包括页面脚本因窗口消失而无法结算的情况。 */
export async function withRasterizer<T>(
  viewport: FrameViewport,
  signal: AbortSignal,
  render: (rasterizer: FrameRasterizer) => Promise<T>,
  options: WithRasterizerOptions = {},
): Promise<T> {
  const factory = options.factory ?? createElectronRasterizer;
  const { timing } = options;
  signal.throwIfAborted();
  const rasterizer = timing
    ? await factory(viewport, signal, timing)
    : await factory(viewport, signal);
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    rasterizer.dispose();
  }
  let unsubscribe = () => {};
  try {
    signal.throwIfAborted();
    const cancelled = new Promise<never>((_, reject) => {
      const abort = () => {
        dispose();
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      unsubscribe = () => signal.removeEventListener('abort', abort);
    });
    return await Promise.race([cancelled, render(rasterizer)]);
  } finally {
    unsubscribe();
    dispose();
  }
}

registerRasterizerRunner((viewport, signal, render) => withRasterizer(viewport, signal, render));
