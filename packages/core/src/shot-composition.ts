import type {
  AssetUnderstanding,
  MediaPayload,
  RationalFps,
  ShotComposition,
  TickRange,
} from '@linetest/contracts';
import { frameToTickRange } from './time-math.js';

/**
 * 把时间轴绝对刻度映射回素材取段，返回该镜头在原始画幅中的占用与空白区。
 * 映射与画面求值一致，循环、倒放和变速只取整一次。定格需传入源帧率（未知时用项目帧率）。
 * 片段外、缺少分析或定格缺少帧率返回 undefined，区别于确认没有目标的空数组。
 */
export function shotCompositionAt(
  range: TickRange,
  media: Pick<MediaPayload, 'sourceRange' | 'playback' | 'implicitPlaybackOrigin'>,
  tick: number,
  analysis: Pick<AssetUnderstanding, 'shots' | 'durationTicks'>,
  fps?: RationalFps,
): ShotComposition | undefined {
  if (!Number.isSafeInteger(tick) || tick < range.startTick || tick >= range.endTick) return;
  const { playback } = media;
  let sourceTick: number;
  if (playback?.mode === 'freeze') {
    if (!fps) return;
    sourceTick = frameToTickRange(playback.sourceFrame, fps).startTick;
  } else {
    const origin = playback?.loop ? undefined : media.implicitPlaybackOrigin;
    const source = origin ? undefined : media.sourceRange;
    const start = source?.startTick ?? 0;
    const end = source?.endTick ?? analysis.durationTicks ?? analysis.shots.at(-1)?.endTick;
    if (end === undefined || end <= start) return;
    const elapsed = Math.floor(
      (tick - range.startTick + (origin?.offsetTicks ?? 0)) * (playback?.speed ?? 1),
    );
    const offset = playback?.loop ? elapsed % (end - start) : Math.min(elapsed, end - start - 1);
    sourceTick = playback?.reverse ? end - 1 - offset : start + offset;
  }
  return analysis.shots.find((s) => sourceTick >= s.startTick && sourceTick < s.endTick)
    ?.composition;
}
