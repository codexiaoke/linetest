import {
  TICKS_PER_SECOND,
  type RationalFps,
  type ResolvedTimeline,
  type WorkCut,
} from '@linetest/contracts';
import { tickRangeToFrameBounds } from './time-math.js';
import { resolveTimeline, type ProjectedWork } from './timeline-resolver.js';

/** 以解析后的挂靠位置为准，空时间轴时长为零。 */
export function timelineDuration(timeline: ResolvedTimeline) {
  return timeline.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
}

/**
 * 清单按时间升序，末段可恰好落在片尾。提卡时还须按作品帧率验证取帧。
 * 旧清单的字幕与章节只用刻度，视频由预览和导出按各自的实际帧率校验。
 */
export function assertCutBounds(cut: WorkCut, timeline: ResolvedTimeline, fps?: RationalFps) {
  if ((cut.segments.at(-1)?.endTick ?? 0) > timelineDuration(timeline))
    throw new Error('精华版「' + cut.title + '」的区间超出作品时长，请调整剪辑清单');
  if (fps) cutFrameWindows(cut, fps);
}

/** 主片可能在制卡后缩短。每次读取指定版本都重新核对，不静默截短或退回完整版。 */
export function resolveCut(work: ProjectedWork, cutId: string, timeline = resolveTimeline(work)) {
  const cut = work.cuts?.find((item) => item.id === cutId);
  if (!cut) throw new Error('找不到精华版：' + cutId);
  assertCutBounds(cut, timeline);
  return cut;
}

/** 每段保留原时间边界，并以累计整数刻度确定拼接点，禁止逐段取整为帧或秒。 */
export function cutWindows(cut: WorkCut) {
  let offsetTick = 0;
  return cut.segments.map(({ startTick, endTick }) => {
    const window = { startTick, endTick, offsetTick };
    offsetTick += endTick - startTick;
    return window;
  });
}

/** 提卡和编码共用实际帧率。极短段若仅占音频刻度可以保留，有输出画面时则必须有段内帧可取。 */
export function cutFrameWindows(cut: WorkCut, fps: RationalFps) {
  return cutWindows(cut).map(({ startTick, endTick, offsetTick }, index) => {
    const source = tickRangeToFrameBounds({ startTick, endTick }, fps);
    const output = tickRangeToFrameBounds(
      { startTick: offsetTick, endTick: offsetTick + (endTick - startTick) },
      fps,
    );
    if (output.startFrame < output.endFrame && source.startFrame === source.endFrame)
      throw new Error(`精华版第 ${index + 1} 段太短，不含任何一帧画面，请加长或去掉这一段`);
    return { startTick, endTick, offsetTick, source, output };
  });
}

/** 只累计被采用的区间，不含原片空隙。 */
export function cutDuration(cut: WorkCut) {
  return cut.segments.reduce((sum, s) => sum + (s.endTick - s.startTick), 0);
}

/** 清单的新增或更新以制卡时的已有 ID 为准，卡片和导演回执共用同一行说明。 */
export function describeCut(cut: WorkCut, exists: boolean) {
  const seconds = Math.floor(cutDuration(cut) / TICKS_PER_SECOND);
  const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  return `${exists ? '更新' : '新建'}精华版「${cut.title}」：${cut.segments.length} 段，共 ${time}`;
}
