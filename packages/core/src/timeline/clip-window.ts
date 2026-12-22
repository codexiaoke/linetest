import type {
  AnchorSpec,
  AssetRecord,
  Clip,
  ClipPayload,
  MediaPayload,
  NarrationPayload,
  TickRange,
  WorkCommand,
} from '@linetest/contracts';
import { cropNarrationText, firstRightWord } from './narration-text.js';
import { resolveClipRanges, type ProjectedWork } from './timeline-resolver.js';

interface CropWindow {
  start: number;
  end: number;
  oldDuration: number;
}

/** 节点、词和特效均使用片段局部 Tick。裁剪交集后将原点平移到新入点。 */
function intersect(range: TickRange, start: number, end: number): TickRange | undefined {
  const startTick = Math.max(range.startTick, start) - start;
  const endTick = Math.min(range.endTick, end) - start;
  return startTick < endTick ? { startTick, endTick } : undefined;
}

/** 循环仍读取原始源区间。保留折去的刻度，实际解码周期更短时才能重算切点相位。 */
function advanceLoopOffset(
  payload: MediaPayload,
  start: number,
  asset: AssetRecord | undefined,
): void {
  if (start <= 0 || (asset?.kind !== 'audio' && payload.stream !== 'audio')) return;
  const elapsed = (payload.loopOffsetTicks ?? 0) + (payload.loopOffsetCarryTicks ?? 0) + start;
  const source = payload.sourceRange;
  const span = source ? source.endTick - source.startTick : asset?.durationTicks;
  const offset = span ? elapsed % span : elapsed;
  payload.loopOffsetTicks = offset;
  if (offset < elapsed) payload.loopOffsetCarryTicks = elapsed - offset;
  else delete payload.loopOffsetCarryTicks;
}

function sourceTickAt(
  source: TickRange,
  duration: number,
  playback: { speed: number; reverse: boolean },
  localTick: number,
): number {
  if (localTick === duration) return playback.reverse ? source.startTick : source.endTick;
  const offset = Math.round(localTick * playback.speed);
  return playback.reverse ? source.endTick - offset : source.startTick + offset;
}

function resolveLinearBasis(
  payload: MediaPayload,
  window: CropWindow,
  speed: number,
): {
  explicitRange: TickRange | undefined;
  from: number;
  to: number;
  duration: number;
  source: TickRange;
} {
  const origin = payload.implicitPlaybackOrigin;
  const explicitRange = origin ? undefined : payload.sourceRange;
  const from = explicitRange
    ? window.start
    : Math.max(0, (origin?.offsetTicks ?? 0) + window.start);
  const to = from + (window.end - window.start);
  const duration = explicitRange
    ? window.oldDuration
    : Math.max(origin?.durationTicks ?? window.oldDuration, to);
  const source = explicitRange ?? {
    startTick: 0,
    endTick: Math.max(1, Math.round(duration * speed)),
  };
  return { explicitRange, from, to, duration, source };
}

function cropLinearMedia(payload: MediaPayload, window: CropWindow): void {
  const play = payload.playback?.mode === 'play' ? payload.playback : undefined;
  const playback = { speed: play?.speed ?? 1, reverse: play?.reverse ?? false };
  const { explicitRange, from, to, duration, source } = resolveLinearBasis(
    payload,
    window,
    playback.speed,
  );
  if (!explicitRange) {
    payload.implicitPlaybackOrigin = { durationTicks: duration, offsetTicks: from };
  }
  // 两段从同一源入点计算切点，避免分数倍速各自舍入导致漏掉或重复一个 Tick。
  const first = sourceTickAt(source, duration, playback, playback.reverse ? to : from);
  const last = sourceTickAt(source, duration, playback, playback.reverse ? from : to);
  // 慢放的短段可能全落在同一源 Tick；保留该样本对应的非空区间。
  if (first === last && !explicitRange) {
    const offset = Math.min(source.endTick - 1, Math.floor(from * playback.speed));
    const sample = playback.reverse ? source.endTick - 1 - offset : offset;
    payload.sourceRange = { startTick: sample, endTick: sample + 1 };
    return;
  }
  payload.sourceRange = { startTick: first, endTick: last };
}

function cropMedia(
  payload: MediaPayload,
  window: CropWindow,
  asset: AssetRecord | undefined,
): void {
  const playback = payload.playback;
  if (playback?.mode === 'freeze') return;
  if (playback?.loop) {
    advanceLoopOffset(payload, window.start, asset);
    return;
  }
  cropLinearMedia(payload, window);
}

