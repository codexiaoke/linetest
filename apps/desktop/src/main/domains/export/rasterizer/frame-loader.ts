import type { HtmlLayout, WorkDocument } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  bindHtmlLayouts,
  composeFrame,
  evalFrame,
  inlineMediaImageKey,
  prepareWorkScenes,
  type EvaluatedFrame,
  type FrameViewport,
  type HtmlLayoutProbe,
  type MediaSource,
  type PreparedWorkScenes,
  type ShutterSample,
} from '@linetest/scene-runtime';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { cutFrameSources } from '../cut-export.js';
import type { ExportTimingRecorder } from '../export-timing.js';
import { cachedHtmlLayout } from '../html-layout-cache.js';
import type { OverlayExport } from '../overlay-export.js';
import {
  loadFrameAssets,
  loadInlineMatte,
  loadPortraitVideoSource,
  sourceFps,
  type FrameMediaTarget,
} from './frame-assets.js';
import {
  buildInlineSurfacePlan,
  createSurfaceUploader,
  directCanvasSurface,
  renderFallbackSurfaceImages,
  type SurfaceUploader,
} from './surface-plans.js';
import type { CallPage, InspectionIssues, PrepareOffscreenFramesOptions } from './types.js';

interface FrameEvaluatorState extends Awaited<ReturnType<typeof loadFrameAssets>> {
  readonly work: WorkDocument;
  readonly directory: string | undefined;
  readonly allowExternal: boolean;
  readonly viewport: FrameViewport;
  readonly signal: AbortSignal;
  readonly prepared: PreparedWorkScenes;
  readonly uploader: SurfaceUploader;
  readonly ffmpeg: VerifiedFfmpeg | undefined;
  readonly timing: ExportTimingRecorder | undefined;
  readonly overlay: OverlayExport | undefined;
}

type MeasureScene = (id: string, source: string, probe: HtmlLayoutProbe) => Promise<HtmlLayout>;

async function measureRequiredHtmlLayouts(
  state: FrameEvaluatorState,
  initial: EvaluatedFrame,
  mode: 'inspect' | 'export' | MeasureScene,
  callPage?: CallPage,
) {
  const entries = [];
  for (const layer of initial.layers) {
    const probe = layer.htmlProbe;
    if (!probe || (!probe.required && !probe.arrival && mode === 'export')) continue;
    const payload = state.prepared.clips.find((c) => c.id === layer.clipId)?.payload;
    if (payload?.kind !== 'custom_scene') continue;
    const source = state.customScenes[payload.path];
    if (source === undefined) continue;
    if (typeof mode === 'function') {
      entries.push([layer.clipId, await mode(layer.clipId, source, probe)] as const);
      continue;
    }
    const layout = await cachedHtmlLayout(
      { source, viewport: state.viewport, probe, signal: state.signal },
      async (item) => callPage?.('measureHtmlLayout', item),
      mode === 'inspect',
    );
    if (!layout && mode === 'export') throw new Error('无法测量复刻界面，请重试导出');
    entries.push([layer.clipId, layout] as const);
  }
  return entries;
}

// 同一帧多个元素或多个片段触发时只给一条建议，不进入导出流程。
function htmlScaleAdvice(
  entries: Awaited<ReturnType<typeof measureRequiredHtmlLayouts>>,
): InspectionIssues {
  const elementIds = entries.flatMap(([id, layout]) => (layout?.blurry3dScale ? [id] : []));
  if (!elementIds.length) return [];
  return [
    {
      kind: 'blurry_3d_scale',
      elementIds,
      message:
        '这一帧有元素在同一个 transform 里同时用了 3D 旋转和放大（scale 大于 1）。浏览器会先按原尺寸出图再拉大，字和图标会发糊。推近改用返回值 camera 的 zoom，要倾斜时加 camera.tilt；自己写变换时，放大写成外层的 CSS zoom，transform 里只留 perspective 和旋转。',
    },
  ];
}

function assertExportCustomScene(state: FrameEvaluatorState, clipId: string): void {
  const clip = state.prepared.clips.find((c) => c.id === clipId);
  const scenePath = clip?.payload.kind === 'custom_scene' ? clip.payload.path : undefined;
  if (scenePath && scenePath in state.customScenes) return;
  const detail = scenePath ? state.customSceneErrors[scenePath] : undefined;
  throw new Error(`自定义画面无法导出（${clipId}）：${detail ?? '未找到已编译源码'}`);
}

async function decodeVideoLayerFrame(
  state: FrameEvaluatorState,
  media: { assetId: string; sourceFrame: number; sourceTick: number },
  target: FrameMediaTarget,
): Promise<void> {
  const { assetId, sourceFrame } = media;
  if (target.frameImages[assetId]?.[sourceFrame] || !state.videoDecoder.has(assetId)) return;
  const dataUrl = await state.videoDecoder.decodeFrame({
    assetId,
    sourceFrame,
    sourceTick: media.sourceTick,
    fps: sourceFps(state.prepared, assetId),
    purpose: target.purpose,
    signal: state.signal,
    ffmpeg: state.ffmpeg,
    callPage: target.callPage,
  });
  if (!dataUrl) return;
  target.frameImages[assetId] = { ...(target.frameImages[assetId] ?? {}), [sourceFrame]: dataUrl };
  const nextSize = state.videoDecoder.knownSize(assetId);
  if (nextSize) target.knownSizes[assetId] = nextSize;
}

