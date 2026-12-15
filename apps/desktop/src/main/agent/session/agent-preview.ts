import {
  PreviewBranches,
  TICKS_PER_SECOND,
  type AspectRatio,
  type RationalFps,
  type ResolvedTimeline,
  type WorkDocument,
} from '@linetest/contracts';
import { cutDuration, resolveCut, timelineDuration } from '@linetest/core';
import { exportAspectRatio } from '../../domains/export/index.js';
import {
  analyzeReviewDiagnostics,
  type InspectedReviewFrame,
  type ReviewDiagnostics,
  type StoryboardSample,
  type StoryboardSampleRole,
} from './agent-preview-diagnostics.js';
import {
  AGENT_PREVIEW_DIR,
  MAX_AGENT_PREVIEW_FILES,
  allocateAgentPreviewMp4,
  pruneAgentPreviews,
  writeAgentPreviewImage,
} from './agent-preview-files.js';

export {
  AGENT_PREVIEW_DIR,
  MAX_AGENT_PREVIEW_FILES,
  allocateAgentPreviewMp4,
  analyzeReviewDiagnostics,
  pruneAgentPreviews,
  writeAgentPreviewImage,
  type InspectedReviewFrame,
  type ReviewDiagnostics,
  type StoryboardSample,
  type StoryboardSampleRole,
};

/** 单次临时 MP4 预览片段时长上限（秒）。 */
export const MAX_PREVIEW_CLIP_SECONDS = 30;

function fpsValue(fps: RationalFps): number {
  return fps.denominator > 0 ? fps.numerator / fps.denominator : 30;
}

function secondsToFrame(seconds: number, fps: RationalFps): number {
  return Math.max(0, Math.round(seconds * fpsValue(fps)));
}

function frameToSeconds(frameIndex: number, fps: RationalFps): number {
  const rate = fpsValue(fps);
  return rate > 0 ? Math.round((frameIndex / rate) * 1000) / 1000 : 0;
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
  const rate = fpsValue(work.fps);
  for (let i = 0; i < visualClips.length - 1 && collector.count() < budget; i++) {
    const prev = visualClips[i];
    const next = visualClips[i + 1];
    if (!prev || !next) continue;
    const trans = transitionByPair.get(`${prev.clipId}::${next.clipId}`);
    if (trans && trans.kind !== 'cut' && trans.durationTicks > 0) {
      const durFrames = Math.max(2, Math.round((trans.durationTicks / TICKS_PER_SECOND) * rate));
      const mid =
        next.startFrame < prev.endFrame
          ? Math.round((next.startFrame + Math.min(prev.endFrame, next.startFrame + durFrames)) / 2)
          : Math.max(prev.startFrame, next.startFrame - Math.floor(durFrames / 2));
      collector.push(mid, next.clipId, 'seam_mid');
    } else {
      collector.push(Math.max(prev.startFrame, prev.endFrame - 1), prev.clipId, 'seam_before');
    }
  }
}