function cropNarrationPayload(
  work: ProjectedWork,
  payload: NarrationPayload,
  window: CropWindow,
): void {
  const { start, end, oldDuration } = window;
  const source = payload.sourceRange;
  const origin = source?.startTick ?? 0;
  if (payload.assetId && origin + start < 0)
    throw new Error(
      '旁白无法向左超出原录音起点。移动整句请用 move_clip 保留录音，缩短口播请精简文案后重配。',
    );
  // 旧旁白只改出点时由片段时长限播，保留隐式源尾供再次拉长；左裁才记录取段。
  const shouldRecordRange =
    Boolean(payload.assetId) &&
    (start > 0 || (Boolean(source) && (start !== 0 || end !== oldDuration)));
  if (shouldRecordRange) {
    const assetEnd =
      work.assets.find(({ id }) => id === payload.assetId)?.durationTicks ?? Infinity;
    // 扩展出点时可以找回原录音；裁空时停在原取段最后一刻度，维持非空区间。
    const limit = end > oldDuration ? assetEnd : Math.min(source?.endTick ?? Infinity, assetEnd);
    const startTick = Math.min(origin + start, limit - 1);
    payload.sourceRange = {
      startTick,
      endTick: Math.max(startTick + 1, Math.min(origin + end, limit)),
    };
  }
  const from = firstRightWord(payload.words, start);
  const to = firstRightWord(payload.words, end);
  cropNarrationText(payload, window, { start: from, end: to });
  payload.words = payload.words.slice(from, to).flatMap((word) => {
    const range = intersect(word, start, end);
    return range ? [{ ...word, ...range }] : [];
  });
}

type PrimitiveActions = Extract<ClipPayload, { kind: 'primitive_scene' }>['actions'];

function cropPrimitiveActions(
  actions: PrimitiveActions,
  start: number,
  end: number,
): PrimitiveActions {
  return actions.flatMap((action) => {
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

function cropTakePayload(work: ProjectedWork, payload: ClipPayload, window: CropWindow): void {
  if (payload.kind === 'narration') {
    cropNarrationPayload(work, payload, window);
    return;
  }
  if (payload.kind === 'media') {
    const asset = work.assets.find((item) => item.id === payload.assetId);
    if (asset?.kind !== 'image' && asset?.kind !== 'font') cropMedia(payload, window, asset);
    return;
  }
  if (payload.kind === 'primitive_scene') {
    payload.actions = cropPrimitiveActions(payload.actions, window.start, window.end);
  }
}

/** 裁剪给定窗口。旁白词以新入点为零，录音取段保留在共享原件上的绝对位置。 */
export function cropClipWindow(
  work: ProjectedWork,
  clip: Clip,
  oldRange: TickRange,
  nextRange: TickRange,
): void {
  const window: CropWindow = {
    start: nextRange.startTick - oldRange.startTick,
    end: nextRange.endTick - oldRange.startTick,
    oldDuration: oldRange.endTick - oldRange.startTick,
  };
  clip.cues = clip.cues
    .filter((cue) => cue.atTick >= window.start && cue.atTick < window.end)
    .map((cue) => ({ ...cue, atTick: cue.atTick - window.start }));
  for (const { payload } of clip.takes) cropTakePayload(work, payload, window);
  clip.effects = clip.effects.flatMap((effect) => {
    if (effect.anchor) return [effect];
    const range = intersect(effect.range, window.start, window.end);
    return range ? [{ ...effect, range }] : [];
  });
  if (clip.anchor) clip.anchor.offsetTicks += window.start;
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

/** 迁移和定稿预检共用裁词边界。与求值器一致，具名节点优先于同名词。 */
export function splitAnchorMoves(
  work: ProjectedWork,
  cmd: Extract<WorkCommand, { type: 'split_clip' }>,
) {
  const clips = work.tracks.flatMap((track) => track.clips);
  const source = clips.find((clip) => clip.id === cmd.clipId);
  if (!source) return [];
  const localCut = cmd.atTick - visibleRange(work, source).startTick;
  const active = source.takes.find((take) => take.id === source.activeTakeId)?.payload;
  const words = active?.kind === 'narration' ? active.words : [];
  const first = firstRightWord(words, localCut);
  const right = new Set(words.slice(first).map((word) => word.id));
  // 标点文字随前词，但完全在右段的标点时间无法写回左段词表。只为确有引用的时刻保留节点。
  const punctuation = new Map(
    words
      .slice(0, first)
      .filter((w) => w.startTick >= localCut)
      .map((w) => [w.id, w]),
  );
  for (const id of punctuation.keys()) right.add(id);
  for (const cue of source.cues) {
    punctuation.delete(cue.id);
    if (cue.atTick >= localCut) right.add(cue.id);
    else right.delete(cue.id);
  }
  return clips.flatMap((owner) =>
    Array.from(clipAnchors(owner))
      .filter(({ anchor }) => anchor.targetClipId === source.id && right.has(anchor.cueId))
      .map((reference) => ({
        owner,
        ...reference,
        marker: punctuation.get(reference.anchor.cueId),
      })),
  );
}
