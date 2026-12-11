import type {
  AnchorSpec,
  AssetRecord,
  Clip,
  MediaPayload,
  TickRange,
  WorkCommand,
} from '@linetest/contracts';
import { cueOffset, resolveClipRanges, type ProjectedWork } from './timeline-resolver.js';

/** 节点、词和特效均使用片段局部 Tick。裁剪交集后将原点平移到新入点。 */
function intersect(range: TickRange, start: number, end: number): TickRange | undefined {
  const startTick = Math.max(range.startTick, start) - start;
  const endTick = Math.min(range.endTick, end) - start;
  return startTick < endTick ? { startTick, endTick } : undefined;
}

function cropMedia(
  payload: MediaPayload,
  start: number,
  end: number,
  oldDuration: number,
  asset: AssetRecord | undefined,
) {
  const playback = payload.playback;
  if (playback?.mode === 'freeze') return;
  if (playback?.loop) {
    // 循环仍读取原始源区间。保留折去的刻度，实际解码周期更短时才能重算切点相位。
    if (start > 0 && (asset?.kind === 'audio' || payload.stream === 'audio')) {
      const elapsed = (payload.loopOffsetTicks ?? 0) + (payload.loopOffsetCarryTicks ?? 0) + start;
      const source = payload.sourceRange;
      const span = source ? source.endTick - source.startTick : asset?.durationTicks;
      const offset = span ? elapsed % span : elapsed;
      payload.loopOffsetTicks = offset;
      if (offset < elapsed) payload.loopOffsetCarryTicks = elapsed - offset;
      else delete payload.loopOffsetCarryTicks;
    }
    return;
  }
  const speed = playback?.speed ?? 1;
  const origin = payload.implicitPlaybackOrigin;
  const explicitRange = origin ? undefined : payload.sourceRange;
  const from = explicitRange ? start : Math.max(0, (origin?.offsetTicks ?? 0) + start);
  const to = from + (end - start);
  const duration = explicitRange ? oldDuration : Math.max(origin?.durationTicks ?? oldDuration, to);
  const source = explicitRange ?? {
    startTick: 0,
    endTick: Math.max(1, Math.round(duration * speed)),
  };
  if (!explicitRange)
    payload.implicitPlaybackOrigin = { durationTicks: duration, offsetTicks: from };
  // 两段从同一源入点计算切点，避免分数倍速各自舍入导致漏掉或重复一个 Tick。
  const sourceAt = (localTick: number) => {
    if (localTick === duration) return playback?.reverse ? source.startTick : source.endTick;
    const offset = Math.round(localTick * speed);
    return playback?.reverse ? source.endTick - offset : source.startTick + offset;
  };
  const first = playback?.reverse ? sourceAt(to) : sourceAt(from);
  const last = playback?.reverse ? sourceAt(from) : sourceAt(to);
  // 慢放的短段可能全落在同一源 Tick；保留该样本对应的非空区间。
  if (first === last && !explicitRange) {
    const offset = Math.min(source.endTick - 1, Math.floor(from * speed));
    const sample = playback?.reverse ? source.endTick - 1 - offset : offset;
    payload.sourceRange = { startTick: sample, endTick: sample + 1 };
  } else payload.sourceRange = { startTick: first, endTick: last };
}

/** 裁剪给定窗口。旁白词以新入点为零，录音取段保留在共享原件上的绝对位置。 */
export function cropClipWindow(
  work: ProjectedWork,
  clip: Clip,
  oldRange: TickRange,
  nextRange: TickRange,
): void {
  const start = nextRange.startTick - oldRange.startTick;
  const end = nextRange.endTick - oldRange.startTick;
  clip.cues = clip.cues
    .filter((cue) => cue.atTick >= start && cue.atTick < end)
    .map((cue) => ({ ...cue, atTick: cue.atTick - start }));
  for (const { payload } of clip.takes) {
    if (payload.kind === 'narration') {
      const oldDuration = oldRange.endTick - oldRange.startTick;
      const source = payload.sourceRange;
      const origin = source?.startTick ?? 0;
      if (payload.assetId && origin + start < 0) throw new Error('旁白无法向左超出原录音起点');
      // 旧旁白只改出点时由片段时长限播，保留隐式源尾供再次拉长；左裁才记录取段。
      if (payload.assetId && (start > 0 || (source && (start !== 0 || end !== oldDuration)))) {
        const assetEnd =
          work.assets.find(({ id }) => id === payload.assetId)?.durationTicks ?? Infinity;
        // 扩展出点时可以找回原录音；裁空时停在原取段最后一刻度，维持非空区间。
        const limit =
          end > oldDuration ? assetEnd : Math.min(source?.endTick ?? Infinity, assetEnd);
        const startTick = Math.min(origin + start, limit - 1);
        payload.sourceRange = {
          startTick,
          endTick: Math.max(startTick + 1, Math.min(origin + end, limit)),
        };
      }
      payload.words = payload.words.flatMap((word) => {
        const range = intersect(word, start, end);
        return range ? [{ ...word, ...range }] : [];
      });
    } else if (payload.kind === 'media') {
      const asset = work.assets.find((item) => item.id === payload.assetId);
      if (asset?.kind !== 'image' && asset?.kind !== 'font')
        cropMedia(payload, start, end, oldRange.endTick - oldRange.startTick, asset);
    } else if (payload.kind === 'primitive_scene') {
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
