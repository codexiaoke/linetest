import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VideoToolInput, VideoToolOutput, WorkDocument } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  composeFrame,
  evalFrame,
  mergeMediaSources,
  prepareWorkScenes,
  type EvaluatedFrame,
  type FrameSurface,
  type FrameViewport,
  type MediaClicks,
  type MediaFrameImages,
  type MediaSource,
} from '@linetest/scene-runtime';
import type { OffscreenControls } from '../offscreen/protocol.js';
import { mediaMime, readAssetBytes } from './asset-ingest.js';
import { captureEventsForPath } from './capture-events.js';
import { workPath } from './acp-policy.js';
import { AppConfigStore } from './config-store.js';
import { loadCompiledCustomScene, transpileCustomSceneSource } from './custom-scene-compiler.js';
import { findVerifiedFfmpeg, type VerifiedFfmpeg } from './ffmpeg-bin.js';
import type { FrameInspectorPort } from './ports.js';
import { OffscreenVideoDecoder } from './video-frame-extractor.js';

type CallPage = <K extends keyof OffscreenControls>(
  method: K,
  ...args: Parameters<OffscreenControls[K]>
) => Promise<Awaited<ReturnType<OffscreenControls[K]>>>;

/** 一个任务独占一个固定视口；销毁须同步且可重复。注入光栅化器时无需加载 Electron。 */
export interface FrameRasterizer {
  capture(html: string): Promise<Buffer>;
  callPage?: CallPage;
  dispose(): void;
}
/** 创建窗口后即可返回，资源加载由 capture / callPage 等待，以便取消加载中的窗口。 */
export type RasterizerFactory = (
  viewport: FrameViewport,
  signal: AbortSignal,
) => FrameRasterizer | Promise<FrameRasterizer>;

const windows = new Set<Electron.BrowserWindow>();
/** 程序退出时主动销毁仍在加载或等待合成的隐藏窗口。 */
export function destroyOffscreenWindows() {
  for (const window of windows) if (!window.isDestroyed()) window.destroy();
}

const createElectronRasterizer: RasterizerFactory = async ({ widthPx, heightPx }, signal) => {
  const { app, BrowserWindow, ipcMain } = await import('electron');
  signal.throwIfAborted();
  const preloadPath = fileURLToPath(new URL('../preload/offscreen.cjs', import.meta.url));
  const window = new BrowserWindow({
    show: false,
    frame: false,
    useContentSize: true,
    enableLargerThanScreen: true,
    width: widthPx,
    height: heightPx,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload: preloadPath,
    },
  });
  windows.add(window);
  const senderId = window.webContents.id;
  let nextCallId = 1;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const rejectAll = (reason: string) => {
    for (const entry of pending.values()) entry.reject(new Error(reason));
    pending.clear();
  };
  const onReply = (
    event: Electron.IpcMainEvent,
    payload: { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string },
  ) => {
    if (event.sender.id !== senderId) return;
    const entry = pending.get(payload.id);
    if (!entry) return;
    pending.delete(payload.id);
    if (payload.ok) entry.resolve(payload.value);
    else entry.reject(new Error(payload.error));
  };
  ipcMain.on('linetest:offscreen:reply', onReply);
  const cleanupIpc = (reason: string) => {
    ipcMain.removeListener('linetest:offscreen:reply', onReply);
    rejectAll(reason);
  };
  window.once('closed', () => {
    windows.delete(window);
    cleanupIpc('离屏渲染窗口已关闭');
  });
  window.webContents.once('render-process-gone', (_event, details) => {
    cleanupIpc(`离屏渲染进程异常退出（${details.reason}）`);
  });
  const devBase = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  const devUrl = devBase
    ? new URL('offscreen/index.html', devBase.endsWith('/') ? devBase : devBase + '/')
    : undefined;
  const useDevUrl =
    devUrl &&
    devUrl.protocol === 'http:' &&
    (devUrl.hostname === 'localhost' || devUrl.hostname === '127.0.0.1');
  const ready = useDevUrl
    ? window.loadURL(devUrl.href)
    : window.loadFile(fileURLToPath(new URL('../renderer/offscreen/index.html', import.meta.url)));
  // 初始化即可能取消，加载被销毁窗口的拒绝仍由实际调用方取得。
  ready.catch(() => {});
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
  return {
    callPage,
    async capture(html) {
      await callPage('renderSceneHtml', html, widthPx, heightPx);
      const image = await window.webContents.capturePage(undefined, { stayHidden: true });
      const size = image.getSize();
      if (size.width !== widthPx || size.height !== heightPx || image.isEmpty())
        throw new Error('离屏截图为空或像素尺寸错误');
      return image.toPNG({ scaleFactor: 1 });
    },
    dispose() {
      cleanupIpc('离屏渲染任务已释放');
      if (!window.isDestroyed()) window.destroy();
    },
  };
};

