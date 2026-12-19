import { transitionWindow, type ResolvedTimeline, type WorkDocument } from '@linetest/contracts';
import { tickRangeToFrameBounds } from '@linetest/core';

type ResolvedClip = ResolvedTimeline['clips'][number];

/** 逐对解析实际转场，叠加轨不能被连续的主轨遮掉，也不能把不同轨上的相邻片段配成一对。 */
export function reviewWindows(work: WorkDocument, timeline: ResolvedTimeline) {
  const tracks = new Set(
    work.tracks.filter((t) => t.kind === 'main' || t.kind === 'overlay').map((t) => t.id),
  );
  const clips = new Map(timeline.clips.map((c) => [c.clipId, c]));
  return work.transitions
    .flatMap((spec) => {
      const from = clips.get(spec.fromClipId);
      const to = clips.get(spec.toClipId);
      if (!from || !to || !tracks.has(to.trackId)) return [];
      const window = transitionWindow(spec, from, to, work.fps);
      if (!window) return [];
      const bounds = tickRangeToFrameBounds(window, work.fps);
      if (bounds.startFrame === bounds.endFrame) return [];
      return [{ from, to, ...bounds, durationTicks: window.endTick - window.startTick }];
    })
    .sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);
}

/** 优先在原落点之后找完整帧。重叠出场开始后，原镜即使还在自身区间内也不再是落稳画面。 */
export function settledFrame(clip: ResolvedClip, windows: ReturnType<typeof reviewWindows>) {
  const last = clip.endFrame - 1;
  const target = clip.startFrame + Math.floor((last - clip.startFrame) * 0.78);
  let start = clip.startFrame;
  let end = clip.endFrame;
  let before: number | undefined;
  for (const window of windows) {
    if (window.from.clipId === clip.clipId) end = Math.min(end, window.startFrame);
    if (window.startFrame >= end) break;
    if (window.endFrame <= start) continue;
    if (window.startFrame > start) {
      if (target < window.startFrame) return Math.max(target, start);
      before = window.startFrame - 1;
    }
    start = Math.max(start, window.endFrame);
  }
  return start < end ? Math.max(start, Math.min(target, end - 1)) : before;
}
