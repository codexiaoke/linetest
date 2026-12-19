import { TICKS_PER_SECOND, type FrameIndex } from '@linetest/contracts';
import { extractInlineMediaRequests, resolveInlineMediaMarkup } from '../core/inline-media.js';
import type {
  Box,
  FrameElement,
  FrameLayer,
  FrameViewport,
  MediaClicks,
  PreparedClip,
  PreparedWorkScenes,
} from '../core/frame-types.js';
import {
  evaluateCustomScene,
  evaluateCustomSceneElements,
  type CustomSceneElementBox,
  type CustomSceneSources,
} from '../custom-scene/custom-scene.js';
import { evaluateHtmlCustomScene } from '../html-replica/html-scene.js';
import { clamp } from '../motion/math-sampling.js';
import type { ScenePackRegistry } from '../packs/scene-packs.js';
import { evaluatePrimitives } from '../primitives/index.js';
import { textPart } from '../primitives/parts.js';
import { evaluateSubtitle } from '../subtitles/subtitles.js';
import { evaluateEffects } from './effects.js';
import { clipLayout, evaluateMedia, frameTick } from './media.js';

/** 图层采样时刻可停在前镜末帧，输出帧号仍用于实际合成画面的测量和字幕审计。 */
export interface EvaluateLayerInput {
  readonly work: PreparedWorkScenes;
  readonly clip: PreparedClip;
  readonly frameIndex: FrameIndex;
  readonly outputFrameIndex: FrameIndex;
  readonly offsetTicks: number;
  readonly hidePointer?: boolean;
  readonly tick: number;
  readonly view: FrameViewport;
  readonly clicks: MediaClicks;
  readonly customScenes: CustomSceneSources;
  readonly subtitleOffset: number;
  readonly subtitleReserveRatio: number;
  readonly scenePacks: ScenePackRegistry;
}

/** 只有顺接窗口会让前镜越过出点。局部帧和秒数继续驱动循环动画，
 * 总帧数仍取片段原长，进度停在 1，防止已完成的插值继续外推。 */
interface CustomTiming {
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec: number;
}

function mapCustomChildElements(
  items: readonly CustomSceneElementBox[],
  box: Box,
  renameConflictClipId?: string,
): FrameElement[] {
  return items.map((item) => ({
    id:
      renameConflictClipId && item.id === renameConflictClipId
        ? `${renameConflictClipId}:content`
        : item.id,
    kind: 'custom_scene' as const,
    box: {
      x: box.x + item.box.x,
      y: box.y + item.box.y,
      width: item.box.width,
      height: item.box.height,
    },
    width: item.box.width,
    height: item.box.height,
    opacity: 1,
    ...(item.opaqueBackdrop ? { opaqueBackdrop: true } : {}),
    actions: [],
    parts: [],
  }));
}

/** 画布和透明 HTML 用片段 ID 标识外壳，子框同名时必须改名。仅显式空数组表示当前帧无前景。 */
function customSceneElements(
  layer: FrameLayer,
  reported: readonly CustomSceneElementBox[] | undefined,
  markup?: string,
): FrameElement[] {
  const { box, clipId } = layer;
  const separateShell = layer.surface !== undefined || layer.opaqueBackdrop === false;
  return [
    {
      id: clipId,
      kind: 'custom_scene',
      box,
      width: box.width,
      height: box.height,
      opacity: separateShell && reported?.length === 0 ? 0 : 1,
      actions: [],
      parts: markup === undefined ? [] : [{ kind: 'svg', markup, opacity: 1 }],
    },
    ...mapCustomChildElements(reported ?? [], box, separateShell ? clipId : undefined),
  ];
}

function populateSurfaceCustomScene(
  layer: FrameLayer,
  payload: Extract<PreparedClip['payload'], { kind: 'custom_scene' }>,
  runtime: 'canvas2d' | 'three',
  ctx: {
    readonly input: EvaluateLayerInput;
    readonly box: Box;
    readonly timing: CustomTiming;
  },
): void {
  const { input, box, timing } = ctx;
  const { work, clip, frameIndex, customScenes } = input;
  layer.surface = {
    clipId: clip.id,
    path: payload.path,
    runtime,
    frameIndex,
    ...timing,
    width: Math.max(1, Math.round(box.width)),
    height: Math.max(1, Math.round(box.height)),
    fps: work.fps,
    theme: work.theme,
    props: payload.props,
  };
  const compiled = Object.hasOwn(customScenes, payload.path)
    ? customScenes[payload.path]
    : undefined;
  const reportedElements =
    compiled !== undefined
      ? evaluateCustomSceneElements(
          compiled,
          {
            frameIndex,
            ...timing,
            width: box.width,
            height: box.height,
            fps: work.fps,
            theme: work.theme,
            props: payload.props,
          },
          runtime,
        )
      : undefined;
  layer.elements = customSceneElements(layer, reportedElements);
}