/** 取消立即销毁窗口并唤醒等待方，包括页面脚本因窗口消失而无法结算的情况。 */
export async function withRasterizer<T>(
  viewport: FrameViewport,
  signal: AbortSignal,
  render: (rasterizer: FrameRasterizer) => Promise<T>,
  factory: RasterizerFactory = createElectronRasterizer,
): Promise<T> {
  signal.throwIfAborted();
  const rasterizer = await factory(viewport, signal);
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

async function loadFrameAssets(
  work: WorkDocument,
  directory: string | undefined,
  signal: AbortSignal,
  allowExternal = false,
  stagedSources?: ReadonlyMap<string, string>,
) {
  const images: Record<string, MediaFrameImages[string]> = Object.create(null);
  const clicks: Record<string, MediaClicks[string]> = Object.create(null);
  const videoDecoder = new OffscreenVideoDecoder();
  const customScenes: Record<string, string> = Object.create(null);
  const customSceneErrors: Record<string, string> = Object.create(null);
  const surfaceAssets: Record<string, { mimeType: string; bytesBase64: string }> =
    Object.create(null);
  let hasSurfaceScene = false;
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (payload?.kind === 'custom_scene') {
        if (payload.runtime === 'canvas2d' || payload.runtime === 'three') hasSurfaceScene = true;
        if (!(payload.path in customScenes)) {
          try {
            const frozen = stagedSources?.get(payload.path);
            if (frozen !== undefined) {
              customScenes[payload.path] = transpileCustomSceneSource(
                frozen,
                payload.path,
                payload.runtime,
              );
            } else {
              if (!directory || (stagedSources && payload.path.startsWith('scenes/.staging/')))
                throw new Error('未找到已校验源码');
              customScenes[payload.path] = loadCompiledCustomScene(
                directory,
                payload.path,
                payload.runtime,
              );
            }
          } catch (error) {
            customSceneErrors[payload.path] =
              error instanceof Error ? error.message : String(error);
          }
        }
      }
    }
  }
  if (!directory)
    return { clicks, images, videoDecoder, customScenes, customSceneErrors, surfaceAssets };
  const activeAssets = new Set(
    work.tracks.flatMap((track) =>
      track.clips.flatMap((clip) => {
        const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
        return payload?.kind === 'media' ? [payload.assetId] : [];
      }),
    ),
  );
  for (const asset of work.assets) {
    const neededForSurface =
      hasSurfaceScene && (asset.kind === 'image' || asset.kind === 'model_3d');
    if (!activeAssets.has(asset.id) && !neededForSurface) continue;
    signal.throwIfAborted();
    const path =
      asset.location.kind === 'external'
        ? relative(directory, asset.location.path).split(sep).join('/')
        : asset.location.path;
    // 导出可读取创作者登记的图片、3D 模型与视频；ACP 只读取作品内独立文件，旁车点击轨迹永不外查。
    const outside = isAbsolute(path) || path === '..' || path.startsWith('../');
    if (outside && !allowExternal) continue;
    const mime = mediaMime(path);
    if (
      (asset.kind === 'image' && mime?.startsWith('image/')) ||
      (asset.kind === 'model_3d' && mime?.startsWith('model/'))
    ) {
      let bytes: Buffer;
      if (allowExternal && asset.location.kind === 'external') {
        bytes = (await readAssetBytes(directory, asset, signal)).bytes;
      } else {
        const file = workPath(directory, path);
        const stat = statSync(file);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('素材必须是作品内的独立文件');
        bytes = await readFile(file, { signal });
      }
      const bytesBase64 = bytes.toString('base64');
      if (asset.kind === 'image' && activeAssets.has(asset.id)) {
        images[asset.id] = { 0: 'data:' + mime + ';base64,' + bytesBase64 };
      }
      if (neededForSurface) {
        surfaceAssets[asset.id] = { mimeType: mime, bytesBase64 };
      }
    } else if (asset.kind === 'video' && activeAssets.has(asset.id)) {
      await videoDecoder.register(asset, directory, allowExternal, signal);
    }
    if (outside || !path.startsWith('assets/captures/')) continue;
    clicks[asset.id] = (await captureEventsForPath(directory, path, { signal })).clicks;
  }
  return { clicks, images, videoDecoder, customScenes, customSceneErrors, surfaceAssets };
}