function collectReviewSamples(
  work: WorkDocument,
  visualClips: readonly ResolvedClip[],
  budget: number,
  collector: { count: () => number; push: SamplePush },
) {
  const rate = fpsValue(work.fps);
  const seamOffset = Math.max(2, Math.round(rate * 0.2));
  // 第 1 优先级：每幕动作落稳点（约 78%，避免错过尾拍印章/弹窗）
  for (const clip of pickDistributedClips(visualClips, budget)) {
    const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
    collector.push(clip.startFrame + Math.floor(span * 0.78), clip.clipId, 'settled');
  }
  // 第 2 优先级：每处相邻切点中点（检验转场重叠/无空白闪帧）
  addReviewSeamSamples(work, visualClips, budget, collector);
  // 第 3 优先级：补齐切后落稳帧与长镜头前半段帧（用于检测死静止）
  for (let i = 0; i < visualClips.length - 1 && collector.count() < budget; i++) {
    const next = visualClips[i + 1];
    if (next)
      collector.push(
        Math.min(next.endFrame - 1, next.startFrame + seamOffset),
        next.clipId,
        'seam_after',
      );
  }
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
  input: ReturnType<typeof PreviewBranches.storyboard.input.parse>,
  meta: { trackKinds: ReadonlyMap<string, string>; clipTitles: ReadonlyMap<string, string> },
): StoryboardSample[] {
  const totalEndFrame = timeline.clips.reduce((max, c) => Math.max(max, c.endFrame), 1);
  const maxEndFrame = Math.max(0, totalEndFrame - 1);
  const startFrame = Math.min(maxEndFrame, secondsToFrame(input.startSec ?? 0, work.fps));
  const requestedEnd =
    input.endSec !== undefined
      ? Math.max(startFrame, secondsToFrame(input.endSec, work.fps) - 1)
      : maxEndFrame;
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
  input: ReturnType<typeof PreviewBranches.storyboard.input.parse>,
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
  if (input.startSec !== undefined || input.endSec !== undefined) {
    return {
      mode: 'range',
      samples: planRangeSamples(work, timeline, input, { trackKinds, clipTitles }),
    };
  }
  const visualClips = selectVisualClips(timeline, trackKinds);
  if (!visualClips.length) return { mode: 'storyboard', samples: [{ frameIndex: 0, timeSec: 0 }] };

  const totalEndFrame = timeline.clips.reduce((max, c) => Math.max(max, c.endFrame), 1);
  const samples: StoryboardSample[] = [];
  const seen = new Set<number>();
  const push: SamplePush = (frameIndex, clipId, sampleRole = 'uniform') => {
    const safeFrame = Math.max(0, Math.min(Math.max(0, totalEndFrame - 1), Math.round(frameIndex)));
    if (seen.has(safeFrame)) return;
    seen.add(safeFrame);
    samples.push({
      frameIndex: safeFrame,
      timeSec: frameToSeconds(safeFrame, work.fps),
      clipId,
      clipTitle: clipTitles.get(clipId),
      sampleRole,
    });
  };
  if (input.strategy === 'review') {
    collectReviewSamples(work, visualClips, input.sampleCount, {
      count: () => samples.length,
      push,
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
  input: ReturnType<typeof PreviewBranches.video.input.parse>,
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
  const totalSec = Math.max(1 / fps, totalTicks / TICKS_PER_SECOND);

  let startSec: number;
  let endSec: number;
  if (input.clipId) {
    const clip = timeline.clips.find((c) => c.clipId === input.clipId);
    if (!clip) throw new Error('找不到要预览的片段：' + input.clipId);
    startSec = clip.range.startTick / TICKS_PER_SECOND;
    endSec = Math.max(startSec + 1 / fps, clip.range.endTick / TICKS_PER_SECOND);
  } else {
    startSec = Math.min(Math.max(0, input.startSec ?? 0), Math.max(0, totalSec - 1 / fps));
    endSec = Math.min(totalSec, input.endSec ?? totalSec);
  }

  if (endSec <= startSec) endSec = Math.min(totalSec, startSec + 1 / fps);
  if (endSec - startSec > MAX_PREVIEW_CLIP_SECONDS) {
    endSec = startSec + MAX_PREVIEW_CLIP_SECONDS;
  }

  const startFrame = Math.max(0, Math.floor(startSec * fps));
  const endFrame = Math.max(startFrame + 1, Math.ceil(endSec * fps));
  const actualStartSec = Math.round((startFrame / fps) * 1000) / 1000;
  const actualEndSec = Math.round((endFrame / fps) * 1000) / 1000;

  return {
    aspectRatio,
    widthPx,
    heightPx,
    fps,
    startFrame,
    endFrame,
    startSec: actualStartSec,
    endSec: actualEndSec,
    durationSec: Math.round((actualEndSec - actualStartSec) * 1000) / 1000,
  };
}
