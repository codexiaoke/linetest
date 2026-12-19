import {
  TICKS_PER_SECOND,
  type RationalFps,
  type ResolvedTimeline,
  type WorkDocument,
} from '@linetest/contracts';
import { findMainTrackGaps, formatMainTrackGapMessage } from '../../domains/export/index.js';
import { reviewWindows } from './agent-preview-transitions.js';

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

export interface InspectedReviewFrame {
  readonly frameIndex: number;
  readonly image?: { readonly mimeType: string; readonly data: string } | undefined;
  readonly issues: ReadonlyArray<{
    readonly kind: string;
    readonly clipId?: string | undefined;
    readonly message: string;
  }>;
}

const LEGIBILITY_KINDS = new Set(['small_text', 'overflow', 'overlap', 'face_occluded']);
const SEAM_ROLES = new Set(['seam_mid', 'seam_before', 'seam_after']);

function fpsValue(fps: RationalFps): number {
  return fps.denominator > 0 ? fps.numerator / fps.denominator : 30;
}

function collectIssueWarnings(
  sample: StoryboardSample,
  issues: InspectedReviewFrame['issues'],
  mobileLegibilityWarnings: string[],
  seamWarnings: string[],
) {
  const isSeam = sample.sampleRole !== undefined && SEAM_ROLES.has(sample.sampleRole);
  for (const issue of issues) {
    if (LEGIBILITY_KINDS.has(issue.kind)) {
      const tag = sample.clipTitle ? `「${sample.clipTitle}」` : '';
      mobileLegibilityWarnings.push(`${sample.timeSec.toFixed(1)}s ${tag}：${issue.message}`);
    }
    if (isSeam && (issue.kind === 'overlap' || issue.kind === 'overflow')) {
      seamWarnings.push(`切点 ${sample.timeSec.toFixed(1)}s 出现${issue.message}`);
    }
  }
}

interface StaticTracker {
  longestStaticSec: number;
  consecutiveIdenticalScenes: number;
  prevSettledData: string | undefined;
  readonly lastDataByClip: Map<string, { timeSec: number; data: string }>;
  readonly staticWarnings: string[];
}

function recordFrameImageSimilarity(
  sample: StoryboardSample,
  imgData: string,
  tracker: StaticTracker,
) {
  if (!sample.clipId) return;
  const prevInClip = tracker.lastDataByClip.get(sample.clipId);
  if (prevInClip && prevInClip.data === imgData) {
    const span = Math.round((sample.timeSec - prevInClip.timeSec) * 100) / 100;
    if (span > tracker.longestStaticSec) tracker.longestStaticSec = span;
    if (span >= 3.5) {
      tracker.staticWarnings.push(
        `「${sample.clipTitle ?? sample.clipId}」在 ${prevInClip.timeSec.toFixed(1)}s–${sample.timeSec.toFixed(1)}s 之间画面零变化（${span.toFixed(1)}s），建议补充微动效或推进镜头。`,
      );
    }
  }
  tracker.lastDataByClip.set(sample.clipId, { timeSec: sample.timeSec, data: imgData });

  if (sample.sampleRole !== 'settled') return;
  tracker.consecutiveIdenticalScenes =
    tracker.prevSettledData && tracker.prevSettledData === imgData
      ? tracker.consecutiveIdenticalScenes + 1
      : 0;
  tracker.prevSettledData = imgData;
  if (tracker.consecutiveIdenticalScenes >= 1) {
    tracker.staticWarnings.push(
      `连续分幕在 ${sample.timeSec.toFixed(1)}s 出现完全相同画面，存在幻灯片重复风险。`,
    );
  }
}

function estimateSingleSampleStaticSec(
  mainClips: ResolvedTimeline['clips'],
  samples: readonly StoryboardSample[],
  rate: number,
  currentLongest: number,
): number {
  let longest = currentLongest;
  for (const clip of mainClips) {
    const durSec = (clip.endFrame - clip.startFrame) / Math.max(1, rate);
    if (durSec > longest && samples.filter((s) => s.clipId === clip.clipId).length < 2) {
      // 仅记录单幕未多点采样的保守估算，不直接判错
      longest = Math.max(longest, Math.round(Math.min(durSec, 4) * 10) / 10);
    }
  }
  return longest;
}

/** 根据审片模式抽帧结果与时间轴结构，输出静止/PPT风险、切点空白与小屏可读性诊断。 */
export function analyzeReviewDiagnostics(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  samples: readonly StoryboardSample[],
  inspectedFrames: readonly InspectedReviewFrame[],
): ReviewDiagnostics {
  const trackKinds = new Map(work.tracks.map((t) => [t.id, t.kind]));
  const mainClips = timeline.clips
    .filter((c) => trackKinds.get(c.trackId) === 'main')
    .sort((a, b) => a.startFrame - b.startFrame);
  const nonCutTransitions = reviewWindows(work, timeline);
  const transitionOverlapSec =
    Math.round(
      (nonCutTransitions.reduce((sum, t) => sum + t.durationTicks, 0) / TICKS_PER_SECOND) * 100,
    ) / 100;

  const seamWarnings: string[] = [];
  const mobileLegibilityWarnings: string[] = [];
  if (mainClips.length >= 2 && nonCutTransitions.length === 0) {
    seamWarnings.push(
      `全片共 ${mainClips.length} 幕主画面但挂了 0 处动态转场，容易出现硬切跳屏；建议按动势补充 whip_pan / zoom_through / blur_dissolve 等转场。`,
    );
  }
  for (const gap of findMainTrackGaps(work, timeline)) {
    seamWarnings.push(formatMainTrackGapMessage(gap));
  }

  const byFrame = new Map(inspectedFrames.map((f) => [f.frameIndex, f]));
  const tracker: StaticTracker = {
    longestStaticSec: 0,
    consecutiveIdenticalScenes: 0,
    prevSettledData: undefined,
    lastDataByClip: new Map(),
    staticWarnings: [],
  };

  for (const sample of samples) {
    const frame = byFrame.get(sample.frameIndex);
    if (!frame) continue;
    collectIssueWarnings(sample, frame.issues, mobileLegibilityWarnings, seamWarnings);
    if (frame.image?.data) recordFrameImageSimilarity(sample, frame.image.data, tracker);
  }

  const longestStaticSec = estimateSingleSampleStaticSec(
    mainClips,
    samples,
    fpsValue(work.fps),
    tracker.longestStaticSec,
  );

  return {
    longestStaticSec,
    transitionOverlapSec,
    staticWarnings: [...new Set(tracker.staticWarnings)].slice(0, 8),
    seamWarnings: [...new Set(seamWarnings)].slice(0, 8),
    mobileLegibilityWarnings: [...new Set(mobileLegibilityWarnings)].slice(0, 8),
  };
}
