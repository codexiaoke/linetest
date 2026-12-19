import type { FrameIndex, Tick } from '@linetest/contracts';
import type {
  EvaluatedFrame,
  FrameLayer,
  FrameViewport,
  MediaClicks,
  PreparedWorkScenes,
} from '../core/frame-types.js';
import type { CustomSceneSources } from '../custom-scene/custom-scene.js';
import { computeSubtitleOccupiedBounds } from '../subtitles/bounds.js';
import { clamp } from '../motion/math-sampling.js';
import { DEFAULT_SCENE_PACK_REGISTRY, type ScenePackRegistry } from '../packs/scene-packs.js';
import { evaluateLayer, type EvaluateLayerInput } from './eval-layer.js';
import { frameTick } from './media.js';
import {
  exposeTransition,
  applyTransition,
  transitionAt,
  type TransitionFrame,
} from './transitions.js';

function resolveActiveTransitions(
  prepared: PreparedWorkScenes,
  active: Set<string>,
  tick: number,
  center: number,
): TransitionFrame[] {
  const clips = new Map(prepared.clips.map((c) => [c.id, c]));
  const retired = new Set<string>();
  const transitions: TransitionFrame[] = [];
  for (const spec of prepared.transitions) {
    const from = clips.get(spec.fromClipId);
    const to = clips.get(spec.toClipId);
    if (!from || !to || from.trackId !== to.trackId) continue;
    const start = to.timing.range.startTick;
    if (center < start || start < from.timing.range.startTick || start > from.timing.range.endTick)
      continue;
    const frame = transitionAt(spec, from, to, { tick: Math.max(start, tick), fps: prepared.fps });
    if (frame) transitions.push(frame);
    else retired.add(from.id);
  }
  // 同一层先入后出。窗口同起点时按前镜起点和转场 ID 排序，避免存储顺序影响位移。
  transitions.sort(
    (a, b) =>
      a.to.timing.range.startTick - b.to.timing.range.startTick ||
      a.from.timing.range.startTick - b.from.timing.range.startTick ||
      (a.spec.id < b.spec.id ? -1 : a.spec.id > b.spec.id ? 1 : 0),
  );
  // 从后往前传播退场：B 已被 C 接替时，A→B 既不能复活 B，也不能留下孤立的 A。
  for (const t of transitions.toReversed()) {
    if (retired.has(t.to.id)) retired.add(t.from.id);
    else active.add(t.from.id);
  }
  for (const id of retired) active.delete(id);
  return transitions;
}

function computeSubtitleReserveRatio(
  prepared: PreparedWorkScenes,
  viewport: FrameViewport,
): number {
  const captions = prepared.clips.filter(
    ({ trackKind }) => trackKind === 'voice' || trackKind === 'cue',
  );
  const hasCaption = captions.some(
    ({ payload, cues }) =>
      cues.length > 0 ||
      (payload.kind === 'narration' &&
        Boolean(payload.text.trim() || payload.secondaryText?.trim())),
  );
  if (!hasCaption) return 0;
  const bilingual = captions.some(
    ({ payload }) =>
      payload.kind === 'narration' && Boolean(payload.text.trim() && payload.secondaryText?.trim()),
  );
  if (prepared.theme.subtitleStyle === 'kinetic_bold') {
    // 原语已在安全区内排版，只扣字幕行高，避免把画幅底部安全边距重复扣除。
    const bounds = computeSubtitleOccupiedBounds(viewport, {
      subtitleStyle: prepared.theme.subtitleStyle,
      secondaryLines: bilingual ? 2 : 0,
    });
    return bounds.heightPx / viewport.heightPx;
  }
  if (viewport.aspectRatio === '9:16') return bilingual ? 0.075 : 0.065;
  return bilingual ? 0.12 : 0.095;
}

/** 出点后仍在活动集合中的片段只能是转场前镜，只有手写画面继续按输出帧求值。
 * 延续中的手写画面仍在运动，需要带上本次快门偏移，否则转场里只有后镜被模糊。 */
