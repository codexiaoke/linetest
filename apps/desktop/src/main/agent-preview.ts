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

export type StoryboardSampleRole =
  'uniform' | 'settled' | 'seam_before' | 'seam_mid' | 'seam_after';

export interface StoryboardSample {
  frameIndex: number;
  timeSec: number;
  clipId?: string | undefined;
  clipTitle?: string | undefined;
  sampleRole?: StoryboardSampleRole | undefined;
}

export interface ReviewDiagnostics {
  readonly longestStaticSec: number;
  readonly transitionOverlapSec: number;
  readonly staticWarnings: string[];
  readonly seamWarnings: string[];
  readonly mobileLegibilityWarnings: string[];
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
  const push = (
    frameIndex: number,
    clipId: string,
    sampleRole: StoryboardSampleRole = 'uniform',
  ) => {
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
    // 叙事审片模式：优先保证每幕动作落稳点（约 78%，避免错过尾拍印章/弹窗），再为每处切点补采样前/中/后帧。
    const transitionByPair = new Map(
      work.transitions.map((t) => [`${t.fromClipId}::${t.toClipId}`, t]),
    );
    const rate = fpsValue(work.fps);
    const seamOffset = Math.max(2, Math.round(rate * 0.2));

    // 第 1 优先级：每幕动作落稳帧
    const settledTargets =
      visualClips.length <= budget
        ? visualClips
        : Array.from({ length: budget }, (_, i) => {
            const idx = Math.min(
              visualClips.length - 1,
              Math.round((i * (visualClips.length - 1)) / Math.max(1, budget - 1)),
            );
            return visualClips[idx];
          }).filter((item): item is (typeof visualClips)[number] => Boolean(item));
    for (const clip of settledTargets) {
      const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
      push(clip.startFrame + Math.floor(span * 0.78), clip.clipId, 'settled');
    }

    // 第 2 优先级：每处相邻切点中点（检验转场重叠/无空白闪帧）
    for (let i = 0; i < visualClips.length - 1 && samples.length < budget; i++) {
      const prev = visualClips[i];
      const next = visualClips[i + 1];
      if (!prev || !next) continue;
      const trans = transitionByPair.get(`${prev.clipId}::${next.clipId}`);
      if (trans && trans.kind !== 'cut' && trans.durationTicks > 0) {
        const durFrames = Math.max(2, Math.round((trans.durationTicks / TICKS_PER_SECOND) * rate));
        const mid =
          next.startFrame < prev.endFrame
            ? Math.round(
                (next.startFrame + Math.min(prev.endFrame, next.startFrame + durFrames)) / 2,
              )
            : Math.max(prev.startFrame, next.startFrame - Math.floor(durFrames / 2));
        push(mid, next.clipId, 'seam_mid');
      } else {
        push(Math.max(prev.startFrame, prev.endFrame - 1), prev.clipId, 'seam_before');
      }
    }

    // 第 3 优先级：若仍有配额，为切点补齐切后落稳帧与长镜头前半段帧（用于检测死静止）
    for (let i = 0; i < visualClips.length - 1 && samples.length < budget; i++) {
      const next = visualClips[i + 1];
      if (!next) continue;
      push(Math.min(next.endFrame - 1, next.startFrame + seamOffset), next.clipId, 'seam_after');
    }
    const longClips = [...visualClips].sort(
      (a, b) => b.endFrame - b.startFrame - (a.endFrame - a.startFrame),
    );
    for (const clip of longClips) {
      if (samples.length >= budget) break;
      const span = Math.max(0, clip.endFrame - 1 - clip.startFrame);
      if (span >= rate * 3) {
        push(clip.startFrame + Math.floor(span * 0.25), clip.clipId, 'uniform');
      }
    }

    samples.sort((a, b) => a.frameIndex - b.frameIndex);
    return { mode: 'storyboard', samples };
  }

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

/** 根据审片模式抽帧结果与时间轴结构，输出静止/PPT风险、切点空白与小屏可读性诊断。 */
export function analyzeReviewDiagnostics(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  samples: readonly StoryboardSample[],
  inspectedFrames: ReadonlyArray<{
    readonly frameIndex: number;
    readonly image?: { readonly mimeType: string; readonly data: string } | undefined;
    readonly issues: ReadonlyArray<{
      readonly kind: string;
      readonly clipId?: string | undefined;
      readonly message: string;
    }>;
  }>,
): ReviewDiagnostics {
  const trackKinds = new Map(work.tracks.map((t) => [t.id, t.kind]));
  const mainClips = timeline.clips
    .filter((c) => trackKinds.get(c.trackId) === 'main')
    .sort((a, b) => a.startFrame - b.startFrame);
  const rate = fpsValue(work.fps);

  const nonCutTransitions = work.transitions.filter((t) => t.kind !== 'cut' && t.durationTicks > 0);
  const transitionOverlapSec =
    Math.round(
      (nonCutTransitions.reduce((sum, t) => sum + t.durationTicks, 0) / TICKS_PER_SECOND) * 100,
    ) / 100;

  const staticWarnings: string[] = [];
  const seamWarnings: string[] = [];
  const mobileLegibilityWarnings: string[] = [];

  if (mainClips.length >= 2 && nonCutTransitions.length === 0) {
    seamWarnings.push(
      `全片共 ${mainClips.length} 幕主画面但挂了 0 处动态转场，容易出现硬切跳屏；建议按动势补充 whip_pan / zoom_through / blur_dissolve 等转场。`,
    );
  }

  // 检查连续多幕版式雷同或单幕过长无节拍变化
  const byFrame = new Map(inspectedFrames.map((f) => [f.frameIndex, f]));
  let longestStaticSec = 0;
  const lastDataByClip = new Map<string, { timeSec: number; data: string }>();
  let consecutiveIdenticalScenes = 0;
  let prevSettledData: string | undefined;

  for (const sample of samples) {
    const frame = byFrame.get(sample.frameIndex);
    if (!frame) continue;

    // 1. 收集小屏/排版可读性告警
    for (const issue of frame.issues) {
      if (
        issue.kind === 'small_text' ||
        issue.kind === 'overflow' ||
        issue.kind === 'overlap' ||
        issue.kind === 'face_occluded'
      ) {
        const tag = sample.clipTitle ? `「${sample.clipTitle}」` : '';
        mobileLegibilityWarnings.push(`${sample.timeSec.toFixed(1)}s ${tag}：${issue.message}`);
      }
      if (
        sample.sampleRole === 'seam_mid' ||
        sample.sampleRole === 'seam_before' ||
        sample.sampleRole === 'seam_after'
      ) {
        if (issue.kind === 'overlap' || issue.kind === 'overflow') {
          seamWarnings.push(`切点 ${sample.timeSec.toFixed(1)}s 出现${issue.message}`);
        }
      }
    }

    // 2. 检测同幕前后帧完全一致（零变化死静止）以及跨幕画面雷同
    const imgData = frame.image?.data;
    if (imgData && sample.clipId) {
      const prevInClip = lastDataByClip.get(sample.clipId);
      if (prevInClip && prevInClip.data === imgData) {
        const span = Math.round((sample.timeSec - prevInClip.timeSec) * 100) / 100;
        if (span > longestStaticSec) longestStaticSec = span;
        if (span >= 3.5) {
          staticWarnings.push(
            `「${sample.clipTitle ?? sample.clipId}」在 ${prevInClip.timeSec.toFixed(1)}s–${sample.timeSec.toFixed(1)}s 之间画面零变化（${span.toFixed(1)}s），建议补充微动效或推进镜头。`,
          );
        }
      }
      lastDataByClip.set(sample.clipId, { timeSec: sample.timeSec, data: imgData });

      if (sample.sampleRole === 'settled') {
        if (prevSettledData && prevSettledData === imgData) {
          consecutiveIdenticalScenes++;
        } else {
          consecutiveIdenticalScenes = 0;
        }
        prevSettledData = imgData;
        if (consecutiveIdenticalScenes >= 1) {
          staticWarnings.push(
            `连续分幕在 ${sample.timeSec.toFixed(1)}s 出现完全相同画面，存在幻灯片重复风险。`,
          );
        }
      }
    }
  }

  // 若单幕时长 > 8s 且没有任何内部镜头/动画提示，给出温和阅读停留参考
  for (const clip of mainClips) {
    const durSec = (clip.endFrame - clip.startFrame) / Math.max(1, rate);
    if (durSec > longestStaticSec && samples.filter((s) => s.clipId === clip.clipId).length < 2) {
      // 仅记录单幕未多点采样的保守估算，不直接判错
      longestStaticSec = Math.max(longestStaticSec, Math.round(Math.min(durSec, 4) * 10) / 10);
    }
  }

  return {
    longestStaticSec,
    transitionOverlapSec,
    staticWarnings: [...new Set(staticWarnings)].slice(0, 8),
    seamWarnings: [...new Set(seamWarnings)].slice(0, 8),
    mobileLegibilityWarnings: [...new Set(mobileLegibilityWarnings)].slice(0, 8),
  };
}
