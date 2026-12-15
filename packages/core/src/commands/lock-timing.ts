import type { AnchorSpec, Clip } from '@linetest/contracts';
import { cueOffset, resolveClipRanges, type ProjectedWork } from '../timeline/timeline-resolver.js';

/** 定稿时间从同一份时间轴解析结果派生；挂靠失效与恰好回退到相同刻度必须区分。 */
function timingIndex(work: ProjectedWork) {
  const { ranges, invalid } = resolveClipRanges(work);
  const clips = new Map(
    work.tracks.flatMap((track) =>
      track.clips.map((clip) => [clip.id, { clip, trackId: track.id }] as const),
    ),
  );
  function anchorTick(anchor: AnchorSpec) {
    const target = clips.get(anchor.targetClipId)?.clip;
    const range = ranges.get(anchor.targetClipId);
    if (!target || !range || invalid.has(target.id)) return;
    const cue = cueOffset(target, anchor.cueId);
    if (cue !== undefined) return range.startTick + cue + anchor.offsetTicks;
  }
  return { clips, ranges, invalid, anchorTick };
}

function anchorIdentity(anchor?: AnchorSpec) {
  return anchor && [anchor.targetClipId, anchor.cueId, anchor.offsetTicks];
}

/** 每项只记录影响播放时间和身份的字段；整段锁也保护镜头内独立挂靠到外部的动作与特效。 */
function lockedTimings(clip: Clip, index: ReturnType<typeof timingIndex>) {
  const result = new Map<string | undefined, object[]>();
  const entry = index.clips.get(clip.id);
  const range = index.ranges.get(clip.id);
  if (!entry || !range) return result;
  const { clip: owner, trackId } = entry;
  const unresolved = index.invalid.has(owner.id);
  const { startTick, endTick } = range;
  const placement = {
    trackId,
    startTick,
    endTick,
    unresolved,
    anchor: anchorIdentity(owner.anchor),
  };
  if (clip.locks.locked) result.set(undefined, [placement]);
  for (const id of clip.locks.elementIds) result.set(id, []);

  function record(id: string, target: string | undefined, value: object) {
    result.get(undefined)?.push(value);
    result.get(id)?.push(value);
    if (target !== undefined && target !== id) result.get(target)?.push(value);
  }
  function timing(anchor: AnchorSpec | undefined, offset: number, duration: number) {
    const origin = anchor ? index.anchorTick(anchor) : placement.startTick;
    if (origin === undefined) return { trackId, unresolved, anchor: anchorIdentity(anchor) };
    const startTick = origin + offset;
    const endTick = startTick + duration;
    // 同时比较触发时间及与宿主窗口的交集。裁掉短特效结束后的空白可以放行。
    const from = Math.max(startTick, placement.startTick);
    const to = Math.min(endTick, placement.endTick);
    const visible =
      duration === 0
        ? from === startTick && startTick < placement.endTick
        : from < to && { startTick: from, endTick: to };
    return { trackId, unresolved, anchor: anchorIdentity(anchor), startTick, endTick, visible };
  }
  for (const take of owner.takes) {
    if (take.payload.kind !== 'primitive_scene') continue;
    const active = owner.activeTakeId === take.id;
    for (const object of take.payload.objects)
      record(object.id, undefined, { objectId: object.id, takeId: take.id, active, placement });
    for (const action of take.payload.actions) {
      const at = action.timing;
      record(action.id, action.targetId, {
        actionId: action.id,
        takeId: take.id,
        active,
        time: timing(
          'anchor' in at ? at.anchor : undefined,
          'atTick' in at ? at.atTick : 0,
          action.durationTicks,
        ),
      });
    }
  }
  for (const effect of owner.effects)
    record(effect.id, effect.targetElementId, {
      effectId: effect.id,
      time: timing(
        effect.anchor,
        effect.range.startTick,
        effect.range.endTick - effect.range.startTick,
      ),
    });
  return result;
}

export function* changedLockTimings(before: ProjectedWork, after: ProjectedWork) {
  const locked = before.tracks.flatMap((t) =>
    t.clips.filter((c) => c.locks.locked || c.locks.elementIds.length),
  );
  if (!locked.length) return;
  const previous = timingIndex(before),
    next = timingIndex(after);
  for (const clip of locked) {
    const current = lockedTimings(clip, next);
    for (const [id, timing] of lockedTimings(clip, previous)) {
      if (JSON.stringify(timing) !== JSON.stringify(current.get(id)))
        yield id === undefined ? { clipId: clip.id } : { clipId: clip.id, elementId: id };
    }
  }
}