function evaluateActiveLayer(
  input: EvaluateLayerInput,
  shutterOffsetTicks: number,
): FrameLayer | undefined {
  const { clip, outputFrameIndex } = input;
  // 模板可能依赖固定帧表，仍与普通素材一样采样末帧。
  if (
    clip.payload.kind !== 'custom_scene' ||
    clip.payload.templateId ||
    outputFrameIndex < clip.timing.endFrame
  )
    return evaluateLayer(input);
  try {
    return evaluateLayer({
      ...input,
      frameIndex: outputFrameIndex,
      offsetTicks: shutterOffsetTicks,
    });
  } catch {
    // 旧画面可能按总帧数查表。只在延续阶段重算合法末帧，不能依赖播放顺序。
    const held = evaluateLayer(input);
    if (held) held.transitionFallback = true;
    return held;
  }
}

function collectFrameLayers(ctx: {
  readonly prepared: PreparedWorkScenes;
  readonly active: ReadonlySet<string>;
  readonly sample: ShutterSample | undefined;
  readonly frameIndex: FrameIndex;
  readonly tick: number;
  readonly viewport: FrameViewport;
  readonly mediaClicks: MediaClicks;
  readonly customScenes: CustomSceneSources;
  readonly scenePacks: ScenePackRegistry;
}): FrameLayer[] {
  const { prepared, active, frameIndex, tick, viewport, mediaClicks, customScenes, scenePacks } =
    ctx;
  const subtitleReserveRatio = computeSubtitleReserveRatio(prepared, viewport);
  const layers: FrameLayer[] = [];
  let subtitleOffset = 0;
  for (const clip of prepared.clips) {
    if (!active.has(clip.id)) continue;
    if (viewport.overlayClipIds && !viewport.overlayClipIds.has(clip.id)) continue;
    const { range, startFrame, endFrame } = clip.timing;
    // 原语、特效和内嵌视频沿用末帧刻度。代码画面另取输出帧，不改变素材采样。
    const sampleFrame = Math.min(frameIndex, Math.max(startFrame, endFrame - 1));
    const sampleTick = sampleFrame === frameIndex ? tick : frameTick(sampleFrame, prepared.fps);
    const shutterOffsetTicks = ctx.sample?.offsetTicks ?? 0;
    const layer = evaluateActiveLayer(
      {
        work: prepared,
        clip,
        frameIndex: sampleFrame,
        offsetTicks: sampleFrame === frameIndex ? shutterOffsetTicks : 0,
        hidePointer: Boolean(ctx.sample),
        outputFrameIndex: frameIndex,
        tick: clamp(sampleTick, range.startTick, range.endTick - 1),
        view: viewport,
        clicks: mediaClicks,
        customScenes,
        subtitleOffset,
        subtitleReserveRatio,
        scenePacks,
      },
      shutterOffsetTicks,
    );
    if (!layer) continue;
    if (layer.trackKind === 'cue' || layer.trackKind === 'voice') {
      const subtitle = layer.elements[0];
      if (subtitle) {
        subtitleOffset +=
          subtitle.height + (prepared.theme.subtitleStyle === 'pill' ? subtitle.height * 0.16 : 0);
      }
    }
    layers.push(layer);
  }
  return layers;
}

function canExpose(
  sample: ShutterSample | undefined,
  transitions: readonly TransitionFrame[],
  layers: FrameLayer[],
) {
  // 指针嵌在图层内，整层滤波会连它一起模糊，交给去指针的时间采样处理。
  return (
    Boolean(sample?.exportCenter) &&
    transitions.length > 0 &&
    !layers.some((l) =>
      l.elements.some((e) =>
        e.parts.some((p) => p.kind === 'svg' && p.markup.includes('data-lt-pointer=')),
      ),
    )
  );
}

