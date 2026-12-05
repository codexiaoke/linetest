import { TICKS_PER_SECOND, type RationalFps, type Transform } from '@linetest/contracts';
import type {
  Box,
  FrameMedia,
  FrameViewport,
  PreparedClip,
  PreparedWorkScenes,
} from './frame-types.js';
import { relativeBox, intersection } from './geometry.js';
import { clamp } from './math-sampling.js';

/** 整数除法取理论帧边界的首个整数刻度，与解析时间轴的左闭区间一致；计算中间量允许超过安全整数。 */
export function frameTick(frame: number, fps: RationalFps): number {
  const frames = BigInt(fps.numerator);
  return Number(
    (BigInt(frame) * BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator) + frames - 1n) / frames,
  );
}
function sourceFrameAt(tick: number, fps: RationalFps): number {
  // 源帧边界向上取整，包含该整数刻度的帧号直接下取整。
  return Number(
    (BigInt(tick) * BigInt(fps.numerator)) / (BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator)),
  );
}
function fitImage(
  box: Box,
  width: number,
  height: number,
  cover: boolean,
  crop: FrameMedia['crop'],
): Box {
  const ratio = (cover ? Math.max : Math.min)(
    box.width / (width * crop.width),
    box.height / (height * crop.height),
  );
  const w = width * ratio,
    h = height * ratio;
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
export function clipLayout(clip: PreparedClip, viewport: FrameViewport) {
  const overrides = viewport.aspectRatio === '9:16' ? clip.aspectOverrides['9:16'] : undefined;
  const base = clip.transform ?? BASE_TRANSFORM;
  const transform: Transform = {
    x: overrides?.x ?? base.x,
    y: overrides?.y ?? base.y,
    width: overrides?.width ?? base.width,
    height: overrides?.height ?? base.height,
    rotationDegrees: overrides?.rotationDegrees ?? base.rotationDegrees,
    opacity: overrides?.opacity ?? base.opacity,
    blendMode: overrides?.blendMode ?? base.blendMode,
    fit: overrides?.fit ?? base.fit,
    crop: overrides?.crop ?? base.crop,
  };
  return {
    transform,
    box: relativeBox({ x: 0, y: 0, width: viewport.widthPx, height: viewport.heightPx }, transform),
  };
}
export function evaluateMedia(
  work: PreparedWorkScenes,
  clip: PreparedClip,
  tick: number,
  box: Box,
  transform: Transform,
): FrameMedia | undefined {
  const { payload, timing } = clip;
  if (
    payload.kind !== 'media' ||
    payload.stream === 'audio' ||
    payload.assetKind === 'audio' ||
    payload.assetKind === 'font'
  )
    return;
  const source = Object.hasOwn(work.mediaSources, payload.assetId)
    ? work.mediaSources[payload.assetId]
    : undefined;
  const fps = source?.fps ?? work.fps;
  const playback = payload.playback;
  // 缺省取段在播放时才能拿到探测时长；裁切后仍以原来的时长、原点求值并只取整一次。
  const linear = playback?.mode !== 'freeze' && !playback?.loop;
  const origin = linear ? payload.implicitPlaybackOrigin : undefined;
  const range = origin ? undefined : payload.sourceRange;
  const start = range?.startTick ?? 0;
  const duration = origin?.durationTicks ?? timing.range.endTick - timing.range.startTick;
  const speed = playback?.mode === 'play' ? playback.speed : 1;
  const end = range?.endTick ?? source?.durationTicks ?? Math.max(1, Math.ceil(duration * speed));
  const length = end - start;
  let sourceTick: number, sourceFrame: number;
  if (payload.assetKind === 'image') {
    sourceFrame = 0;
    sourceTick = 0;
  } else if (playback?.mode === 'freeze') {
    sourceFrame = playback.sourceFrame;
    sourceTick = frameTick(sourceFrame, fps);
  } else {
    const localTick = Math.max(0, tick - timing.range.startTick) + (origin?.offsetTicks ?? 0);
    const elapsed = Math.floor(localTick * speed);
    const offset = playback?.loop ? elapsed % length : clamp(elapsed, 0, length - 1);
    sourceTick = playback?.reverse ? end - 1 - offset : start + offset;
    sourceFrame = sourceFrameAt(sourceTick, fps);
  }
  const width = source?.widthPx ?? (work.aspectRatio === '16:9' ? 16 : 9);
  const height = source?.heightPx ?? (work.aspectRatio === '16:9' ? 9 : 16);
  const crop = transform.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const backgroundBox = fitImage(box, width, height, true, crop);
  const imageBox =
    transform.fit === 'cover' ? backgroundBox : fitImage(box, width, height, false, crop);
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