function directCanvasSurface(frame: EvaluatedFrame) {
  const [layer] = frame.layers;
  if (frame.layers.length !== 1 || frame.dipOverlays?.length || !layer?.surface) return;
  const { box, surface } = layer;
  const { widthPx, heightPx } = frame.viewport;
  // 求值器为表面保留一个空的可选取元素；只有真正绘制的元素才需要 DOM 合成。
  if (
    layer.kind !== 'custom_scene' ||
    layer.elements.some((element) => element.kind !== 'custom_scene' || element.parts.length) ||
    layer.media ||
    layer.effects.length ||
    layer.transitionId ||
    layer.precedingTransitionIds?.length ||
    layer.wipeRect ||
    layer.wipe !== 1 ||
    layer.transitionScale !== 1 ||
    layer.offsetX !== 0 ||
    layer.offsetY !== 0 ||
    layer.rotationDegrees !== 0 ||
    layer.opacity !== 1 ||
    layer.blendMode !== 'normal' ||
    box.x !== 0 ||
    box.y !== 0 ||
    box.width !== widthPx ||
    box.height !== heightPx ||
    surface.width !== widthPx ||
    surface.height !== heightPx
  )
    return;
  return surface;
}

/** 质检与导出共享一次准备结果。导出者传入预设帧率的作品投影，所有片段和锚点一同换算。 */
export async function prepareOffscreenFrames(
  work: WorkDocument,
  viewport: FrameViewport,
  signal: AbortSignal,
  directory?: string,
  allowExternal = false,
  ffmpeg?: VerifiedFfmpeg,
  stagedSources?: ReadonlyMap<string, string>,
) {
  signal.throwIfAborted();
  const timeline = resolveTimeline(work);
  const { images, clicks, videoDecoder, customScenes, customSceneErrors, surfaceAssets } =
    await loadFrameAssets(work, directory, signal, allowExternal, stagedSources);
  const prepared = await prepareWorkScenes(work, timeline);
  const uploadedSurfaceAssets = new WeakMap<CallPage, Set<string>>();
  async function uploadSurfaceAssets(callPage: CallPage) {
    let uploaded = uploadedSurfaceAssets.get(callPage);
    if (!uploaded) {
      uploaded = new Set();
      uploadedSurfaceAssets.set(callPage, uploaded);
    }
    for (const [assetId, payload] of Object.entries(surfaceAssets)) {
      if (uploaded.has(assetId)) continue;
      await callPage('loadSurfaceAsset', assetId, payload.mimeType, payload.bytesBase64);
      uploaded.add(assetId);
    }
  }
  return {
    prepared,
    customSceneErrors,
    totalFrames: timeline.clips.reduce((end, clip) => Math.max(end, clip.endFrame), 1),
    async at(frameIndex: number, purpose: 'inspect' | 'export', callPage?: CallPage) {
      const evaluated = await this.evaluateAt(frameIndex, purpose, callPage);
      return {
        frame: evaluated.frame,
        html: await evaluated.renderHtml(),
        issues: evaluated.issues,
      };
    },
    async evaluateAt(frameIndex: number, purpose: 'inspect' | 'export', callPage?: CallPage) {
      signal.throwIfAborted();
      const knownSizes: Record<string, MediaSource> = Object.create(null);
      for (const asset of work.assets) {
        const known = videoDecoder.knownSize(asset.id);
        if (known) knownSizes[asset.id] = known;
      }
      const initial = evalFrame(
        mergeMediaSources(prepared, knownSizes),
        frameIndex,
        viewport,
        clicks,
        customScenes,
      );
      const frameImages: Record<string, Record<number, string>> = Object.assign(
        Object.create(null),
        images,
      );
      for (const layer of initial.layers) {
        if (layer.kind === 'custom_scene' && purpose === 'export') {
          const clip = prepared.clips.find((c) => c.id === layer.clipId);
          const scenePath = clip?.payload.kind === 'custom_scene' ? clip.payload.path : undefined;
          if (!scenePath || !(scenePath in customScenes)) {
            const detail = scenePath ? customSceneErrors[scenePath] : undefined;
            throw new Error(
              '自定义画面无法导出（' + layer.clipId + '）：' + (detail ?? '未找到已编译源码'),
            );
          }
        }
        if (!layer.media) continue;
        const { assetId, sourceFrame } = layer.media;
        if (frameImages[assetId]?.[sourceFrame]) continue;
        if (videoDecoder.has(assetId)) {
          const prevSize = videoDecoder.knownSize(assetId);
          const dataUrl = await videoDecoder.decodeFrame(
            assetId,
            sourceFrame,
            prepared.fps,
            purpose,
            signal,
            ffmpeg,
            callPage,
          );
          if (dataUrl) {
            frameImages[assetId] = { ...(frameImages[assetId] ?? {}), [sourceFrame]: dataUrl };
            const nextSize = videoDecoder.knownSize(assetId);
            if (
              nextSize &&
              (!prevSize ||
                prevSize.widthPx !== nextSize.widthPx ||
                prevSize.heightPx !== nextSize.heightPx)
            ) {
              knownSizes[assetId] = nextSize;
            }
          }
        }
      }
      // 像素已按真实帧号求值。独占页面只显示一帧，固定 SVG 内部命名空间的时间元数据，
      // 使相同图层生成完全相同的 HTML；质检仍取得真实帧号和刻度。
      const composed = composeFrame({
        prepared,
        frameIndex,
        viewport,
        mediaClicks: clicks,
        customScenes,
        mediaSizes: knownSizes,
        mediaFrames: frameImages,
        normalizeTimeMetadata: true,
      });
      const { frame, issues } = composed;
      // 质检可展示运行时的素材空态；成片不能把待解码提示当成已采用的镜头交付。
      if (purpose === 'export') {
        for (const layer of frame.layers) {
          if (layer.media && !frameImages[layer.media.assetId]?.[layer.media.sourceFrame])
            throw new Error('缺少可渲染的素材帧：' + layer.media.assetId);
        }
      }
      const surfaceImages: Record<string, string> = Object.create(null);
      return {
        frame,
        issues,
        async encodeSurface() {
          const surface = directCanvasSurface(frame);
          if (!surface || !callPage) return false;
          const compiled = customScenes[surface.path];
          if (!compiled) throw new Error('未找到已编译源码：' + surface.path);
          await uploadSurfaceAssets(callPage);
          const compositingPng = await callPage(
            'addSurfaceVideoFrame',
            frameIndex,
            surface,
            compiled,
          );
          if (compositingPng === undefined) return true;
          // 复用已求值的表面帧，保留合成器对画布透明像素和作品底板的原有处理。
          surfaceImages[surface.clipId] = compositingPng;
          return false;
        },
        async renderHtml() {
          let hasSurfaceImage = Object.keys(surfaceImages).length > 0;
          for (const layer of frame.layers) {
            if (!layer.surface || Object.hasOwn(surfaceImages, layer.clipId)) continue;
            const compiled = customScenes[layer.surface.path];
            if (!compiled) {
              if (purpose === 'export') throw new Error('未找到已编译源码：' + layer.surface.path);
              continue;
            }
            if (!callPage) {
              if (purpose === 'export') {
                throw new Error(
                  '离屏渲染页不可用，无法导出 Canvas 2D / Three.js 画面：' + layer.clipId,
                );
              }
              continue;
            }
            await uploadSurfaceAssets(callPage);
            surfaceImages[layer.clipId] = await callPage(
              'renderSurfaceFrame',
              layer.surface,
              compiled,
            );
            hasSurfaceImage = true;
          }
          if (!hasSurfaceImage) return composed.html;
          return composeFrame({
            prepared,
            frameIndex,
            viewport,
            mediaClicks: clicks,
            customScenes,
            mediaSizes: knownSizes,
            mediaFrames: frameImages,
            surfaceFrames: surfaceImages,
            normalizeTimeMetadata: true,
          }).html;
        },
      };
    },
  };
}

