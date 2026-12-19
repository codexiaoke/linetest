import type {
  VideoToolInput,
  AspectRatio,
  RationalFps,
  ResolvedTimeline,
  WorkDocument,
} from '@linetest/contracts';
import {
  cutDuration,
  resolveCut,
  secToTicks,
  ticksToSec,
  tickToFrameFloor,
  tickRangeToFrameBounds,
  timelineDuration,
} from '@linetest/core';
import { transitionWindow } from '@linetest/scene-runtime';
import { exportAspectRatio } from '../../domains/export/index.js';
import type { StoryboardSample, StoryboardSampleRole } from './agent-preview-diagnostics.js';

export * from './agent-preview-diagnostics.js';
export * from './agent-preview-files.js';

/** 单次临时 MP4 预览片段时长上限（秒）。 */
export const MAX_PREVIEW_CLIP_SECONDS = 30;

function fpsValue(fps: RationalFps): number {
  return fps.denominator > 0 ? fps.numerator / fps.denominator : 30;
}

// 时间标注来自实际采样帧，保留有理帧率精度，不能先四舍五入到毫秒。
export function frameToSeconds(frameIndex: number, fps: RationalFps): number {
  const rate = fpsValue(fps);
  return rate > 0 ? (frameIndex * fps.denominator) / fps.numerator : 0;
}

function uniformFrames(startFrame: number, endFrame: number, count: number): number[] {
  const safeStart = Math.max(0, Math.floor(startFrame));
  const safeEnd = Math.max(safeStart, Math.floor(endFrame));
  const span = safeEnd - safeStart;
  if (span === 0 || count <= 1) return [safeStart];
  const target = Math.min(count, span + 1);
  const frames: number[] = [];
  for (let i = 0; i < target; i++) {
    const ratio = target === 1 ? 0 : i / (target - 1);
    const frame = safeStart + Math.round(span * ratio);
    if (frames[frames.length - 1] !== frame) frames.push(frame);
  }
  return frames;
}

type ResolvedClip = ResolvedTimeline['clips'][number];
type SamplePush = (frameIndex: number, clipId: string, role?: StoryboardSampleRole) => void;

function selectVisualClips(
  timeline: ResolvedTimeline,
  trackKinds: ReadonlyMap<string, string>,
): ResolvedClip[] {
  const mainClips = timeline.clips
    .filter((c) => trackKinds.get(c.trackId) === 'main')
    .sort((a, b) => a.startFrame - b.startFrame);
  if (mainClips.length > 0) return mainClips;
  return timeline.clips
    .filter((c) => trackKinds.get(c.trackId) === 'overlay')
    .sort((a, b) => a.startFrame - b.startFrame);
}

function pickDistributedClips(clips: readonly ResolvedClip[], budget: number): ResolvedClip[] {
  if (clips.length <= budget) return [...clips];
  const selected: ResolvedClip[] = [];
  for (let i = 0; i < budget; i++) {
    const idx = Math.min(
      clips.length - 1,
      Math.round((i * (clips.length - 1)) / Math.max(1, budget - 1)),
    );
    const clip = clips[idx];
    if (clip) selected.push(clip);
  }
  return selected;
}

function addReviewSeamSamples(
  work: WorkDocument,
  visualClips: readonly ResolvedClip[],
  budget: number,
  collector: { count: () => number; push: SamplePush },
) {
  const transitionByPair = new Map(
    work.transitions.map((t) => [`${t.fromClipId}::${t.toClipId}`, t]),
  );
  const offset = Math.max(2, Math.round(fpsValue(work.fps) * 0.2));
  const sides: Parameters<SamplePush>[] = [];
  for (let i = 1; i < visualClips.length && collector.count() < budget; i++) {
    const prev = visualClips[i - 1];
    const next = visualClips[i];
    if (!prev || !next) continue;
    const trans = transitionByPair.get(`${prev.clipId}::${next.clipId}`);
    const window = trans && transitionWindow(trans, prev, next);
    const bounds = window && tickRangeToFrameBounds(window, work.fps);
    const after = bounds?.endFrame ?? next.startFrame;
    // 先覆盖每个接缝。半开窗口不足一帧时不能把窗外帧标成转场中点。
    if (bounds && bounds.startFrame < after) {
      collector.push(Math.floor((bounds.startFrame + after) / 2), next.clipId, 'seam_mid');
      if (bounds.startFrame > prev.startFrame)
        sides.push([bounds.startFrame - 1, prev.clipId, 'seam_before']);
    } else {
      collector.push(Math.max(prev.startFrame, prev.endFrame - 1), prev.clipId, 'seam_before');
    }
    if (after < next.endFrame)
      sides.push([Math.min(next.endFrame - 1, after + offset), next.clipId, 'seam_after']);
  }
  for (const sample of sides) {
    if (collector.count() >= budget) break;
    collector.push(...sample);
  }
}