async function decodeFrameLayerMedia(
  state: FrameEvaluatorState,
  initial: EvaluatedFrame,
  target: FrameMediaTarget,
): Promise<void> {
  // 先固定抠像所需源帧，避免底图或其他图层先读到批量解码器的相邻帧。
  for (const layer of initial.layers) {
    for (const inline of layer.inlineMedia ?? []) {
      if (inline.matte) await loadPortraitVideoSource(state, inline, target);
    }
  }
  for (const layer of initial.layers) {
    if (state.overlay && layer.elements.some((element) => element.opaqueBackdrop)) {
      state.overlay.opaqueClipIds.add(layer.clipId);
    }
    if (layer.kind === 'custom_scene' && target.purpose === 'export') {
      assertExportCustomScene(state, layer.clipId);
    }
    if (layer.media) await decodeVideoLayerFrame(state, layer.media, target);
    for (const inline of layer.inlineMedia ?? []) {
      await decodeVideoLayerFrame(state, inline, target);
      if (inline.matte) await loadInlineMatte(state, inline, target);
    }
  }
}

function collectMissingMediaIssues(
  state: FrameEvaluatorState,
  frame: EvaluatedFrame,
  frameImages: Record<string, Record<number, string>>,
  purpose: 'inspect' | 'export',
): InspectionIssues {
  const extra: InspectionIssues = [];
  // 质检可展示运行时的素材空态；成片不能把待解码提示当成已采用的镜头交付。
  for (const layer of frame.layers) {
    const refs = [...(layer.media ? [layer.media] : []), ...(layer.inlineMedia ?? [])];
    for (const ref of refs) {
      const bucket = frameImages[inlineMediaImageKey(ref)];
      const still = 'token' in ref && state.images[ref.assetId];
      if (bucket?.[still ? 0 : ref.sourceFrame]) continue;
      const matte = 'matte' in ref && ref.matte;
      const detail = matte ? '缺少可渲染的人像抠像帧' : '缺少可渲染的素材帧';
      if (purpose === 'export') throw new Error(detail + '：' + ref.assetId);
      const clip = state.prepared.clips.find((item) => item.id === layer.clipId);
      extra.push({
        kind: 'media_decode_failed',
        elementIds: [layer.clipId],
        message: matte
          ? `素材「${ref.assetId}」人像抠像失败，已用透明占位，请检查源帧和离线模型`
          : `素材「${clip?.title || ref.assetId}」这一帧没能解码，画面是占位`,
      });
    }
  }
  return extra;
}

async function encodeDirectCanvasSurface(
  state: FrameEvaluatorState,
  frame: EvaluatedFrame,
  frameIndex: number,
  options: { callPage?: CallPage | undefined; surfaceImages: Record<string, string> },
): Promise<boolean> {
  const surface = directCanvasSurface(frame);
  if (!surface || !options.callPage) return false;
  const compiled = state.customScenes[surface.path];
  if (!compiled) throw new Error('未找到已编译源码：' + surface.path);
  await state.uploader.uploadAssets(options.callPage);
  const compositingPng = await options.callPage(
    'addSurfaceVideoFrame',
    frameIndex,
    surface,
    compiled,
  );
  if (compositingPng === undefined) return true;
  // 复用已求值的表面帧，保留合成器对画布透明像素和作品底板的原有处理。
  options.surfaceImages[surface.clipId] = compositingPng;
  return false;
}

function transitionIssue(clipId: string, frameIndex: number): InspectionIssues[number] {
  return {
    kind: 'transition_fallback',
    elementIds: [clipId],
    message: `片段「${clipId}」在转场延续阶段（第 ${frameIndex} 帧）执行失败，已回退到末帧，请检查 localFrame 超出原时长时的画面代码`,
  };
}

interface FrameRequest {
  purpose: 'inspect' | 'export';
  callPage: CallPage | undefined;
  sample: ShutterSample | undefined;
}