const SINGLE_INSPECT_MAX_EDGE = 960;
const CONTACT_SHEET_MAX_EDGE = 1280;

/** 缩放并压缩离屏抽检图或生成图缩略图以控制视觉模型上下文体积；非 Electron 单测环境保留原始位图。 */
export async function encodeInspectionImage(
  imageBytes: Uint8Array | Buffer,
  maxEdge: number,
  fallbackMime: 'image/png' | 'image/jpeg' = 'image/png',
): Promise<{ mimeType: 'image/png' | 'image/jpeg'; data: string }> {
  const buffer = Buffer.isBuffer(imageBytes)
    ? imageBytes
    : Buffer.from(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength);
  try {
    const electron = await import('electron');
    const nativeImage = electron.nativeImage;
    if (nativeImage && typeof nativeImage.createFromBuffer === 'function') {
      let image = nativeImage.createFromBuffer(buffer);
      if (!image.isEmpty()) {
        const { width, height } = image.getSize();
        const longest = Math.max(width, height);
        if (longest > maxEdge) {
          image =
            width >= height
              ? image.resize({ width: maxEdge, quality: 'good' })
              : image.resize({ height: maxEdge, quality: 'good' });
        }
        const jpeg = image.toJPEG(84);
        if (jpeg.length > 0) return { mimeType: 'image/jpeg', data: jpeg.toString('base64') };
      }
    }
  } catch {
    // 非 Electron 测试环境直接返回原始位图。
  }
  return { mimeType: fallbackMime, data: buffer.toString('base64') };
}