function collectReviewSamples(
  work: WorkDocument,
  visualClips: readonly ResolvedClip[],
  budget: number,
  collector: { count: () => number; push: SamplePush },
) {
  const rate = fpsValue(work.fps);
  // 第 1 优先级：每幕动作落稳点（约 78%，避免错过尾拍印章/弹窗）
  for (const clip of pickDistributedClips(visualClips, budget)) {
    const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
    collector.push(clip.startFrame + Math.floor(span * 0.78), clip.clipId, 'settled');
  }
  // 优先检查实际转场中点及两侧，余量再用于长镜头前半段的静止检测。
  addReviewSeamSamples(work, visualClips, budget, collector);
  const longClips = [...visualClips].sort(
    (a, b) => b.endFrame - b.startFrame - (a.endFrame - a.startFrame),
  );
  for (const clip of longClips) {
    if (collector.count() >= budget) break;
    const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
    if (span >= rate * 3)
      collector.push(clip.startFrame + Math.floor(span * 0.25), clip.clipId, 'uniform');
  }
}

function allocateCountsPerClip(visualClips: readonly ResolvedClip[], budget: number): number[] {
  const perClip = new Array<number>(visualClips.length).fill(1);
  let remaining = budget - visualClips.length;
  const byDuration = visualClips
    .map((clip, index) => ({ index, len: Math.max(1, clip.endFrame - clip.startFrame) }))
    .sort((a, b) => b.len - a.len);
  let cursor = 0;
  while (remaining > 0 && byDuration.length > 0) {
    const target = byDuration[cursor % byDuration.length];
    if (!target) break;
    perClip[target.index] = (perClip[target.index] ?? 1) + 1;
    remaining--;
    cursor++;
  }
  return perClip;
}

function collectUniformSamples(
  visualClips: readonly ResolvedClip[],
  budget: number,
  push: SamplePush,
) {
  if (visualClips.length > budget) {
    for (const clip of pickDistributedClips(visualClips, budget)) {
      const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
      push(clip.startFrame + Math.floor(span * 0.45), clip.clipId);
    }
    return;
  }
  // 每幕至少 1 帧，多余配额平均补入较长镜头的开头/结尾，让动效演变更清晰。
  const perClip = allocateCountsPerClip(visualClips, budget);
  for (let i = 0; i < visualClips.length; i++) {
    const clip = visualClips[i];
    if (!clip) continue;
    const count = perClip[i] ?? 1;
    const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
    if (count === 1) {
      push(clip.startFrame + Math.floor(span * 0.45), clip.clipId);
      continue;
    }
    // 避免贴死第 0 帧空白或转场尾帧：在 [15%, 85%] 区间均匀采样。
    const innerStart = clip.startFrame + Math.floor(span * 0.15);
    const innerEnd = Math.max(innerStart, clip.startFrame + Math.floor(span * 0.85));
    for (const frame of uniformFrames(innerStart, innerEnd, count)) push(frame, clip.clipId);
  }
}

function planRangeSamples(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  input: VideoToolInput<'preview_canvas'>,
  meta: { trackKinds: ReadonlyMap<string, string>; clipTitles: ReadonlyMap<string, string> },
): StoryboardSample[] {
  const totalEndFrame = timeline.clips.reduce((max, c) => Math.max(max, c.endFrame), 1);
  const maxEndFrame = Math.max(0, totalEndFrame - 1);
  const [start, end] = input.rangeSec ?? [0, frameToSeconds(totalEndFrame, work.fps)];
  const startTick = secToTicks(start);
  const endTick = Math.max(startTick + 1, secToTicks(end));
  const bounds = tickRangeToFrameBounds({ startTick, endTick }, work.fps);
  const startFrame = Math.min(maxEndFrame, bounds.startFrame);
  const requestedEnd = Math.max(startFrame, bounds.endFrame - 1);
  const frames = uniformFrames(startFrame, Math.min(maxEndFrame, requestedEnd), input.sampleCount);
  return frames.map((frameIndex) => {
    const matching = timeline.clips.filter(
      (c) => frameIndex >= c.startFrame && frameIndex < Math.max(c.startFrame + 1, c.endFrame),
    );
    const hit =
      matching.find((c) => meta.trackKinds.get(c.trackId) === 'main') ??
      matching.find((c) => meta.trackKinds.get(c.trackId) === 'overlay') ??
      matching[0];
    return {
      frameIndex,
      timeSec: frameToSeconds(frameIndex, work.fps),
      ...(hit ? { clipId: hit.clipId, clipTitle: meta.clipTitles.get(hit.clipId) } : {}),
    };
  });
}