async function evaluatePreparedFrame(
  state: FrameEvaluatorState,
  frameIndex: number,
  { purpose, callPage, sample }: FrameRequest,
) {
  state.signal.throwIfAborted();
  const knownSizes: Record<string, MediaSource> = Object.create(null);
  const initial = evalFrame(
    state.prepared,
    frameIndex,
    state.viewport,
    state.clicks,
    state.customScenes,
    undefined,
    sample,
  );
  // 首次纯求值只发现需要准备的界面。正式合成只读快照，不接触 DOM。
  const entries = await measureRequiredHtmlLayouts(state, initial, purpose, callPage);
  const ready = bindHtmlLayouts(state.prepared, frameIndex, entries);
  const frameImages: Record<string, Record<number, string>> = Object.assign(
    Object.create(null),
    state.images,
  );
  await decodeFrameLayerMedia(state, initial, { purpose, callPage, frameImages, knownSizes });

  // 像素已按真实帧号求值。独占页面只显示一帧，固定 SVG 内部命名空间的时间元数据。
  const composed = composeFrame({
    prepared: ready,
    frameIndex,
    viewport: state.viewport,
    mediaClicks: state.clicks,
    customScenes: state.customScenes,
    mediaSizes: knownSizes,
    mediaFrames: frameImages,
    normalizeTimeMetadata: true,
    sample,
  });
  const { frame } = composed;
  const issues: InspectionIssues = [
    ...composed.issues,
    ...(purpose === 'inspect' ? htmlScaleAdvice(entries) : []),
    ...collectMissingMediaIssues(state, frame, frameImages, purpose),
  ];
  const surfaceImages: Record<string, string> = Object.create(null);
  const onTransitionFallback = (clipId: string) => issues.push(transitionIssue(clipId, frameIndex));
  for (const layer of frame.layers)
    if (layer.transitionFallback) onTransitionFallback(layer.clipId);
  const surfaceCtx = {
    onTransitionFallback,
    customScenes: state.customScenes,
    uploader: state.uploader,
    timing: state.timing,
    purpose,
    callPage,
  };
  return {
    frame,
    issues,
    encodeSurface: () =>
      encodeDirectCanvasSurface(state, frame, frameIndex, { callPage, surfaceImages }),
    renderInlinePlan: () => buildInlineSurfacePlan(frame, composed.html, surfaceCtx),
    async renderHtml() {
      const hasSurfaceImage = await renderFallbackSurfaceImages(frame, surfaceImages, surfaceCtx);
      if (!hasSurfaceImage) return composed.html;
      const buildFinalHtml = () =>
        composeFrame({
          prepared: ready,
          frameIndex,
          viewport: state.viewport,
          mediaClicks: state.clicks,
          customScenes: state.customScenes,
          mediaSizes: knownSizes,
          mediaFrames: frameImages,
          surfaceFrames: surfaceImages,
          normalizeTimeMetadata: true,
          sample,
        }).html;
      return state.timing
        ? state.timing.measure('composeHtmlMs', buildFinalHtml)
        : buildFinalHtml();
    },
  };
}

/** 质检与导出共享一次准备结果。导出者传入预设帧率的作品投影，所有片段和锚点一同换算。 */
export async function prepareOffscreenFrames(
  work: WorkDocument,
  viewport: FrameViewport,
  signal: AbortSignal,
  options: PrepareOffscreenFramesOptions = {},
) {
  signal.throwIfAborted();
  const { directory, allowExternal = false, ffmpeg, stagedSources, timing, overlay, cut } = options;
  const timeline = overlay?.timeline ?? resolveTimeline(work);
  const sources = overlay?.sources ?? work;
  const loaded = await loadFrameAssets({
    work: cut ? cutFrameSources(sources, timeline, cut) : sources,
    directory,
    signal,
    allowExternal,
    stagedSources,
  });
  // 解码只补充像素尺寸，源时钟必须在首次求值前固定，否则倒放和循环会因跳帧顺序改变请求。
  const mediaSources = await loaded.videoDecoder.prepareSources(viewport, signal, ffmpeg);
  const prepared = await prepareWorkScenes(work, timeline, { mediaSources });
  const state: FrameEvaluatorState = {
    work,
    directory,
    allowExternal,
    viewport,
    signal,
    prepared,
    ...loaded,
    uploader: createSurfaceUploader(loaded.surfaceAssets),
    ffmpeg,
    timing,
    overlay,
  };
  return {
    prepared,
    customSceneErrors: loaded.customSceneErrors,
    totalFrames: timeline.clips.reduce((end, clip) => Math.max(end, clip.endFrame), 1),
    // 体检只求值指定 HTML 图层和字幕，复用同一份编译稿、媒体时钟与布局绑定，不再解码或截图。
    async inspectHtmlAt(frameIndex: number, measure: MeasureScene) {
      const evaluate = (scene: PreparedWorkScenes) =>
        evalFrame(scene, frameIndex, viewport, state.clicks, state.customScenes);
      const entries = await measureRequiredHtmlLayouts(state, evaluate(prepared), measure);
      return entries.length ? evaluate(bindHtmlLayouts(prepared, frameIndex, entries)).layers : [];
    },
    async at(frameIndex: number, purpose: 'inspect' | 'export', callPage?: CallPage) {
      const evaluated = await this.evaluateAt(frameIndex, purpose, callPage);
      return {
        frame: evaluated.frame,
        html: await evaluated.renderHtml(),
        issues: evaluated.issues,
      };
    },
    evaluateAt(
      frameIndex: number,
      purpose: 'inspect' | 'export',
      callPage?: CallPage,
      sample?: ShutterSample,
    ) {
      return evaluatePreparedFrame(state, frameIndex, { purpose, callPage, sample });
    },
  };
}
