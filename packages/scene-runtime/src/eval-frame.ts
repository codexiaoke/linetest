import { TICKS_PER_SECOND, type FrameIndex } from '@linetest/contracts';
import type {
  EvaluatedFrame,
  FrameLayer,
  FrameViewport,
  MediaClicks,
  PreparedClip,
  PreparedWorkScenes,
} from './frame-types.js';
import { evaluateEffects } from './effects.js';
import {
  evaluateCustomScene,
  evaluateCustomSceneElements,
  type CustomSceneSources,
} from './custom-scene.js';
import { evaluateHtmlCustomScene } from './html-scene.js';
import { clamp } from './math-sampling.js';
import { clipLayout, evaluateMedia, frameTick } from './media.js';
import { evaluatePrimitives } from './primitives/index.js';
import { textPart } from './primitives/parts.js';
import { evaluateSubtitle } from './subtitles.js';
import { DEFAULT_SCENE_PACK_REGISTRY, type ScenePackRegistry } from './scene-packs.js';
import { applyTransition, transitionAt } from './transitions.js';

function evaluateLayer(
  work: PreparedWorkScenes,
  clip: PreparedClip,
  frameIndex: FrameIndex,
  tick: number,
  view: FrameViewport,
  clicks: MediaClicks,
  customScenes: CustomSceneSources,
  subtitleOffset: number,
  subtitleReserveRatio: number,
  scenePacks: ScenePackRegistry,
): FrameLayer | undefined {
  const { payload, trackKind } = clip;
  if (trackKind === 'audio') return;
  const { box, transform } = clipLayout(clip, view);
  const layer: FrameLayer = {
    clipId: clip.id,
    trackId: clip.trackId,
    trackKind,
    kind: payload.kind,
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
  const totalFrames = Math.max(1, clip.timing.endFrame - clip.timing.startFrame);
  const localFrame = clamp(frameIndex - clip.timing.startFrame, 0, totalFrames - 1);
  // 首末可见帧对应进度两端，单帧场景直接展示完整信息。
  const progress = totalFrames <= 1 ? 1 : localFrame / (totalFrames - 1);
  if (trackKind === 'voice' || trackKind === 'cue') {
    layer.elements = evaluateSubtitle(clip, tick, box, view, subtitleOffset, work.theme);
    if (!layer.elements.length) return;
  } else if (payload.kind === 'primitive_scene') {
    const phase = clamp(
      (tick - clip.timing.range.startTick) /
        (clip.timing.range.endTick - clip.timing.range.startTick),
    );
    layer.elements = evaluatePrimitives(
      payload.objects,
      payload.actions,
      tick,
      phase,
      progress,
      box,
      view,
      work.theme,
      subtitleReserveRatio,
      { registry: scenePacks, frame: localFrame },
    );
  } else if (payload.kind === 'media') {
    const media = evaluateMedia(work, clip, tick, box, transform);
    if (!media) return;
    layer.media = media;
  } else if (payload.kind === 'custom_scene') {
    const runtime = payload.runtime ?? 'svg';
    const timeSec =
      work.fps.numerator > 0 ? (localFrame * work.fps.denominator) / work.fps.numerator : 0;
    if (runtime === 'canvas2d' || runtime === 'three') {
      layer.surface = {
        clipId: clip.id,
        path: payload.path,
        runtime,
        frameIndex,
        localFrame,
        totalFrames,
        progress,
        timeSec,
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
                localFrame,
                totalFrames,
                progress,
                timeSec,
                width: box.width,
                height: box.height,
                fps: work.fps,
                theme: work.theme,
                props: payload.props,
              },
              runtime,
            )
          : undefined;
      const hasMeasureElements = reportedElements !== undefined;
      layer.elements = [
        {
          id: clip.id,
          kind: 'custom_scene',
          box,
          width: box.width,
          height: box.height,
          // 自定义画面显式通过 measureElements 上报空列表时（如多阶段 dip 谷底仅剩稳定底板），
          // 将容器外壳置为 opacity=0，避免叠加轨误报全幅安全区越界或与字幕重叠。
          opacity: hasMeasureElements && reportedElements.length === 0 ? 0 : 1,
          actions: [],
          parts: [],
        },
        ...(reportedElements ?? []).map((item) => ({
          id: item.id === clip.id ? `${clip.id}:content` : item.id,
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
        })),
      ];
    } else {
      const compiled = Object.hasOwn(customScenes, payload.path)
        ? customScenes[payload.path]
        : undefined;
      if (compiled !== undefined) {
        const context = {
          frameIndex,
          localFrame,
          totalFrames,
          progress,
          timeSec,
          width: box.width,
          height: box.height,
          fps: work.fps,
          theme: work.theme,
          props: payload.props,
        };
        // HTML 的外壳由宿主在净化后生成，和 SVG 一样交给合成器，不生成画布直出的 surface。
        const layouts =
          work.htmlLayouts?.frameIndex === frameIndex ? work.htmlLayouts.byClip : undefined;
        const html =
          runtime === 'html'
            ? evaluateHtmlCustomScene(
                compiled,
                {
                  ...context,
                  clipId: clip.id,
                  durationSec:
                    (clip.timing.range.endTick - clip.timing.range.startTick) / TICKS_PER_SECOND,
                },
                layouts && Object.hasOwn(layouts, clip.id) ? layouts[clip.id] : undefined,
              )
            : undefined;
        if (html?.probe) layer.htmlProbe = html.probe;
        if (html?.issues.length) layer.htmlIssues = html.issues;
        const evaluated = html ?? evaluateCustomScene(compiled, context);
        layer.elements = [
          {
            id: clip.id,
            kind: 'custom_scene',
            box,
            width: box.width,
            height: box.height,
            opacity: 1,
            actions: [],
            parts: [{ kind: 'svg', markup: evaluated.svg, opacity: 1 }],
          },
          ...(evaluated.elements ?? []).map((item) => ({
            id: item.id,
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
          })),
        ];
      } else {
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
            parts: [textPart('自定义画面待加载', font, font, font)],
          },
        ];
      }
    }
  } else {
    return;
  }
  layer.effects = evaluateEffects(clip, layer, tick, clicks);
  return layer;
}

