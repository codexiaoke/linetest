import type {
  AssetUnderstanding,
  MediaPayload,
  RationalFps,
  ShotComposition,
  TickRange,
} from '@linetest/contracts';
import { frameToTickRange } from '../timeline/time-math.js';

type ShotMediaInput = Pick<MediaPayload, 'sourceRange' | 'playback' | 'implicitPlaybackOrigin'>;
type ShotAnalysisInput = Pick<AssetUnderstanding, 'shots' | 'durationTicks'>;

interface ShotCompositionQuery {
  range: TickRange;
  media: ShotMediaInput;
  tick: number;
  analysis: ShotAnalysisInput;
  fps?: RationalFps | undefined;
}

type ShotCompositionArgs = [
  range: TickRange,
  media: ShotMediaInput,
  tick: number,
  analysis: ShotAnalysisInput,
  fps?: RationalFps,
];

function resolveSourceBounds(
  media: ShotMediaInput,
  analysis: ShotAnalysisInput,
  looping: boolean,
): { start: number; end: number; originOffset: number } | undefined {
  const origin = looping ? undefined : media.implicitPlaybackOrigin;
  const source = origin ? undefined : media.sourceRange;
  const start = source?.startTick ?? 0;
  const end = source?.endTick ?? analysis.durationTicks ?? analysis.shots.at(-1)?.endTick;
  if (end === undefined || end <= start) return undefined;
  return { start, end, originOffset: origin?.offsetTicks ?? 0 };
}

function resolveLinearSourceTick(
  range: TickRange,
  media: ShotMediaInput,
  tick: number,
  analysis: ShotAnalysisInput,
): number | undefined {
  const play = media.playback?.mode === 'play' ? media.playback : undefined;
  const looping = play?.loop ?? false;
  const bounds = resolveSourceBounds(media, analysis, looping);
  if (!bounds) return undefined;
  const span = bounds.end - bounds.start;
  const elapsed = Math.floor((tick - range.startTick + bounds.originOffset) * (play?.speed ?? 1));
  const offset = looping ? elapsed % span : Math.min(elapsed, span - 1);
  return play?.reverse ? bounds.end - 1 - offset : bounds.start + offset;
}

function resolveSourceTick(query: ShotCompositionQuery): number | undefined {
  const { range, media, tick, analysis, fps } = query;
  if (!Number.isSafeInteger(tick) || tick < range.startTick || tick >= range.endTick) return;
  if (media.playback?.mode === 'freeze') {
    return fps ? frameToTickRange(media.playback.sourceFrame, fps).startTick : undefined;
  }
  return resolveLinearSourceTick(range, media, tick, analysis);
}

/**
 * 把时间轴绝对刻度映射回素材取段，返回该镜头在原始画幅中的占用与空白区。
 * 映射与画面求值一致，循环、倒放和变速只取整一次。定格需传入源帧率（未知时用项目帧率）。
 * 片段外、缺少分析或定格缺少帧率返回 undefined，区别于确认没有目标的空数组。
 */
export function shotCompositionAt(...args: ShotCompositionArgs): ShotComposition | undefined {
  const [range, media, tick, analysis, fps] = args;
  const sourceTick = resolveSourceTick({ range, media, tick, analysis, fps });
  if (sourceTick === undefined) return undefined;
  return analysis.shots.find((s) => sourceTick >= s.startTick && sourceTick < s.endTick)
    ?.composition;
}
