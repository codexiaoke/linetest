import type { HtmlLayout } from '@linetest/contracts';
import {
  bindHtmlLayouts,
  composeFrame,
  evalFrame,
  inspectFrameLayout,
  renderFrameToHtml,
  type CustomSceneSources,
  type EvaluatedFrame,
  type FrameViewport,
  type LayoutIssue,
  type MediaClicks,
  type MediaFrameImages,
  type MediaSource,
  type PreparedWorkScenes,
  type ProjectedWork,
  type SurfaceFrameImages,
} from '@linetest/scene-runtime';

export interface RenderedSceneFrame {
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  evaluated: EvaluatedFrame;
  svg: string;
  issues: LayoutIssue[];
}

export type FrameEvalResult = RenderedSceneFrame | { error: unknown };

/** 补充尚未测出实际像素尺寸、但登记了时长的媒体源占位尺寸，用于首轮求值定位源帧。 */
export function withFallbackMediaSources(
  scene: PreparedWorkScenes | null | undefined,
  assets: ProjectedWork['assets'],
  viewport: FrameViewport,
): PreparedWorkScenes | undefined {
  if (!scene) return undefined;
  const mediaSources: Record<string, MediaSource> = Object.assign(
    Object.create(null),
    scene.mediaSources,
  );
  for (const asset of assets) {
    if (asset.durationTicks !== undefined && !mediaSources[asset.id]) {
      mediaSources[asset.id] = {
        widthPx: viewport.widthPx,
        heightPx: viewport.heightPx,
        durationTicks: asset.durationTicks,
      };
    }
  }
  return { ...scene, mediaSources };
}

/** 筛出当前场景实际引用的媒体素材列表。 */
export function collectActiveMediaAssets(
  scene: PreparedWorkScenes | null | undefined,
  assets: ProjectedWork['assets'],
) {
  const active = new Set(
    scene?.clips.flatMap(({ payload }) => (payload.kind === 'media' ? [payload.assetId] : [])),
  );
  return assets.filter((asset) => active.has(asset.id));
}

/** 收集并排序当前场景引用的自定义画面路径。 */
export function collectCustomScenePaths(scene: PreparedWorkScenes | null | undefined): string[] {
  const paths = new Set<string>();
  for (const clip of scene?.clips ?? []) {
    if (clip.payload.kind === 'custom_scene') paths.add(clip.payload.path);
  }
  return [...paths].sort();
}

/** 执行首轮纯帧求值，用于确定需要解码的媒体源帧、自定义画布和 HTML 探针。 */
export function evaluateInitialFrame({
  prepared,
  customScenesPending,
  frame,
  viewport,
  clicks,
  customScenes,
}: {
  prepared: PreparedWorkScenes | undefined;
  customScenesPending: boolean;
  frame: number;
  viewport: FrameViewport;
  clicks: MediaClicks;
  customScenes: CustomSceneSources;
}): { evaluated: EvaluatedFrame } | { error: unknown } | undefined {
  if (!prepared || customScenesPending) return undefined;
  try {
    return { evaluated: evalFrame(prepared, frame, viewport, clicks, customScenes) };
  } catch (error) {
    return { error };
  }
}

/** 合并 HTML 测量布局、解码媒体帧与自定义画布，输出最终 HTML 与排版检查结果。 */
export function composeRenderedFrame({
  canvas,
  prepared,
  initial,
  frame,
  viewport,
  clicks,
  customScenes,
  layouts,
  mediaSizes,
  mediaFrames,
  surfaceFrames,
}: {
  prepared: PreparedWorkScenes | undefined;
  initial: { evaluated: EvaluatedFrame } | { error: unknown } | undefined;
  frame: number;
  viewport: FrameViewport;
  clicks: MediaClicks;
  customScenes: CustomSceneSources;
  layouts: readonly (readonly [string, HtmlLayout | null])[] | undefined;
  mediaSizes: Record<string, MediaSource>;
  canvas: HTMLCanvasElement | OffscreenCanvas | undefined;
  mediaFrames: MediaFrameImages;
  surfaceFrames: SurfaceFrameImages;
}): FrameEvalResult | undefined {
  if (!initial) return undefined;
  if ('error' in initial) return initial;
  if (!prepared) return undefined;
  try {
    const evaluated = initial.evaluated;
    if (canvas) return { evaluated, canvas, svg: '', issues: inspectFrameLayout(evaluated) };
    const hasHtml = evaluated.layers.some((layer) => layer.htmlProbe);
    // 无需补充几何、内嵌 lt-asset:// 媒体或素材尺寸时直接复用纯帧，避免再执行一遍作者代码和 HTML 净化。
    // 与导出一样只归零 SVG 命名空间的时间，静止讲解段不再逐帧导航，引用仍用真实帧号。
    const needsMedia = evaluated.layers.some(
      (layer) => layer.media || layer.surface || Boolean(layer.inlineMedia?.length),
    );
    if (hasHtml && !layouts && !needsMedia) {
      return {
        evaluated,
        svg: renderFrameToHtml({ ...evaluated, frameIndex: 0, tick: 0 }),
        issues: inspectFrameLayout(evaluated),
      };
    }
    const composed = composeFrame({
      prepared: layouts ? bindHtmlLayouts(prepared, frame, layouts) : prepared,
      frameIndex: frame,
      viewport,
      mediaClicks: clicks,
      customScenes,
      mediaSizes,
      mediaFrames,
      surfaceFrames,
      // 与离屏抓帧一致，仅固定内部命名空间。静止画面不应因播放头移动而重载文档。
      normalizeTimeMetadata: true,
    });
    return {
      evaluated: composed.frame,
      svg: composed.html,
      issues: composed.issues,
    };
  } catch (error) {
    return { error };
  }
}