function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatTileTime(frameIndex: number, fps: WorkDocument['fps']): string {
  const rate = fps.denominator > 0 ? fps.numerator / fps.denominator : 30;
  const seconds = rate > 0 ? frameIndex / rate : 0;
  const mins = Math.floor(seconds / 60);
  const rem = seconds - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')} · #${frameIndex}`;
}

/** 将多帧截图拼成单张带独立顶部时间码栏的 SVG 网格图，画面区完全位于时间码栏下方避免遮挡任何帧像素。 */
export function buildContactSheetHtml(
  items: readonly { frameIndex: number; dataUrl: string; label?: string }[],
  viewport: FrameViewport,
): string {
  const { widthPx, heightPx } = viewport;
  const count = items.length;
  const cols = count <= 2 ? count : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const pad = 16;
  const gap = 12;
  const cellW = Math.floor((widthPx - pad * 2 - gap * (cols - 1)) / cols);
  const cellH = Math.floor((heightPx - pad * 2 - gap * (rows - 1)) / rows);
  const headerH = Math.max(28, Math.min(40, Math.round(cellH * 0.1)));
  const badgeFont = Math.max(14, Math.min(21, Math.round(headerH * 0.54)));
  const imageY = headerH + 2;
  const imageH = Math.max(1, cellH - headerH - 4);
  const tiles = items
    .map((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = pad + col * (cellW + gap);
      const y = pad + row * (cellH + gap);
      const label = escapeXmlText(item.label ?? `#${item.frameIndex}`);
      const headerMidY = Math.round(headerH / 2) + 1;
      return (
        `<g transform="translate(${x} ${y})">` +
        `<rect x="0" y="0" width="${cellW}" height="${cellH}" rx="10" fill="#111622" stroke="#2a3447" stroke-width="2"/>` +
        `<rect x="2" y="2" width="${cellW - 4}" height="${headerH - 2}" rx="8" fill="#0d1320"/>` +
        `<line x1="2" y1="${headerH}" x2="${cellW - 2}" y2="${headerH}" stroke="#263144" stroke-width="1"/>` +
        `<circle cx="14" cy="${headerMidY}" r="4" fill="#38bdf8"/>` +
        `<text x="26" y="${headerMidY}" dominant-baseline="central" text-anchor="start" fill="#f8fafc" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${badgeFont}" font-weight="700">${label}</text>` +
        `<image href="${item.dataUrl}" x="2" y="${imageY}" width="${cellW - 4}" height="${imageH}" preserveAspectRatio="xMidYMid meet"/>` +
        `</g>`
      );
    })
    .join('');
  return `<!doctype html><html><body style="margin:0;background:#090d16;overflow:hidden"><svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}"><rect width="${widthPx}" height="${heightPx}" fill="#090d16"/>${tiles}</svg></body></html>`;
}