/** 字幕轨可排在画面之后，不能依赖已求值的图层。按合成顺序和本帧分屏计算实际胶囊。 */
function subtitleBands(input: EvaluateLayerInput, probing: boolean, opacity: number): Box[] {
  if (opacity <= 0) return [];
  const { work, view, outputFrameIndex: frameIndex } = input;
  const bands: Box[] = [];
  let bottomOffset = 0;
  const tick = frameTick(frameIndex, work.fps);
  for (const clip of work.clips) {
    if (clip.trackKind !== 'voice' && clip.trackKind !== 'cue') continue;
    const { startFrame, endFrame, range } = clip.timing;
    if (frameIndex < startFrame || frameIndex >= endFrame) continue;
    // 工作台请求测量时只投影目标片段，仍需发现探针。绑定快照后仅检查真实参与合成的轨道。
    if (!probing && view.overlayClipIds && !view.overlayClipIds.has(clip.id)) continue;
    const { box, transform } = clipLayout(clip, view);
    const [subtitle] = evaluateSubtitle({
      clip,
      tick: clamp(tick, range.startTick, range.endTick - 1),
      layer: box,
      view,
      bottomOffset,
      theme: work.theme,
    });
    if (!subtitle) continue;
    if (transform.opacity > 0) bands.push(subtitle.box);
    bottomOffset +=
      subtitle.height + (work.theme.subtitleStyle === 'pill' ? subtitle.height * 0.16 : 0);
  }
  return bands;
}

// 已拍摄素材使用中心时刻的离散源帧，避免负偏移总是取到上一帧造成双影。
function mediaTick(input: EvaluateLayerInput) {
  const { range } = input.clip.timing;
  return input.offsetTicks
    ? clamp(frameTick(input.frameIndex, input.work.fps), range.startTick, range.endTick - 1)
    : input.tick;
}

function attachLayerInlineMedia(
  layer: FrameLayer,
  markup: string,
  probe: FrameLayer['htmlProbe'],
  ctx: { readonly input: EvaluateLayerInput },
): void {
  const { work, clip } = ctx.input;
  const tick = mediaTick(ctx.input);
  const inlineMedia = extractInlineMediaRequests(markup, {
    localTick: Math.max(0, tick - clip.timing.range.startTick),
    defaultFps: work.fps,
    mediaSources: work.mediaSources,
  });
  if (inlineMedia.length > 0) layer.inlineMedia = inlineMedia;
  if (!probe) return;
  layer.htmlProbe = inlineMedia.length
    ? { ...probe, svg: resolveInlineMediaMarkup(probe.svg, inlineMedia, {}) }
    : probe;
}

function resolveClipHtmlLayout(work: PreparedWorkScenes, frameIndex: number, clipId: string) {
  const layouts = work.htmlLayouts?.frameIndex === frameIndex ? work.htmlLayouts.byClip : undefined;
  return layouts && Object.hasOwn(layouts, clipId) ? layouts[clipId] : undefined;
}

function populateMarkupCustomScene(
  layer: FrameLayer,
  payload: Extract<PreparedClip['payload'], { kind: 'custom_scene' }>,
  runtime: 'svg' | 'html',
  ctx: {
    readonly input: EvaluateLayerInput;
    readonly box: Box;
    readonly timing: CustomTiming;
  },
): void {
  const { input, box, timing } = ctx;
  const { work, clip, frameIndex, customScenes } = input;
  const compiled = Object.hasOwn(customScenes, payload.path)
    ? customScenes[payload.path]
    : undefined;
  if (compiled === undefined) {
    const font = Math.min(box.width, box.height) * 0.04;
    layer.elements = [
      {
        id: clip.id,
        kind: 'custom_scene',
        box,
        width: box.width,
        height: box.height,
        opacity: 1,
        actions: [],
        parts: [textPart('自定义画面待加载', { x: font, y: font }, font)],
      },
    ];
    return;
  }
  const context = {
    frameIndex,
    ...timing,
    width: box.width,
    height: box.height,
    fps: work.fps,
    theme: work.theme,
    props: payload.props,
    mediaSources: work.mediaSources,
  };
  const clipLayoutSnapshot = resolveClipHtmlLayout(work, input.outputFrameIndex, clip.id);
  const html =
    runtime === 'html'
      ? evaluateHtmlCustomScene(
          compiled,
          {
            ...context,
            clipId: clip.id,
            origin: box,
            subtitleBands: subtitleBands(input, clipLayoutSnapshot === undefined, layer.opacity),
            durationSec:
              (clip.timing.range.endTick - clip.timing.range.startTick) / TICKS_PER_SECOND,
          },
          clipLayoutSnapshot,
          input.hidePointer,
        )
      : undefined;
  if (html?.issues.length) layer.htmlIssues = html.issues;
  if (html?.opaqueBackdrop === false) layer.opaqueBackdrop = false;
  const evaluated = html ?? evaluateCustomScene(compiled, context);
  attachLayerInlineMedia(layer, evaluated.svg, html?.probe, { input });
  layer.elements = customSceneElements(layer, evaluated.elements, evaluated.svg);
}

