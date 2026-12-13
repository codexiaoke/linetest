import { TICKS_PER_SECOND, type RationalFps, type WorkCut } from '@linetest/contracts';
import {
  cutDuration,
  cutWindows,
  frameToTickRange,
  tickRangeToFrameBounds,
  tickToFrameFloor,
} from '@linetest/core';
import type { AudioMixClip } from '../offscreen/protocol.js';

/** 帧窗位于拼接后的时间轴。按累计刻度定位源帧，杜绝逐段取整后声画漂移。 */
export function planCutExport(
  cut: WorkCut,
  fps: RationalFps,
  preview?: { startFrame: number; endFrame: number },
) {
  const totalTicks = cutDuration(cut);
  const { endFrame: totalFrames } = tickRangeToFrameBounds(
    { startTick: 0, endTick: totalTicks },
    fps,
  );
  const from = preview ? frameToTickRange(preview.startFrame, fps).startTick : 0;
  const to = preview ? frameToTickRange(preview.endFrame, fps).startTick : totalTicks;
  const windows = cutWindows(cut).map(({ startTick, endTick, offsetTick }) => {
    const source = tickRangeToFrameBounds({ startTick, endTick }, fps);
    const output = tickRangeToFrameBounds(
      { startTick: offsetTick, endTick: offsetTick + (endTick - startTick) },
      fps,
    );
    return { startTick, endTick, offsetTick, source, output };
  });
  const audio = windows.flatMap(({ startTick, endTick, offsetTick }, index) => {
    const length = endTick - startTick;
    const left = Math.max(from, offsetTick);
    const right = Math.min(to, offsetTick + length);
    if (right <= left) return [];
    // 预览从淡变中间开始时仍按原拼接点算振幅。极短段的两侧最多各占半段。
    const fade = Math.min(0.08, length / TICKS_PER_SECOND / 2);
    return [
      {
        startSeconds: (startTick + (left - offsetTick)) / TICKS_PER_SECOND,
        endSeconds: (startTick + (right - offsetTick)) / TICKS_PER_SECOND,
        offsetSeconds: (left - from) / TICKS_PER_SECOND,
        segmentStart: (offsetTick - from) / TICKS_PER_SECOND,
        segmentEnd: (offsetTick + length - from) / TICKS_PER_SECOND,
        fadeInSeconds: index > 0 ? fade : 0,
        fadeOutSeconds: index + 1 < windows.length ? fade : 0,
      },
    ];
  });
  function sourceFrame(index: number) {
    const segment = windows.findLast((w) => w.output.startFrame <= index);
    if (!segment || index >= totalFrames) throw new Error('预览帧超出精华版时长');
    // 原片首帧也按半开区间求值。两端量化后偶尔差一帧，复用本段末帧，不能读入下一镜头。
    const { source, output } = segment;
    if (source.startFrame === source.endFrame) return tickToFrameFloor(segment.startTick, fps);
    return Math.min(source.endFrame - 1, source.startFrame + (index - output.startFrame));
  }
  return { totalFrames, sourceFrame, audio };
}

/** 把已按原片裁剪的混音移到目标时刻；所有声源共享段边界，不能在每条音频起止处重复淡变。 */
export function positionCutAudio(
  clip: AudioMixClip,
  window: ReturnType<typeof planCutExport>['audio'][number],
) {
  clip.startSeconds += window.offsetSeconds;
  const { fadeInSeconds, fadeOutSeconds } = window;
  const startSeconds = window.segmentStart - clip.startSeconds;
  const endSeconds = window.segmentEnd - clip.startSeconds;
  if (startSeconds + fadeInSeconds > 0 || endSeconds - fadeOutSeconds < clip.durationSeconds)
    clip.gains.push({ startSeconds, endSeconds, gainDb: 0, fadeInSeconds, fadeOutSeconds });
}
