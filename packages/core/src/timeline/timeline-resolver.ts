import {
  type Clip,
  type ProjectedWorkSchema,
  type ResolvedTimeline,
  type TickRange,
} from '@linetest/contracts';
import { tickRangeToFrameBounds } from './time-math.js';

/** 复用契约的内存作品类型，允许正在审阅的暂存候选。 */
export type ProjectedWork = ReturnType<typeof ProjectedWorkSchema.parse>;

/** 片段具名节点优先于同名旁白词，旁白只从当前采用的候选读取。 */
export function cueOffset(clip: Clip, cueId: string): number | undefined {
  const cue = clip.cues.find((item) => item.id === cueId);
  if (cue) return cue.atTick;
  const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
  if (payload?.kind === 'narration')
    return payload.words.find((word) => word.id === cueId)?.startTick;
}

function resolveAnchoredRange(
  item: Clip,
  byId: ReadonlyMap<string, Clip>,
  ranges: ReadonlyMap<string, TickRange>,
  invalid: ReadonlySet<string>,
): TickRange | undefined {
  if (!item.anchor) return item.range;
  const { targetClipId, cueId, offsetTicks } = item.anchor;
  const target = byId.get(targetClipId);
  const position = ranges.get(targetClipId);
  const offset = target && cueOffset(target, cueId);
  if (!position || offset === undefined || invalid.has(targetClipId)) return undefined;
  const start = BigInt(position.startTick) + BigInt(offset) + BigInt(offsetTicks);
  const end = start + BigInt(item.range.endTick - item.range.startTick);
  if (start < 0n || end > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return { startTick: Number(start), endTick: Number(end) };
}

/** 返回按依赖先后排列的绝对区间；遇到循环或上游失效时保留原区间。 */
export function resolveClipRanges(work: ProjectedWork) {
  const clips = work.tracks.flatMap((track) => track.clips);
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const ranges = new Map<string, TickRange>();
  const invalid = new Set<string>();
  for (const clip of clips) {
    if (ranges.has(clip.id)) continue;
    const path: Clip[] = [];
    const visiting = new Set<string>();
    let current: Clip | undefined = clip;
    while (current && !ranges.has(current.id) && !visiting.has(current.id)) {
      path.push(current);
      visiting.add(current.id);
      current = current.anchor ? byId.get(current.anchor.targetClipId) : undefined;
    }
    for (const item of path.reverse()) {
      const resolved = resolveAnchoredRange(item, byId, ranges, invalid);
      if (!resolved) invalid.add(item.id);
      ranges.set(item.id, resolved ?? item.range);
    }
  }
  return { ranges, invalid };
}

/** 按输入轨道顺序交付半开帧区间；失效项不丢弃，返回原挂靠信息供创作者定位。 */
export function resolveTimeline(work: ProjectedWork): ResolvedTimeline {
  const { ranges, invalid } = resolveClipRanges(work);
  const entries = work.tracks.flatMap(({ id: trackId, clips }) =>
    clips.map((clip) => ({ clip, trackId })),
  );
  const unresolved: ResolvedTimeline['unresolved'] = [];
  const clips = entries.map(({ clip, trackId }) => {
    const range = ranges.get(clip.id) ?? clip.range;
    if (clip.anchor && invalid.has(clip.id)) {
      const { targetClipId, cueId } = clip.anchor;
      unresolved.push({ clipId: clip.id, targetClipId, cueId });
    }
    return {
      clipId: clip.id,
      trackId,
      range: { ...range },
      ...tickRangeToFrameBounds(range, work.fps),
    };
  });
  return { clips, unresolved };
}
