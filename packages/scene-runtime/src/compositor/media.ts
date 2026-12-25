import { TICKS_PER_SECOND, type RationalFps, type Transform } from '@linetest/contracts';
import type {
  Box,
  FrameLayer,
  FrameMedia,
  FrameViewport,
  MediaSource,
  PreparedClip,
  PreparedWorkScenes,
} from '../core/frame-types.js';
import { intersection, relativeBox } from '../core/geometry.js';
import { clamp } from '../motion/math-sampling.js';

/** 整数除法取理论帧边界的首个整数刻度，与解析时间轴的左闭区间一致；计算中间量允许超过安全整数。 */
export function frameTick(frame: number, fps: RationalFps): number {
  const frames = BigInt(fps.numerator);
  return Number(
    (BigInt(frame) * BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator) + frames - 1n) / frames,
  );
}

/** 绝对刻度所属的帧，供媒体定位与转场末帧共用同一种取整。 */
export function sourceFrameAt(tick: number, fps: RationalFps): number {
  // 源帧边界向上取整，包含该整数刻度的帧号直接下取整。
  return Number(
    (BigInt(tick) * BigInt(fps.numerator)) / (BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator)),
  );
}

function fitImage(
  box: Box,
  size: { readonly width: number; readonly height: number },
  cover: boolean,
  crop: FrameMedia['crop'],
): Box {
  const ratio = (cover ? Math.max : Math.min)(
    box.width / (size.width * crop.width),
    box.height / (size.height * crop.height),
  );
  const w = size.width * ratio;
  const h = size.height * ratio;
  return {
    x: box.x + (box.width - w * crop.width) / 2 - crop.x * w,
    y: box.y + (box.height - h * crop.height) / 2 - crop.y * h,
    width: w,
    height: h,
  };
}

export const BASE_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};

function mergeTransform(
  base: Transform,
  overrides: NonNullable<PreparedClip['aspectOverrides']['9:16']>,
): Transform {
  const merged = { ...base };
  for (const key of [
    'x',
    'y',
    'width',
    'height',
    'rotationDegrees',
    'opacity',
    'blendMode',
    'fit',
    'crop',
  ] as const) {
    const value = overrides[key];
    if (value !== undefined) Object.assign(merged, { [key]: value });
  }
  return merged;
}

export function clipLayout(clip: PreparedClip, viewport: FrameViewport) {
  const overrides = viewport.aspectRatio === '9:16' ? clip.aspectOverrides['9:16'] : undefined;
  const base = clip.transform ?? BASE_TRANSFORM;
  const transform = overrides ? mergeTransform(base, overrides) : base;
  return {
    transform,
    box: relativeBox({ x: 0, y: 0, width: viewport.widthPx, height: viewport.heightPx }, transform),
  };
}

function isNonVisualMedia(payload: PreparedClip['payload']): boolean {
  return (
    payload.kind !== 'media' ||
    payload.stream === 'audio' ||
    payload.assetKind === 'audio' ||
    payload.assetKind === 'font'
  );
}

function resolvePlaybackWindow(
  payload: Extract<PreparedClip['payload'], { kind: 'media' }>,
  timing: PreparedClip['timing'],
  source: MediaSource | undefined,
) {
  const play = payload.playback?.mode === 'play' ? payload.playback : undefined;
  // 缺省取段在播放时才能拿到探测时长；裁切后仍以原来的时长、原点求值并只取整一次。
  const origin = play?.loop ? undefined : payload.implicitPlaybackOrigin;
  const range = origin ? undefined : payload.sourceRange;
  const start = range?.startTick ?? 0;
  const duration = origin ? origin.durationTicks : timing.range.endTick - timing.range.startTick;
  const speed = play ? play.speed : 1;
  const defaultEnd = source?.durationTicks ?? Math.max(1, Math.ceil(duration * speed));
  const end = range ? range.endTick : defaultEnd;
  return { start, end, length: end - start, speed, offsetTicks: origin ? origin.offsetTicks : 0 };
}

function resolveSourceTiming(
  payload: Extract<PreparedClip['payload'], { kind: 'media' }>,
  timing: PreparedClip['timing'],
  tick: number,
  meta: {
    readonly fps: Readonly<RationalFps>;
    readonly source: MediaSource | undefined;
    readonly held: boolean;
  },
): { readonly sourceTick: number; readonly sourceFrame: number } {
  const playback = payload.playback;
  if (payload.assetKind === 'image') return { sourceFrame: 0, sourceTick: 0 };
  if (playback?.mode === 'freeze') {
    return {
      sourceFrame: playback.sourceFrame,
      sourceTick: frameTick(playback.sourceFrame, meta.fps),
    };
  }
  const win = resolvePlaybackWindow(payload, timing, meta.source);
  // 明确的源区间直接取末端样本。隐式取段与循环先把片段终点映射为源出点，再退一个源刻度。
  const localTick =
    Math.max(0, (meta.held ? timing.range.endTick : tick) - timing.range.startTick) +
    win.offsetTicks;
  const elapsed = meta.held
    ? Math.ceil(localTick * win.speed) - 1
    : Math.floor(localTick * win.speed);
  const explicitEnd = meta.held && payload.sourceRange && !payload.implicitPlaybackOrigin;
  const offset = playback?.loop
    ? elapsed % win.length
    : explicitEnd
      ? win.length - 1
      : clamp(elapsed, 0, win.length - 1);
  const sourceTick = playback?.reverse ? win.end - 1 - offset : win.start + offset;
  return { sourceTick, sourceFrame: sourceFrameAt(sourceTick, meta.fps) };
}

/** `evaluateMedia` 的求值入参。 */
export interface EvaluateMediaInput {
  readonly work: PreparedWorkScenes;
  readonly clip: PreparedClip;
  readonly tick: number;
  readonly held: boolean;
  readonly box: Box;
  readonly transform: Transform;
}

export function evaluateMedia(input: EvaluateMediaInput): FrameMedia | undefined {
  const { work, clip, tick, box, transform } = input;
  const { payload, timing } = clip;
  if (isNonVisualMedia(payload) || payload.kind !== 'media') return;
  const source = Object.hasOwn(work.mediaSources, payload.assetId)
    ? work.mediaSources[payload.assetId]
    : undefined;
  const fps = source?.fps ?? work.fps;
  const { sourceTick, sourceFrame } = resolveSourceTiming(payload, timing, tick, {
    fps,
    source,
    held: input.held,
  });
  const size = {
    width: source?.widthPx ?? (work.aspectRatio === '16:9' ? 16 : 9),
    height: source?.heightPx ?? (work.aspectRatio === '16:9' ? 9 : 16),
  };
  const crop = transform.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const backgroundBox = fitImage(box, size, true, crop);
  const imageBox = transform.fit === 'cover' ? backgroundBox : fitImage(box, size, false, crop);
  return {
    assetId: payload.assetId,
    sourceTick,
    sourceFrame,
    fit: transform.fit,
    crop,
    imageBox,
    backgroundBox,
    visibleBox: intersection(relativeBox(imageBox, crop), box) ?? { ...box, width: 0, height: 0 },
  };
}

/** 构造处于默认单位变换状态的空合成图层骨架，供各类片段求值填充元素与特效。 */
export function createEmptyLayer(clip: PreparedClip, box: Box, transform: Transform): FrameLayer {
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