/** 根据全片、单片段或连续时间段计算故事板/动态胶片的采样帧序列。 */
export function planStoryboardSamples(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  input: VideoToolInput<'preview_canvas'>,
): { mode: 'storyboard' | 'clip' | 'range'; samples: StoryboardSample[] } {
  const clipTitles = new Map<string, string>();
  const trackKinds = new Map<string, string>();
  for (const track of work.tracks) {
    trackKinds.set(track.id, track.kind);
    for (const clip of track.clips) clipTitles.set(clip.id, clip.title || clip.id);
  }
  if (input.clipId) {
    const target = timeline.clips.find((c) => c.clipId === input.clipId);
    if (!target) throw new Error('找不到要抽检的片段：' + input.clipId);
    const frames = uniformFrames(
      target.startFrame,
      Math.max(target.startFrame, target.endFrame - 1),
      input.sampleCount,
    );
    return {
      mode: 'clip',
      samples: frames.map((frameIndex) => ({
        frameIndex,
        timeSec: frameToSeconds(frameIndex, work.fps),
        clipId: target.clipId,
        clipTitle: clipTitles.get(target.clipId),
      })),
    };
  }
  if (input.rangeSec) {
    return {
      mode: 'range',
      samples: planRangeSamples(work, timeline, input, { trackKinds, clipTitles }),
    };
  }
  const visualClips = selectVisualClips(timeline, trackKinds);
  if (!visualClips.length) return { mode: 'storyboard', samples: [{ frameIndex: 0, timeSec: 0 }] };

  const totalEndFrame = timeline.clips.reduce((max, c) => Math.max(max, c.endFrame), 1);
  const samples: StoryboardSample[] = [];
  const push: SamplePush = (frameIndex, clipId, sampleRole = 'uniform') => {
    const safeFrame = Math.max(0, Math.min(Math.max(0, totalEndFrame - 1), Math.round(frameIndex)));
    const existing = samples.find((s) => s.frameIndex === safeFrame);
    if (existing) {
      // 短镜的落点可能恰在转场中点，去重时保留接缝诊断。
      if (sampleRole === 'seam_mid' && existing.clipId === clipId) existing.sampleRole = sampleRole;
      return;
    }
    samples.push({
      frameIndex: safeFrame,
      timeSec: frameToSeconds(safeFrame, work.fps),
      clipId,
      clipTitle: clipTitles.get(clipId),
      sampleRole,
    });
  };
  if (input.strategy !== 'uniform') {
    collectReviewSamples(work, visualClips, input.sampleCount, {
      count: () => samples.length,
      push,
    });
    if (samples.length < input.sampleCount)
      collectUniformSamples(visualClips, input.sampleCount, (frame, id) => {
        if (samples.length < input.sampleCount) push(frame, id);
      });
  } else {
    collectUniformSamples(visualClips, input.sampleCount, push);
  }
  samples.sort((a, b) => a.frameIndex - b.frameIndex);
  return { mode: 'storyboard', samples };
}

export interface PreviewClipPlan {
  aspectRatio: AspectRatio;
  widthPx: number;
  heightPx: number;
  fps: number;
  startFrame: number;
  endFrame: number;
  startSec: number;
  endSec: number;
  durationSec: number;
}

function toEven(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** 计算临时预览 MP4 的分辨率、帧率及起止帧窗（自动限制偶数像素和 30 秒上限）。 */
export function planPreviewClipWindow(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  input: VideoToolInput<'preview_canvas'>,
): PreviewClipPlan {
  const cut = input.cutId ? resolveCut(work, input.cutId, timeline) : undefined;
  const aspectRatio = exportAspectRatio(work, cut, input.aspectRatio);
  const portrait = aspectRatio === '9:16';
  const maxEdge = toEven(input.maxEdge);
  const shortEdge = toEven((maxEdge * 9) / 16);
  const widthPx = portrait ? shortEdge : maxEdge;
  const heightPx = portrait ? maxEdge : shortEdge;
  const fps = input.fps;

  const totalTicks = cut ? cutDuration(cut) : timelineDuration(timeline);
  const rate = { numerator: fps, denominator: 1 };
  const clip = input.clipId ? timeline.clips.find((c) => c.clipId === input.clipId) : undefined;
  if (input.clipId && !clip) throw new Error('找不到要预览的片段：' + input.clipId);
  const [start, end] = input.rangeSec ?? [0, ticksToSec(totalTicks)];
  const startTick =
    clip?.range.startTick ?? Math.min(secToTicks(start), Math.max(0, totalTicks - 1));
  const endTick = clip?.range.endTick ?? Math.min(totalTicks, secToTicks(end));
  // 在原始整数刻度上取包含起点的帧和不含终点的帧窗，避免浮点数在整帧处多补一帧。
  const startFrame = tickToFrameFloor(startTick, rate);
  const endFrame = Math.min(
    startFrame + MAX_PREVIEW_CLIP_SECONDS * fps,
    tickToFrameFloor(Math.max(startTick, endTick - 1), rate) + 1,
  );
  return {
    aspectRatio,
    widthPx,
    heightPx,
    fps,
    startFrame,
    endFrame,
    startSec: startFrame / fps,
    endSec: endFrame / fps,
    durationSec: (endFrame - startFrame) / fps,
  };
}
