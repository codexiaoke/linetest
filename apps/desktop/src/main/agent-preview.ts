import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PreviewBranches,
  TICKS_PER_SECOND,
  type AspectRatio,
  type RationalFps,
  type ResolvedTimeline,
  type WorkDocument,
} from '@linetest/contracts';
import { cutDuration, resolveCut, timelineDuration } from '@linetest/core';
import { exportAspectRatio } from './cut-export.js';
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';

/** 供智能体只读审看的临时预览目录，位于作品沙箱内且由 AcpPolicy 禁止写入。 */
export const AGENT_PREVIEW_DIR = '.linetest/agent-preview';
/** 自动保留最近 N 份临时预览文件，避免长会话撑占磁盘。 */
export const MAX_AGENT_PREVIEW_FILES = 12;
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

/** 清理超出保留上限的旧临时预览文件（按修改时间保留最新文件）。 */
export function pruneAgentPreviews(workDirectory: string, maxKeep = MAX_AGENT_PREVIEW_FILES): void {
  let dir: string;
  try {
    dir = workPath(workDirectory, AGENT_PREVIEW_DIR);
  } catch {
    return;
  }
  let entries: { path: string; mtimeMs: number }[];
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => {
        const full = join(dir, entry.name);
        return { path: full, mtimeMs: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return;
  }
  for (const stale of entries.slice(Math.max(0, maxKeep))) {
    rmSync(stale.path, { force: true });
  }
}

/** 将动态胶片大图原子写入作品内 `.linetest/agent-preview/` 并返回相对路径。 */
export function writeAgentPreviewImage(
  workDirectory: string,
  prefix: string,
  image: { mimeType: 'image/png' | 'image/jpeg'; data: string },
): string {
  const dir = workPath(workDirectory, AGENT_PREVIEW_DIR);
  mkdirSync(dir, { recursive: true });
  const ext = image.mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const fileName = `${prefix}-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`;
  const relativePath = `${AGENT_PREVIEW_DIR}/${fileName}`;
  const fullPath = workPath(workDirectory, relativePath);
  createFileAtomic(fullPath, Buffer.from(image.data, 'base64'));
  pruneAgentPreviews(workDirectory);
  return relativePath;
}

/** 为临时预览 MP4 分配作品内安全路径，并预先清理超额旧文件。 */
export function allocateAgentPreviewMp4(
  workDirectory: string,
  prefix = 'preview',
): { relativePath: string; fullPath: string } {
  const dir = workPath(workDirectory, AGENT_PREVIEW_DIR);
  mkdirSync(dir, { recursive: true });
  pruneAgentPreviews(workDirectory, MAX_AGENT_PREVIEW_FILES - 1);
  const fileName = `${prefix}-${Date.now()}-${randomUUID().slice(0, 6)}.mp4`;
  const relativePath = `${AGENT_PREVIEW_DIR}/${fileName}`;
  return { relativePath, fullPath: workPath(workDirectory, relativePath) };
}

export interface StoryboardSample {
  frameIndex: number;
  timeSec: number;
  clipId?: string | undefined;
  clipTitle?: string | undefined;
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

  const findVisualClipAt = (frameIndex: number) => {
    const matching = timeline.clips.filter(
      (c) => frameIndex >= c.startFrame && frameIndex < Math.max(c.startFrame + 1, c.endFrame),
    );
    return (
      matching.find((c) => trackKinds.get(c.trackId) === 'main') ??
      matching.find((c) => trackKinds.get(c.trackId) === 'overlay') ??
      matching[0]
    );
  };

  if (input.clipId) {
    const target = timeline.clips.find((c) => c.clipId === input.clipId);
    if (!target) throw new Error('找不到要抽检的片段：' + input.clipId);
    const end = Math.max(target.startFrame, target.endFrame - 1);
    const frames = uniformFrames(target.startFrame, end, input.sampleCount);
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

  const totalEndFrame = timeline.clips.reduce((max, c) => Math.max(max, c.endFrame), 1);

  if (input.startSec !== undefined || input.endSec !== undefined) {
    const maxEndFrame = Math.max(0, totalEndFrame - 1);
    const startFrame = Math.min(maxEndFrame, secondsToFrame(input.startSec ?? 0, work.fps));
    const requestedEnd =
      input.endSec !== undefined
        ? Math.max(startFrame, secondsToFrame(input.endSec, work.fps) - 1)
        : maxEndFrame;
    const endFrame = Math.min(maxEndFrame, requestedEnd);
    const frames = uniformFrames(startFrame, endFrame, input.sampleCount);
    return {
      mode: 'range',
      samples: frames.map((frameIndex) => {
        const hit = findVisualClipAt(frameIndex);
        return {
          frameIndex,
          timeSec: frameToSeconds(frameIndex, work.fps),
          ...(hit ? { clipId: hit.clipId, clipTitle: clipTitles.get(hit.clipId) } : {}),
        };
      }),
    };
  }

  // 全片分镜总检：优先按主画轨镜头均匀采样，让模型一眼扫清全片每一幕的入场、主体与收尾。
  const mainClips = timeline.clips
    .filter((c) => trackKinds.get(c.trackId) === 'main')
    .sort((a, b) => a.startFrame - b.startFrame);
  const visualClips =
    mainClips.length > 0
      ? mainClips
      : timeline.clips
          .filter((c) => trackKinds.get(c.trackId) === 'overlay')
          .sort((a, b) => a.startFrame - b.startFrame);

  if (!visualClips.length) {
    return { mode: 'storyboard', samples: [{ frameIndex: 0, timeSec: 0 }] };
  }

  const budget = input.sampleCount;
  const samples: StoryboardSample[] = [];
  const seen = new Set<number>();
  const push = (frameIndex: number, clipId: string) => {
    if (seen.has(frameIndex)) return;
    seen.add(frameIndex);
    samples.push({
      frameIndex,
      timeSec: frameToSeconds(frameIndex, work.fps),
      clipId,
      clipTitle: clipTitles.get(clipId),
    });
  };

  if (visualClips.length <= budget) {
    // 每幕至少 1 帧，多余配额平均补入较长镜头的开头/结尾，让动效演变更清晰。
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
    for (let i = 0; i < visualClips.length; i++) {
      const clip = visualClips[i];
      if (!clip) continue;
      const count = perClip[i] ?? 1;
      const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
      if (count === 1) {
        push(clip.startFrame + Math.floor(span * 0.45), clip.clipId);
      } else {
        // 避免贴死第 0 帧空白或转场尾帧：在 [15%, 85%] 区间均匀采样。
        const innerStart = clip.startFrame + Math.floor(span * 0.15);
        const innerEnd = Math.max(innerStart, clip.startFrame + Math.floor(span * 0.85));
        for (const frame of uniformFrames(innerStart, innerEnd, count)) {
          push(frame, clip.clipId);
        }
      }
    }
  } else {
    for (let i = 0; i < budget; i++) {
      const index = Math.min(
        visualClips.length - 1,
        Math.round((i * (visualClips.length - 1)) / Math.max(1, budget - 1)),
      );
      const clip = visualClips[index];
      if (!clip) continue;
      const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
      push(clip.startFrame + Math.floor(span * 0.45), clip.clipId);
    }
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
