import type {
  AssetRecord,
  AssetUnderstanding,
  Clip,
  MediaPayload,
  RationalFps,
  TickRange,
  WorkDocument,
} from '@linetest/contracts';
import {
  frameToTickRange,
  resolveTimeline,
  tickRangeToFrameBounds,
  tickToFrameFloor,
} from '@linetest/core';
import type { CompositionSource } from '../analysis/composition-audit.js';

type Shot = AssetUnderstanding['shots'][number];

interface CoverCandidateItem {
  readonly atTick: number;
  readonly reason: string;
  readonly score: number;
  readonly alternate: boolean;
}

function scoreShotQuality(shot: Shot | undefined, reasons: string[]): number {
  const grade = shot?.quality?.grade;
  if (grade === 'good') {
    reasons.push('画质良好');
    return 4;
  }
  return grade === 'bad' ? -8 : 0;
}

function scoreShotComposition(shot: Shot | undefined, reasons: string[]): number {
  let score = 0;
  const composition = shot?.composition;
  if (composition?.faceCount || composition?.subjects.length) {
    reasons.push(composition.faceCount ? '有人脸' : '有主体');
    score += 2;
  }
  const space = composition?.emptyArea;
  if (space && space.width >= 0.4 && space.height >= 0.2) {
    reasons.push('有标题留白');
    score += 2;
  }
  return score;
}

function rank(shot?: Shot) {
  const reasons: string[] = [];
  const score = scoreShotQuality(shot, reasons) + scoreShotComposition(shot, reasons);
  const fallback = shot?.quality?.grade === 'bad' ? '画质较差，建议复核' : '片段内取帧，建议复核';
  return {
    score,
    reason: reasons.join('、') || fallback,
  };
}

/** 将已采用素材的源镜头与实际取段相交。循环只取第一轮，避免重复推荐同一个画面。 */
function shotsOnTimeline(
  range: TickRange,
  media: MediaPayload,
  source: AssetUnderstanding,
  fps: RationalFps,
) {
  const p = media.playback;
  if (p?.mode === 'freeze') {
    const tick = frameToTickRange(p.sourceFrame, fps).startTick;
    return [{ ...range, shot: source.shots.find((s) => s.startTick <= tick && tick < s.endTick) }];
  }
  const origin = media.implicitPlaybackOrigin;
  const selection = origin ? undefined : media.sourceRange;
  const first = selection?.startTick ?? 0;
  const last = selection?.endTick ?? source.durationTicks ?? source.shots.at(-1)?.endTick ?? 0;
  const toTimeline = (tick: number) =>
    range.startTick +
    Math.ceil((p?.reverse ? last - tick : tick - first) / (p?.speed ?? 1)) -
    (origin?.offsetTicks ?? 0);
  return source.shots.flatMap((shot) => {
    const start = Math.max(first, shot.startTick);
    const end = Math.min(last, shot.endTick);
    if (start >= end) return [];
    const startTick = Math.max(range.startTick, toTimeline(p?.reverse ? end : start));
    const endTick = Math.min(range.endTick, toTimeline(p?.reverse ? start : end));
    return startTick < endTick ? [{ startTick, endTick, shot }] : [];
  });
}

function sampleSegmentCandidates(
  segment: { startTick: number; endTick: number; shot?: Shot | undefined },
  fps: RationalFps,
): CoverCandidateItem[] {
  const { startTick, endTick, shot } = segment;
  const { score, reason } = rank(shot);
  const bounds = tickRangeToFrameBounds({ startTick, endTick }, fps);
  const items: CoverCandidateItem[] = [];
  for (const fraction of [0.5, 0.25, 0.75]) {
    const middle = startTick + Math.floor((endTick - startTick) * fraction);
    const frame = Math.max(bounds.startFrame, tickToFrameFloor(middle, fps));
    if (frame >= bounds.endFrame) continue;
    const atTick = frameToTickRange(frame, fps).startTick;
    items.push({ atTick, reason, score, alternate: fraction !== 0.5 });
  }
  return items;
}

function collectClipCandidates(input: {
  clip: Clip;
  range: TickRange;
  fps: RationalFps;
  assets: ReadonlyMap<string, AssetRecord>;
  analysis?: CompositionSource | undefined;
}): CoverCandidateItem[] {
  const { clip, range, fps, assets, analysis } = input;
  const media = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  const source = media?.kind === 'media' ? analysis?.understanding(media.assetId) : undefined;
  const shots =
    source && media?.kind === 'media' && source.sha256 === assets.get(media.assetId)?.sha256
      ? shotsOnTimeline(range, media, source, fps)
      : [];
  const segments = shots.length ? shots : [{ ...range, shot: undefined }];
  return segments.flatMap((segment) => sampleSegmentCandidates(segment, fps));
}

function selectTopCandidates(candidates: CoverCandidateItem[]) {
  candidates.sort(
    (a, b) => Number(a.alternate) - Number(b.alternate) || b.score - a.score || a.atTick - b.atTick,
  );
  const result: Array<{ atTick: number; reason: string }> = [];
  const used = new Set<number>();
  for (const { atTick, reason, alternate } of candidates) {
    if (result.length === 5 || (alternate && result.length >= 3)) break;
    if (used.has(atTick)) continue;
    used.add(atTick);
    result.push({ atTick, reason });
  }
  return result;
}

/** 只读已核验的分析。优先不同镜头的中间帧，不足三张才用同镜头的其他可见帧补足。 */
export function coverCandidates(work: WorkDocument, analysis?: CompositionSource) {
  const timeline = resolveTimeline(work);
  const ranges = new Map(timeline.clips.map((c) => [c.clipId, c]));
  const assets = new Map(work.assets.map((a) => [a.id, a]));
  const targetKind = work.tracks.some((t) => t.kind === 'main' && t.clips.length)
    ? 'main'
    : 'overlay';
  const candidates: CoverCandidateItem[] = [];
  for (const track of work.tracks) {
    if (track.kind !== targetKind) continue;
    for (const clip of track.clips) {
      const timing = ranges.get(clip.id);
      if (!timing) continue;
      candidates.push(
        ...collectClipCandidates({ clip, range: timing.range, fps: work.fps, assets, analysis }),
      );
    }
  }
  return selectTopCandidates(candidates);
}