function applyFrameTransitions(
  transitions: readonly TransitionFrame[],
  layers: FrameLayer[],
  viewport: FrameViewport,
  expose: boolean,
) {
  let exposed = false;
  const dipOverlays: NonNullable<EvaluatedFrame['dipOverlays']> = [];
  for (const t of transitions) {
    const from = layers.find((l) => l.clipId === t.from.id);
    const to = layers.find((l) => l.clipId === t.to.id);
    if (!from || !to) continue;
    if (layers.indexOf(to) < layers.indexOf(from)) {
      layers.splice(layers.indexOf(to), 1);
      layers.splice(layers.indexOf(from) + 1, 0, to);
    }
    const overlay = applyTransition(t, from, to, viewport);
    if (overlay) dipOverlays.push(overlay);
    if (expose && exposeTransition(t, from, to, viewport)) exposed = true;
  }
  return { dipOverlays, exposed };
}

/** 快门只采画面。字幕和复刻指针在中心帧单独保留，零偏移也能取得干净底图。 */
export interface ShutterSample {
  readonly offsetTicks: Tick;
  /** 导出中心保留字幕、指针，允许宿主直接按转场行程滤波。 */
  readonly exportCenter?: boolean;
}

/** 既有帧号仍为整数，子帧仅改变连续动画的求值刻度。 */
export type EvalFrameArgs = [
  prepared: PreparedWorkScenes,
  frameIndex: FrameIndex,
  viewport: FrameViewport,
  mediaClicks?: MediaClicks,
  customScenes?: CustomSceneSources,
  scenePacks?: ScenePackRegistry,
  sample?: ShutterSample,
];

const TRACK_ORDER = { main: 0, overlay: 1, cue: 2, voice: 2, audio: 3 } as const;

/** 以绝对帧号、固化快照、视口与点击表同步求值，无播放状态。
 * 动作参数按原语读取：step 的 to/index 是零基步骤，fill/highlight 可用 row、column 或 index 选格，
 * connect 使用 edgeId，图节点使用 nodeId，enqueue 用 itemId/index 选项并可用 operation: remove 出队。
 * count 在 from/to 之间取整，compare 在卡片中并列标题与正文，decompose 将组成部分向外展开。
 * 返回的文字、图形位置使用输出像素。非法帧号或视口尺寸抛出 RangeError。
 */
export function evalFrame(...args: EvalFrameArgs): EvaluatedFrame {
  const [
    prepared,
    frameIndex,
    viewport,
    mediaClicks = {},
    customScenes = {},
    scenePacks = DEFAULT_SCENE_PACK_REGISTRY,
    sample,
  ] = args;
  if (!Number.isSafeInteger(frameIndex) || frameIndex < 0) {
    throw new RangeError('帧号必须是非负安全整数');
  }
  if (![viewport.widthPx, viewport.heightPx].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new RangeError('视口尺寸必须是正整数像素');
  }
  const center = frameTick(frameIndex, prepared.fps);
  const offset = sample?.offsetTicks ?? 0;
  if (!Number.isSafeInteger(offset)) throw new RangeError('快门偏移必须是整数刻度');
  const tick = Math.max(0, center + offset);
  if (!Number.isSafeInteger(tick)) throw new RangeError('帧号超出安全刻度范围');
  const active = new Set(
    prepared.clips
      .filter(
        (c) => !sample || sample.exportCenter || (c.trackKind !== 'voice' && c.trackKind !== 'cue'),
      )
      .filter((c) => frameIndex >= c.timing.startFrame && frameIndex < c.timing.endFrame)
      .map((c) => c.id),
  );
  const transitions = resolveActiveTransitions(prepared, active, tick, center);
  const layers = collectFrameLayers({
    prepared,
    active,
    sample: sample?.exportCenter ? undefined : sample,
    frameIndex,
    tick,
    viewport,
    mediaClicks,
    customScenes,
    scenePacks,
  });
  // 同轨转场的来镜覆盖去镜，作品轨道按语义依次叠放，稳定排序保留同类轨的作者顺序。
  layers.sort((a, b) => TRACK_ORDER[a.trackKind] - TRACK_ORDER[b.trackKind]);
  const { dipOverlays, exposed } = applyFrameTransitions(
    transitions,
    layers,
    viewport,
    canExpose(sample, transitions, layers),
  );
  return {
    frameIndex,
    tick,
    viewport: { ...viewport },
    theme: prepared.theme,
    layers,
    ...(exposed && { transitionExposed: true }),
    ...(dipOverlays.length > 0 && { dipOverlays }),
  };
}
