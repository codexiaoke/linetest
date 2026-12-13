import type {
  AssetUnderstanding,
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
import type { CompositionSource } from './composition-audit.js';

type Shot = AssetUnderstanding['shots'][number];

function rank(shot?: Shot) {
  const reasons: string[] = [];
  let score = 0;
  if (shot?.quality?.grade === 'good') {
    reasons.push('画质良好');
    score += 4;
  } else if (shot?.quality?.grade === 'bad') score -= 8;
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
  return {
    score,
    reason:
      reasons.join('、') ||
      (shot?.quality?.grade === 'bad' ? '画质较差，建议复核' : '片段内取帧，建议复核'),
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

/** 只读已核验的分析。优先不同镜头的中间帧，不足三张才用同镜头的其他可见帧补足。 */
export function coverCandidates(work: WorkDocument, analysis?: CompositionSource) {
  const timeline = resolveTimeline(work);
  const ranges = new Map(timeline.clips.map((c) => [c.clipId, c]));
  const assets = new Map(work.assets.map((a) => [a.id, a]));
  const main = work.tracks.some((t) => t.kind === 'main' && t.clips.length);
  const candidates = [];
  for (const track of work.tracks) {
    if (track.kind !== (main ? 'main' : 'overlay')) continue;
    for (const clip of track.clips) {
      const timing = ranges.get(clip.id);
      if (!timing) continue;
      const media = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      const source = media?.kind === 'media' ? analysis?.understanding(media.assetId) : undefined;
      const shots =
        source && media?.kind === 'media' && source.sha256 === assets.get(media.assetId)?.sha256
          ? shotsOnTimeline(timing.range, media, source, work.fps)
          : [];
      if (!shots.length) shots.push({ ...timing.range, shot: undefined });
      for (const { startTick, endTick, shot } of shots) {
        const { score, reason } = rank(shot);
        const bounds = tickRangeToFrameBounds({ startTick, endTick }, work.fps);
        for (const fraction of [0.5, 0.25, 0.75]) {
          const middle = startTick + Math.floor((endTick - startTick) * fraction);
          const frame = Math.max(bounds.startFrame, tickToFrameFloor(middle, work.fps));
          if (frame >= bounds.endFrame) continue;
          const atTick = frameToTickRange(frame, work.fps).startTick;
          candidates.push({ atTick, reason, score, alternate: fraction !== 0.5 });
        }
      }
    }
  }
  candidates.sort(
    (a, b) => Number(a.alternate) - Number(b.alternate) || b.score - a.score || a.atTick - b.atTick,
  );
  const result = [];
  const used = new Set<number>();
  for (const { atTick, reason, alternate } of candidates) {
    if (result.length === 5 || (alternate && result.length >= 3)) break;
    if (used.has(atTick)) continue;
    used.add(atTick);
    result.push({ atTick, reason });
  }
  return result;
}