/** 逐个抽取请求顺序中的真实画面，多帧自动拼成单张带帧号网格图，与排版检查一并返回。 */
export class OffscreenFrameInspector implements FrameInspectorPort {
  constructor(private readonly factory?: RasterizerFactory) {}
  async inspect(
    work: WorkDocument,
    input: VideoToolInput<'inspect_frames'>,
    signal: AbortSignal,
    workDirectory?: string,
    stagedSources?: ReadonlyMap<string, string>,
  ): Promise<VideoToolOutput<'inspect_frames'>> {
    const aspectRatio = input.aspectRatio ?? work.aspectRatio;
    const portrait = aspectRatio === '9:16';
    const viewport = {
      aspectRatio,
      widthPx: portrait ? 1080 : 1920,
      heightPx: portrait ? 1920 : 1080,
    };
    const hasArchivedVideo = work.assets.some(
      (asset) => asset.kind === 'video' && asset.location.kind === 'archived',
    );
    let preferredFfmpeg: string | undefined;
    if (hasArchivedVideo) {
      try {
        preferredFfmpeg = new AppConfigStore().read().ffmpegPath;
      } catch {
        preferredFfmpeg = undefined;
      }
    }
    const ffmpeg = hasArchivedVideo
      ? await findVerifiedFfmpeg(preferredFfmpeg, signal).catch(() => undefined)
      : undefined;
    const scenes = await prepareOffscreenFrames(
      work,
      viewport,
      signal,
      workDirectory,
      false,
      ffmpeg,
      stagedSources,
    );
    const missingSource = Object.entries(scenes.customSceneErrors)[0];
    if (missingSource)
      throw new Error(`自定义画面无法抽帧（${missingSource[0]}）：${missingSource[1]}`);
    return withRasterizer(
      viewport,
      signal,
      async (rasterizer) => {
        const captured: {
          frameIndex: number;
          png: Buffer;
          issues: VideoToolOutput<'inspect_frames'>['frames'][number]['issues'];
        }[] = [];
        for (const frameIndex of input.frameIndices) {
          const { html, issues } = await scenes.at(frameIndex, 'inspect', rasterizer.callPage);
          const png = await rasterizer.capture(html);
          captured.push({ frameIndex, png, issues });
        }
        if (captured.length === 1) {
          const only = captured[0];
          if (!only) return { frames: [] };
          const image = await encodeInspectionImage(only.png, SINGLE_INSPECT_MAX_EDGE);
          return {
            frames: [{ frameIndex: only.frameIndex, image, issues: only.issues }],
          };
        }
        // 多帧请求合并为单张带时间码与 `#帧号` 角标的网格拼图，避免返回多张大图导致模型上下文膨胀。
        const sheetHtml = buildContactSheetHtml(
          captured.map(({ frameIndex, png }) => ({
            frameIndex,
            label: formatTileTime(frameIndex, work.fps),
            dataUrl: 'data:image/png;base64,' + png.toString('base64'),
          })),
          viewport,
        );
        const sheetPng = await rasterizer.capture(sheetHtml);
        const contactSheet = await encodeInspectionImage(sheetPng, CONTACT_SHEET_MAX_EDGE);
        return {
          frames: captured.map(({ frameIndex, issues }) => ({ frameIndex, issues })),
          contactSheet,
        };
      },
      this.factory,
    );
  }

