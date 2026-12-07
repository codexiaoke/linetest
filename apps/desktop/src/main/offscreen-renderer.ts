import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VideoToolInput, VideoToolOutput, WorkDocument } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  evalFrame,
  inspectFrameLayout,
  prepareWorkScenes,
  renderFrameToHtml,
  type CustomSceneSources,
  type FrameViewport,
  type MediaClicks,
  type MediaFrameImages,
  type MediaSource,
} from '@linetest/scene-runtime';
import type { OffscreenControls } from '../offscreen/protocol.js';
import { mediaMime, readAssetBytes } from './asset-ingest.js';
import { captureEventsForPath } from './capture-events.js';
import { workPath } from './acp-policy.js';
import { loadCompiledCustomScene } from './custom-scene-compiler.js';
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
  const { app, BrowserWindow } = await import('electron');
  signal.throwIfAborted();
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
    },
  });
  windows.add(window);
  window.once('closed', () => windows.delete(window));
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
  const callPage: CallPage = async (method, ...args) => {
    await ready;
    signal.throwIfAborted();
    return window.webContents.executeJavaScript(
      'window.__linetestOffscreen.' + method + '(...' + JSON.stringify(args) + ')',
    );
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
) {
  const images: Record<string, MediaFrameImages[string]> = Object.create(null);
  const clicks: Record<string, MediaClicks[string]> = Object.create(null);
  const videoDecoder = new OffscreenVideoDecoder();
  const customScenes: Record<string, string> = Object.create(null);
  const customSceneErrors: Record<string, string> = Object.create(null);
  if (!directory) return { clicks, images, videoDecoder, customScenes, customSceneErrors };
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (payload?.kind === 'custom_scene' && !(payload.path in customScenes)) {
        try {
          customScenes[payload.path] = loadCompiledCustomScene(directory, payload.path);
        } catch (error) {
          customSceneErrors[payload.path] = error instanceof Error ? error.message : String(error);
        }
      }
    }
  }
  const activeAssets = new Set(
    work.tracks.flatMap((track) =>
      track.clips.flatMap((clip) => {
        const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
        return payload?.kind === 'media' ? [payload.assetId] : [];
      }),
    ),
  );
  for (const asset of work.assets) {
    if (!activeAssets.has(asset.id)) continue;
    signal.throwIfAborted();
    const path =
      asset.location.kind === 'external'
        ? relative(directory, asset.location.path).split(sep).join('/')
        : asset.location.path;
    // 导出可读取创作者登记的图片与视频；ACP 只读取作品内独立文件，旁车点击轨迹永不外查。
    const outside = isAbsolute(path) || path === '..' || path.startsWith('../');
    if (outside && !allowExternal) continue;
    const mime = mediaMime(path);
    if (asset.kind === 'image' && mime?.startsWith('image/')) {
      let bytes: Buffer;
      if (allowExternal && asset.location.kind === 'external') {
        bytes = (await readAssetBytes(directory, asset, signal)).bytes;
      } else {
        const file = workPath(directory, path);
        const stat = statSync(file);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('图片必须是作品内的独立文件');
        bytes = await readFile(file, { signal });
      }
      images[asset.id] = { 0: 'data:' + mime + ';base64,' + bytes.toString('base64') };
    } else if (asset.kind === 'video') {
      await videoDecoder.register(asset, directory, allowExternal, signal);
    }
    if (outside || !path.startsWith('assets/captures/')) continue;
    clicks[asset.id] = (await captureEventsForPath(directory, path, { signal })).clicks;
  }
  return { clicks, images, videoDecoder, customScenes, customSceneErrors };
}

/** 质检与导出共享一次准备结果。导出者传入预设帧率的作品投影，所有片段和锚点一同换算。 */
export async function prepareOffscreenFrames(
  work: WorkDocument,
  viewport: FrameViewport,
  signal: AbortSignal,
  directory?: string,
  allowExternal = false,
  ffmpeg?: VerifiedFfmpeg,
) {
  signal.throwIfAborted();
  const timeline = resolveTimeline(work);
  const { images, clicks, videoDecoder, customScenes, customSceneErrors } = await loadFrameAssets(
    work,
    directory,
    signal,
    allowExternal,
  );
  const prepared = await prepareWorkScenes(work, timeline);
  return {
    prepared,
    customSceneErrors,
    totalFrames: timeline.clips.reduce((end, clip) => Math.max(end, clip.endFrame), 1),
    async at(frameIndex: number, purpose: 'inspect' | 'export', callPage?: CallPage) {
      signal.throwIfAborted();
      let currentPrepared = prepared;
      const knownSources: Record<string, MediaSource> = Object.assign(
        Object.create(null),
        prepared.mediaSources,
      );
      let hasDynamicSizes = false;
      for (const asset of work.assets) {
        const known = videoDecoder.knownSize(asset.id);
        if (known) {
          knownSources[asset.id] = known;
          hasDynamicSizes = true;
        }
      }
      if (hasDynamicSizes) currentPrepared = { ...prepared, mediaSources: knownSources };
      const initial = evalFrame(currentPrepared, frameIndex, viewport, clicks, customScenes);
      const frameImages: Record<string, Record<number, string>> = Object.assign(
        Object.create(null),
        images,
      );
      let decodedNewSize = false;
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
              knownSources[assetId] = nextSize;
              decodedNewSize = true;
            }
          }
        }
      }
      const frame = decodedNewSize
        ? evalFrame(
            { ...prepared, mediaSources: knownSources },
            frameIndex,
            viewport,
            clicks,
            customScenes as CustomSceneSources,
          )
        : initial;
      // 质检可展示运行时的素材空态；成片不能把待解码提示当成已采用的镜头交付。
      if (purpose === 'export') {
        for (const layer of frame.layers) {
          if (layer.media && !frameImages[layer.media.assetId]?.[layer.media.sourceFrame])
            throw new Error('缺少可渲染的素材帧：' + layer.media.assetId);
        }
      }
      // 像素已按真实帧号求值。独占页面只显示一帧，固定 SVG 内部命名空间的时间元数据，
      // 使相同图层生成完全相同的 HTML；质检仍取得真实帧号和刻度。
      const html = renderFrameToHtml({ ...frame, frameIndex: 0, tick: 0 }, frameImages);
      return { frame, html };
    },
  };
}

/** 逐个抽取请求顺序中的真实 PNG，与同一次求值的排版检查一并返回。 */
export class OffscreenFrameInspector implements FrameInspectorPort {
  constructor(private readonly factory?: RasterizerFactory) {}
  async inspect(
    work: WorkDocument,
    input: VideoToolInput<'inspect_frames'>,
    signal: AbortSignal,
    workDirectory?: string,
  ) {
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
    const ffmpeg = hasArchivedVideo
      ? await findVerifiedFfmpeg(undefined, signal).catch(() => undefined)
      : undefined;
    const scenes = await prepareOffscreenFrames(
      work,
      viewport,
      signal,
      workDirectory,
      false,
      ffmpeg,
    );
    return withRasterizer(
      viewport,
      signal,
      async (rasterizer) => {
        const frames: VideoToolOutput<'inspect_frames'>['frames'] = [];
        for (const frameIndex of input.frameIndices) {
          const { frame, html } = await scenes.at(frameIndex, 'inspect', rasterizer.callPage);
          const issues = inspectFrameLayout(frame);
          const png = await rasterizer.capture(html);
          frames.push({
            frameIndex,
            image: { mimeType: 'image/png', data: png.toString('base64') },
            issues,
          });
        }
        return { frames };
      },
      this.factory,
    );
  }
}
