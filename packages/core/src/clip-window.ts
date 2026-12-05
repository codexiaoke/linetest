import type { AnchorSpec, Clip, MediaPayload, TickRange, WorkCommand } from '@linetest/contracts';
import { cueOffset, resolveClipRanges, type ProjectedWork } from './timeline-resolver.js';

/** 节点、词和特效均使用片段局部 Tick。裁剪交集后将原点平移到新入点。 */
function intersect(range: TickRange, start: number, end: number): TickRange | undefined {
  const startTick = Math.max(range.startTick, start) - start;
  const endTick = Math.min(range.endTick, end) - start;
  return startTick < endTick ? { startTick, endTick } : undefined;
}

function cropMedia(payload: MediaPayload, start: number, end: number, oldDuration: number) {
  const source = payload.sourceRange;
  const playback = payload.playback;
  // 定格按源帧寻址，循环使用原始循环区间；只有线性播放能直接裁剪源区间。
  if (!source || playback?.mode === 'freeze' || playback?.loop) return;
  const speed = playback?.speed ?? 1;
  // 两段从同一源入点计算切点，避免分数倍速各自舍入导致漏掉或重复一个 Tick。
  const sourceAt = (localTick: number) => {
    if (localTick === oldDuration) return playback?.reverse ? source.startTick : source.endTick;
    const offset = Math.round(localTick * speed);
    return playback?.reverse ? source.endTick - offset : source.startTick + offset;
  };
  payload.sourceRange = playback?.reverse
    ? { startTick: sourceAt(end), endTick: sourceAt(start) }
    : { startTick: sourceAt(start), endTick: sourceAt(end) };
}

/** 裁剪给定窗口。旁白音频和自定义组件没有源起点字段，此处只调整可表达的局部时间。 */
export function cropClipWindow(clip: Clip, oldRange: TickRange, nextRange: TickRange): void {
  const start = nextRange.startTick - oldRange.startTick;
  const end = nextRange.endTick - oldRange.startTick;
  clip.cues = clip.cues
    .filter((cue) => cue.atTick >= start && cue.atTick < end)
    .map((cue) => ({ ...cue, atTick: cue.atTick - start }));
  for (const { payload } of clip.takes) {
    if (payload.kind === 'narration') {
      payload.words = payload.words.flatMap((word) => {
        const range = intersect(word, start, end);
        return range ? [{ ...word, ...range }] : [];
      });
    } else if (payload.kind === 'media')
      cropMedia(payload, start, end, oldRange.endTick - oldRange.startTick);
    else if (payload.kind === 'primitive_scene') {
      payload.actions = payload.actions.flatMap((action) => {
        if ('anchor' in action.timing) return [action];
        const at = action.timing.atTick;
        if (at >= end || (at < start && at + action.durationTicks <= start)) return [];
        const from = Math.max(start, at);
        return [
          {
            ...action,
            timing: { atTick: from - start },
            durationTicks: Math.min(end, at + action.durationTicks) - from,
          },
        ];
      });
    }
  }
  clip.effects = clip.effects.flatMap((effect) => {
    if (effect.anchor) return [effect];
    const range = intersect(effect.range, start, end);
    return range ? [{ ...effect, range }] : [];
  });
  if (clip.anchor) clip.anchor.offsetTicks += start;
  clip.range = nextRange;
}

/** 每个引用保留所属元素，便于分割迁移、定稿校验与源变更报告使用相同的寻址方式。 */
export function* clipAnchors(clip: Clip): Generator<{
  anchor: AnchorSpec;
  elementId?: string;
  targetElementId?: string;
  takeId?: string;
}> {
  if (clip.anchor) yield { anchor: clip.anchor };
  for (const effect of clip.effects) {
    if (effect.anchor)
      yield {
        anchor: effect.anchor,
        elementId: effect.id,
        ...(effect.targetElementId && { targetElementId: effect.targetElementId }),
      };
  }
  for (const take of clip.takes) {
    if (take.payload.kind !== 'primitive_scene') continue;
    for (const action of take.payload.actions) {
      if ('anchor' in action.timing)
        yield {
          anchor: action.timing.anchor,
          elementId: action.id,
          targetElementId: action.targetId,
          takeId: take.id,
        };
    }
  }
}

export function visibleRange(work: ProjectedWork, clip: Clip): TickRange {
  if (!clip.anchor) return clip.range;
  return resolveClipRanges(work).ranges.get(clip.id) ?? clip.range;
}

/** 切点后的节点改归右段；跨切点的词仍从左段开始，原词锚点继续指向其入点。 */
export function splitAnchorMoves(
  work: ProjectedWork,
  cmd: Extract<WorkCommand, { type: 'split_clip' }>,
) {
  const clips = work.tracks.flatMap((track) => track.clips);
  const source = clips.find((clip) => clip.id === cmd.clipId);
  if (!source) return [];
  const localCut = cmd.atTick - visibleRange(work, source).startTick;
  return clips.flatMap((owner) =>
    Array.from(clipAnchors(owner))
      .filter(
        ({ anchor }) =>
          anchor.targetClipId === source.id && (cueOffset(source, anchor.cueId) ?? -1) >= localCut,
      )
      .map((reference) => ({ owner, ...reference })),
  );
}
