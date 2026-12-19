import {
  TICKS_PER_SECOND,
  type AspectRatio,
  type RationalFps,
  type ResolvedTimeline,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import { cutFrameWindows, tickRangeToFrameBounds } from '@linetest/core';
import { transitionWindow } from '@linetest/scene-runtime';
import type { AudioMixClip } from '../../../offscreen/protocol.js';

/** 视频、预览和字幕共用画幅。默认预设只在作品也没有画幅时兜底。 */
export function exportAspectRatio(
  work: WorkDocument,
  cut?: WorkCut,
  explicit?: AspectRatio,
  fallback = work.aspectRatio,
) {
  return explicit ?? cut?.aspectRatio ?? work.aspectRatio ?? fallback;
}

/** 帧窗位于拼接后的时间轴。按累计刻度定位源帧，杜绝逐段取整后声画漂移。 */
export function planCutExport(
  cut: WorkCut,
  fps: RationalFps,
  preview?: { startFrame: number; endFrame: number },
) {
  const windows = cutFrameWindows(cut, fps);
  const totalFrames = windows.at(-1)?.output.endFrame ?? 0;
  // 音频先在整条精华版上建立闪避包络。预览窗只在混音完成后裁切，不能提前丢弃前一段的人声。
  const audio = windows.map(({ startTick, endTick, offsetTick }, index) => {
    const length = endTick - startTick;
    const fade = Math.min(0.08, length / TICKS_PER_SECOND / 2);
    return {
      startSeconds: startTick / TICKS_PER_SECOND,
      endSeconds: endTick / TICKS_PER_SECOND,
      offsetSeconds: offsetTick / TICKS_PER_SECOND,
      segmentEnd: (offsetTick + length) / TICKS_PER_SECOND,
      fadeInSeconds: index > 0 ? fade : 0,
      fadeOutSeconds: index + 1 < windows.length ? fade : 0,
    };
  });
  function frameInSegment({ source, output }: (typeof windows)[number], index: number) {
    // 两端量化后偶尔差一帧，复用本段末帧，不能读入下一镜头。
    return Math.min(source.endFrame - 1, source.startFrame + (index - output.startFrame));
  }
  function sourceFrame(index: number) {
    const segment = windows.findLast((w) => w.output.startFrame <= index);
    if (!segment || index >= totalFrames) throw new Error('预览帧超出精华版时长');
    return frameInSegment(segment, index);
  }
  // 预检与离屏加载只看实际会取到的源帧，末帧重复使用时也不把后一镜算进来。
  const frames = windows.flatMap((segment) => {
    const { output } = segment;
    const start = Math.max(output.startFrame, preview?.startFrame ?? 0);
    const end = Math.min(output.endFrame, preview?.endFrame ?? totalFrames);
    if (end <= start) return [];
    return [
      {
        startFrame: frameInSegment(segment, start),
        endFrame: frameInSegment(segment, end - 1) + 1,
      },
    ];
  });
  return { totalFrames, sourceFrame, audio, frames };
}

/** 同一份计划约束预检、实际读盘和逐帧渲染，音频窗口以源文件时钟为准。 */
export type CutExport = ReturnType<typeof planCutExport>;

/** 仅裁剪画面读取范围。时间轴、跨轨锚点、字幕避让和混音仍在完整作品上解析。 */
export function cutFrameSources(work: WorkDocument, timeline: ResolvedTimeline, cut: CutExport) {
  const intersects = (range: { startFrame: number; endFrame: number }) =>
    cut.frames.some(
      ({ startFrame, endFrame }) =>
        Math.max(range.startFrame, startFrame) < Math.min(range.endFrame, endFrame),
    );
  const clips = new Set(timeline.clips.filter(intersects).map((c) => c.clipId));
  const times = new Map(timeline.clips.map((c) => [c.clipId, c]));
  // 重叠时两镜本就同时在场。顺接只有切点后的转场帧需要额外读取前镜末帧。
  for (const transition of work.transitions) {
    const from = times.get(transition.fromClipId);
    const to = times.get(transition.toClipId);
    if (!from || from.range.endTick !== to?.range.startTick) continue;
    const window = transitionWindow(transition, from, to, work.fps);
    if (window && intersects(tickRangeToFrameBounds(window, work.fps))) clips.add(from.clipId);
  }
  const mediaIds = new Set<string>();
  let customSurface = false;
  let markup = false;
  const tracks = work.tracks.map((track) => ({
    ...track,
    clips: track.clips.filter((clip) => {
      if (!clips.has(clip.id)) return false;
      const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      if (payload?.kind === 'media') mediaIds.add(payload.assetId);
      if (payload?.kind === 'custom_scene') {
        if (payload.runtime === 'canvas2d' || payload.runtime === 'three') {
          // 手写表面可以按 ID 使用登记图片和三维模型。
          if (!payload.templateId) customSurface = true;
        } else {
          // HTML/SVG 可按帧通过 ctx.asset 动态选取登记图片或视频，不能只检查字面量。
          markup = true;
        }
      }
      return true;
    }),
  }));
  const assets = work.assets.filter(
    (a) =>
      mediaIds.has(a.id) ||
      (markup && (a.kind === 'image' || a.kind === 'video')) ||
      (customSurface && (a.kind === 'image' || a.kind === 'model_3d')),
  );
  return { ...work, tracks, assets };
}

/** 把已按原片裁剪的混音移到目标时刻；所有声源共享段边界，不能在每条音频起止处重复淡变。 */
export function positionCutAudio(clip: AudioMixClip, window: CutExport['audio'][number]) {
  clip.startSeconds += window.offsetSeconds;
  const { fadeInSeconds, fadeOutSeconds } = window;
  const startSeconds = window.offsetSeconds - clip.startSeconds;
  const endSeconds = window.segmentEnd - clip.startSeconds;
  if (startSeconds + fadeInSeconds > 0 || endSeconds - fadeOutSeconds < clip.durationSeconds)
    clip.gains.push({ startSeconds, endSeconds, gainDb: 0, fadeInSeconds, fadeOutSeconds });
}