/** 以绝对帧号、固化快照、视口与点击表同步求值，无播放状态。
 * 动作参数按原语读取：step 的 to/index 是零基步骤，fill/highlight 可用 row、column 或 index 选格，
 * connect 使用 edgeId，图节点使用 nodeId，enqueue 用 itemId/index 选项并可用 operation: remove 出队。
 * count 在 from/to 之间取整，compare 在卡片中并列标题与正文，decompose 将组成部分向外展开。
 * 返回的文字、图形位置使用输出像素。非法帧号或视口尺寸抛出 RangeError。
 */
export function evalFrame(
  prepared: PreparedWorkScenes,
  frameIndex: FrameIndex,
  viewport: FrameViewport,
  mediaClicks: MediaClicks = {},
  customScenes: CustomSceneSources = {},
  scenePacks: ScenePackRegistry = DEFAULT_SCENE_PACK_REGISTRY,
): EvaluatedFrame {
  if (!Number.isSafeInteger(frameIndex) || frameIndex < 0)
    throw new RangeError('帧号必须是非负安全整数');
  if (![viewport.widthPx, viewport.heightPx].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new RangeError('视口尺寸必须是正整数像素');
  const tick = frameTick(frameIndex, prepared.fps);
  if (!Number.isSafeInteger(tick)) throw new RangeError('帧号超出安全刻度范围');
  const clips = new Map(prepared.clips.map((c) => [c.id, c]));
  const active = new Set(
    prepared.clips
      .filter((c) => frameIndex >= c.timing.startFrame && frameIndex < c.timing.endFrame)
      .map((c) => c.id),
  );
  const transitions = prepared.transitions.flatMap((spec) => {
    const from = clips.get(spec.fromClipId),
      to = clips.get(spec.toClipId);
    if (
      from &&
      to &&
      from.trackId === to.trackId &&
      to.timing.range.startTick >= from.timing.range.startTick &&
      to.timing.range.startTick < from.timing.range.endTick &&
      tick >= to.timing.range.startTick
    ) {
      const duration = spec.kind === 'cut' ? 0 : spec.durationTicks;
      if (tick >= Math.min(to.timing.range.startTick + duration, to.timing.range.endTick))
        active.delete(from.id);
    }
    const t = transitionAt(spec, from, to, tick);
    if (!t) return [];
    active.add(t.from.id);
    active.add(t.to.id);
    return [t];
  });
  const captions = prepared.clips.filter(
    ({ trackKind }) => trackKind === 'voice' || trackKind === 'cue',
  );
  const bilingual = captions.some(
    ({ payload }) =>
      payload.kind === 'narration' && Boolean(payload.text.trim() && payload.secondaryText?.trim()),
  );
  const hasCaption = captions.some(
    ({ payload, cues }) =>
      cues.length > 0 ||
      (payload.kind === 'narration' &&
        Boolean(payload.text.trim() || payload.secondaryText?.trim())),
  );
  const subtitleReserveRatio = hasCaption
    ? viewport.aspectRatio === '9:16'
      ? bilingual
        ? 0.075
        : 0.065
      : bilingual
        ? 0.12
        : 0.095
    : 0;
  const layers: FrameLayer[] = [];
  let subtitleOffset = 0;
  for (const clip of prepared.clips) {
    if (!active.has(clip.id) || (viewport.overlayClipIds && !viewport.overlayClipIds.has(clip.id)))
      continue;
    const sample = clamp(tick, clip.timing.range.startTick, clip.timing.range.endTick - 1);
    const layer = evaluateLayer(
      prepared,
      clip,
      frameIndex,
      sample,
      viewport,
      mediaClicks,
      customScenes,
      subtitleOffset,
      subtitleReserveRatio,
      scenePacks,
    );
    if (!layer) continue;
    if (layer.trackKind === 'cue' || layer.trackKind === 'voice') {
      const subtitle = layer.elements[0];
      if (subtitle)
        subtitleOffset +=
          subtitle.height + (prepared.theme.subtitleStyle === 'pill' ? subtitle.height * 0.16 : 0);
    }
    layers.push(layer);
  }
  // 同轨转场的来镜覆盖去镜，作品轨道按语义依次叠放，稳定排序保留同类轨的作者顺序。
  const order = { main: 0, overlay: 1, cue: 2, voice: 2, audio: 3 };
  layers.sort((a, b) => order[a.trackKind] - order[b.trackKind]);
  const dipOverlays: NonNullable<EvaluatedFrame['dipOverlays']> = [];
  for (const t of transitions) {
    const from = layers.find((l) => l.clipId === t.from.id),
      to = layers.find((l) => l.clipId === t.to.id);
    if (!from || !to) continue;
    if (layers.indexOf(to) < layers.indexOf(from)) {
      layers.splice(layers.indexOf(to), 1);
      layers.splice(layers.indexOf(from) + 1, 0, to);
    }
    const overlay = applyTransition(t, from, to, viewport);
    if (overlay) dipOverlays.push(overlay);
  }
  return {
    frameIndex,
    tick,
    viewport: { ...viewport },
    theme: prepared.theme,
    layers,
    ...(dipOverlays.length > 0 && { dipOverlays }),
  };
}