  /** 在隐藏离屏页中对 Canvas 2D / Three.js 源码做真实渲染冒烟（首帧与中点帧），及时拦截运行期错误。 */
  async smokeRenderSurface(
    surface: FrameSurface,
    compiledSource: string,
    work: WorkDocument,
    workDirectory: string,
    signal: AbortSignal,
  ) {
    const viewport: FrameViewport = {
      aspectRatio: surface.height > surface.width ? '9:16' : '16:9',
      widthPx: surface.width,
      heightPx: surface.height,
    };
    const assets: { id: string; mimeType: string; bytesBase64: string }[] = [];
    for (const asset of work.assets) {
      if (asset.kind !== 'image' && asset.kind !== 'model_3d') continue;
      if (asset.location.kind !== 'archived') continue;
      signal.throwIfAborted();
      const mime = mediaMime(asset.location.path);
      if (!mime) continue;
      try {
        const file = workPath(workDirectory, asset.location.path);
        const stat = statSync(file);
        if (!stat.isFile() || stat.nlink !== 1) continue;
        const bytes = await readFile(file, { signal });
        assets.push({ id: asset.id, mimeType: mime, bytesBase64: bytes.toString('base64') });
      } catch {
        // 单个无关素材读取失败不阻断独立自定义画面冒烟。
      }
    }
    await withRasterizer(
      viewport,
      signal,
      async (rasterizer) => {
        if (!rasterizer.callPage) return;
        for (const item of assets) {
          await rasterizer.callPage('loadSurfaceAsset', item.id, item.mimeType, item.bytesBase64);
        }
        const firstPng = await rasterizer.callPage(
          'renderSurfaceFrame',
          { ...surface, frameIndex: 0, localFrame: 0, progress: 0, timeSec: 0 },
          compiledSource,
        );
        if (!firstPng.startsWith('data:image/')) {
          throw new Error('自定义画面首帧试跑未返回有效图像');
        }
        const midPng = await rasterizer.callPage('renderSurfaceFrame', surface, compiledSource);
        if (!midPng.startsWith('data:image/')) {
          throw new Error('自定义画面中段帧试跑未返回有效图像');
        }
      },
      this.factory,
    );
  }
}