function createEmptyLayer(
  clip: PreparedClip,
  box: Box,
  transform: ReturnType<typeof clipLayout>['transform'],
): FrameLayer {
  return {
    clipId: clip.id,
    trackId: clip.trackId,
    trackKind: clip.trackKind,
    kind: clip.payload.kind,
    box,
    rotationDegrees: transform.rotationDegrees,
    opacity: transform.opacity,
    blendMode: transform.blendMode,
    offsetX: 0,
    offsetY: 0,
    transitionScale: 1,
    wipe: 1,
    elements: [],
    effects: [],
  };
}

/** 图层时钟可延续，特效和内嵌素材仍按片段内的采样刻度求值。 */
export function evaluateLayer(input: EvaluateLayerInput): FrameLayer | undefined {
  const { work, clip, frameIndex, tick, view } = input;
  const { payload, trackKind } = clip;
  if (trackKind === 'audio') return;
  const { box, transform } = clipLayout(clip, view);
  const layer = createEmptyLayer(clip, box, transform);
  const totalFrames = Math.max(1, clip.timing.endFrame - clip.timing.startFrame);
  const localFrame = Math.max(0, frameIndex - clip.timing.startFrame);
  // 首末可见帧对应进度两端，单帧场景直接展示完整信息。
  // 帧号供数组下标和逐帧随机种子使用，只有秒数和进度插值，整帧仍沿用原有有理数换算。
  const offset = input.offsetTicks;
  const phaseFrame = Math.max(
    0,
    localFrame + (offset * work.fps.numerator) / (TICKS_PER_SECOND * work.fps.denominator),
  );
  const progress = totalFrames <= 1 ? 1 : clamp(phaseFrame / (totalFrames - 1));
  if (trackKind === 'voice' || trackKind === 'cue') {
    layer.elements = evaluateSubtitle({
      clip,
      tick,
      layer: box,
      view,
      bottomOffset: input.subtitleOffset,
      theme: work.theme,
    });
    if (!layer.elements.length) return;
  } else if (payload.kind === 'primitive_scene') {
    const phase = clamp(
      (tick - clip.timing.range.startTick) /
        (clip.timing.range.endTick - clip.timing.range.startTick),
    );
    layer.elements = evaluatePrimitives({
      objects: payload.objects,
      actions: payload.actions,
      tick,
      phase,
      progress,
      layer: box,
      viewport: view,
      theme: work.theme,
      subtitleReserveRatio: input.subtitleReserveRatio,
      pack: { registry: input.scenePacks, frame: localFrame },
    });
  } else if (payload.kind === 'media') {
    const media = evaluateMedia({
      work,
      clip,
      tick: mediaTick(input),
      box,
      transform,
      held: input.outputFrameIndex >= clip.timing.endFrame,
    });
    if (!media) return;
    layer.media = media;
  } else if (payload.kind === 'custom_scene') {
    const runtime = payload.runtime ?? 'svg';
    const timeSec =
      work.fps.numerator > 0 ? (phaseFrame * work.fps.denominator) / work.fps.numerator : 0;
    const timing: CustomTiming = { localFrame, totalFrames, progress, timeSec };
    if (runtime === 'canvas2d' || runtime === 'three') {
      populateSurfaceCustomScene(layer, payload, runtime, { input, box, timing });
    } else {
      populateMarkupCustomScene(layer, payload, runtime, { input, box, timing });
    }
  } else {
    return;
  }
  layer.effects = evaluateEffects(clip, layer, tick, input.clicks);
  return layer;
}
