import type { EvaluatedFrame, FrameViewport } from '@linetest/scene-runtime';
import type { SurfaceSlotDescriptor } from '../export-bridge.js';
import type { ExportTimingRecorder } from '../export-timing.js';
import type { CallPage } from './types.js';

export interface SurfaceUploader {
  uploadAssets(callPage: CallPage): Promise<void>;
  uploadCompiledScene(callPage: CallPage, path: string, compiled: string): Promise<void>;
}

/** 离屏页维度去重上传图片/模型与编译后表面源码，避免逐帧跨进程重复传输大对象。 */
export function createSurfaceUploader(
  surfaceAssets: Record<string, { mimeType: string; bytesBase64: string }>,
): SurfaceUploader {
  const uploadedAssets = new WeakMap<CallPage, Set<string>>();
  const uploadedScenes = new WeakMap<CallPage, Set<string>>();
  return {
    async uploadAssets(callPage) {
      let uploaded = uploadedAssets.get(callPage);
      if (!uploaded) {
        uploaded = new Set();
        uploadedAssets.set(callPage, uploaded);
      }
      for (const [assetId, payload] of Object.entries(surfaceAssets)) {
        if (uploaded.has(assetId)) continue;
        await callPage('loadSurfaceAsset', assetId, payload.mimeType, payload.bytesBase64);
        uploaded.add(assetId);
      }
    },
    async uploadCompiledScene(callPage, path, compiled) {
      let uploaded = uploadedScenes.get(callPage);
      if (!uploaded) {
        uploaded = new Set();
        uploadedScenes.set(callPage, uploaded);
      }
      if (uploaded.has(path)) return;
      await callPage('loadCompiledScene', path, compiled);
      uploaded.add(path);
    },
  };
}

function isUnmodifiedCustomLayer(layer: EvaluatedFrame['layers'][number]): boolean {
  if (layer.kind !== 'custom_scene' || layer.media || layer.effects.length) return false;
  if (layer.transitionId || layer.precedingTransitionIds?.length || layer.wipeRect) return false;
  // 求值器为表面保留一个空的可选取元素；只有真正绘制的元素才需要 DOM 合成。
  if (layer.elements.some((element) => element.kind !== 'custom_scene' || element.parts.length)) {
    return false;
  }
  return layer.wipe === 1 && layer.transitionScale === 1;
}

function isFullscreenSurfaceBox(
  layer: EvaluatedFrame['layers'][number],
  { widthPx, heightPx }: FrameViewport,
): boolean {
  const { box, surface } = layer;
  if (!surface) return false;
  const identityTransform =
    layer.offsetX === 0 &&
    layer.offsetY === 0 &&
    layer.rotationDegrees === 0 &&
    layer.opacity === 1 &&
    layer.blendMode === 'normal';
  return (
    identityTransform &&
    box.x === 0 &&
    box.y === 0 &&
    box.width === widthPx &&
    box.height === heightPx &&
    surface.width === widthPx &&
    surface.height === heightPx
  );
}

/** 仅当整帧只有一个全幅、无特效无转场的表面层时，允许 WebCodecs 走画布直出路径。 */
export function directCanvasSurface(frame: EvaluatedFrame) {
  const [layer] = frame.layers;
  if (frame.layers.length !== 1 || frame.dipOverlays?.length || !layer?.surface) return undefined;
  return isUnmodifiedCustomLayer(layer) && isFullscreenSurfaceBox(layer, frame.viewport)
    ? layer.surface
    : undefined;
}

export interface SurfaceRenderContext {
  readonly customScenes: Record<string, string>;
  readonly uploader: SurfaceUploader;
  readonly timing: ExportTimingRecorder | undefined;
  readonly onTransitionFallback: (clipId: string) => void;
  readonly purpose: 'inspect' | 'export';
  readonly callPage: CallPage | undefined;
}

/**
 * 构造离屏页就地挂载表面画布的渲染计划：
 * 若本帧全部自定义表面层不含依赖 `<use>` 克隆的隐私模糊特效且槽位唯一，
 * 则复用首轮 `composed.html` 并由离屏页就地绘制 `<canvas>`，免去逐帧 PNG 往返。
 */
export async function buildInlineSurfacePlan(
  frame: EvaluatedFrame,
  composedHtml: string,
  ctx: SurfaceRenderContext,
): Promise<{ html: string; surfaces: SurfaceSlotDescriptor[] } | undefined> {
  const surfaces: SurfaceSlotDescriptor[] = [];
  const seenClipIds = new Set<string>();
  for (const layer of frame.layers) {
    const surface = layer.surface;
    if (!surface) continue;
    // SVG <use> 引用包含 <foreignObject><canvas> 时 Chromium 可能无法克隆位图，退回 dataURL 路径。
    if (layer.effects.some((e) => e.kind === 'privacy' && e.mode === 'blur')) return undefined;
    if (layer.box.width <= 0 || layer.box.height <= 0 || seenClipIds.has(layer.clipId)) {
      return undefined;
    }
    const compiled = ctx.customScenes[surface.path];
    if (!compiled) {
      if (ctx.purpose === 'export') throw new Error('未找到已编译源码：' + surface.path);
      return undefined;
    }
    if (!ctx.callPage) {
      if (ctx.purpose === 'export') {
        throw new Error('离屏渲染页不可用，无法导出 Canvas 2D / Three.js 画面：' + layer.clipId);
      }
      return undefined;
    }
    seenClipIds.add(layer.clipId);
    await ctx.uploader.uploadAssets(ctx.callPage);
    await ctx.uploader.uploadCompiledScene(ctx.callPage, surface.path, compiled);
    surfaces.push({ clipId: layer.clipId, box: layer.box, surface });
  }
  return { html: composedHtml, surfaces };
}

/** 回退路径：逐表面在离屏页渲染 PNG dataURL 并注入二次合成。 */
export async function renderFallbackSurfaceImages(
  frame: EvaluatedFrame,
  surfaceImages: Record<string, string>,
  ctx: SurfaceRenderContext,
): Promise<boolean> {
  let hasSurfaceImage = Object.keys(surfaceImages).length > 0;
  for (const layer of frame.layers) {
    const surface = layer.surface;
    if (!surface || Object.hasOwn(surfaceImages, layer.clipId)) continue;
    const compiled = ctx.customScenes[surface.path];
    if (!compiled) {
      if (ctx.purpose === 'export') throw new Error('未找到已编译源码：' + surface.path);
      continue;
    }
    if (!ctx.callPage) {
      if (ctx.purpose === 'export') {
        throw new Error('离屏渲染页不可用，无法导出 Canvas 2D / Three.js 画面：' + layer.clipId);
      }
      continue;
    }
    await ctx.uploader.uploadAssets(ctx.callPage);
    const callPage = ctx.callPage;
    if (ctx.purpose === 'inspect' && surface.localFrame >= surface.totalFrames) {
      const result = await callPage('inspectTransitionSurface', surface, compiled);
      surfaceImages[layer.clipId] = result.image;
      if (result.fallback) ctx.onTransitionFallback(layer.clipId);
      hasSurfaceImage = true;
      continue;
    }
    surfaceImages[layer.clipId] = ctx.timing
      ? await ctx.timing.measure('surfaceRenderMs', () =>
          callPage('renderSurfaceFrame', surface, compiled),
        )
      : await callPage('renderSurfaceFrame', surface, compiled);
    hasSurfaceImage = true;
  }
  return hasSurfaceImage;
}
