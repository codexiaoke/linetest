import {
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  type Clip,
  type ProposedCommand,
  type ResolvedTimeline,
  type TickRange,
  type TransitionSpec,
  type WorkDocument,
} from '@linetest/contracts';
import { clipAnchors } from './clip-window.js';
import { applyCommandToCopy } from './command-draft.js';
import { commandLockConflicts } from './command-locks.js';
import { resolveClipRanges, resolveTimeline } from './timeline-resolver.js';

/** 主画同步收缩时的基础最小时长（0.5 秒），避免闪烁帧并满足原理模板的时长下限。 */
export const MIN_MAIN_CLIP_DURATION_TICKS = TICKS_PER_SECOND / 2;

/** 主画联动同步的可选策略。 */
export interface VisualSyncOptions {
  /** 允许在旁白变短时同步缩短对应主画并前移后续主画；缺省为 true。 */
  allowShrink?: boolean;
}

/** 批量配音完成后的主画排时提案。 */
export interface VisualSyncPlan {
  /** 在已完成旁白排时的作品上依次应用的移动和时长调整命令。 */
  commands: ProposedCommand[];
  /** 拦下整批排时的定稿片段，含跨轨挂靠的定稿元素所在片段。 */
  blockedByLockedClipIds: string[];
  /** 实际延长时长的主画片段。 */
  extendedMainClipIds: string[];
  /** 实际缩短时长的主画片段。 */
  shrunkMainClipIds: string[];
}

type TimelineClip = ResolvedTimeline['clips'][number];
type MainPlacement = Pick<TimelineClip, 'clipId' | 'trackId' | 'range'>;
type OverlayMove = { clipId: string; trackId: string; startTick: number };
type TransitionOverlap = { fromClipId: string; ticks: number };
type OwnedVoice = { before: TimelineClip; after: TimelineClip; isAffected: boolean };

function byStartTick(a: TimelineClip, b: TimelineClip) {
  return a.range.startTick - b.range.startTick;
}

function overlapTicks(a?: TickRange, b?: TickRange) {
  return a && b
    ? Math.max(0, Math.min(a.endTick, b.endTick) - Math.max(a.startTick, b.startTick))
    : 0;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function maxFiniteNonNegativeNumber(values: unknown): number | undefined {
  if (!Array.isArray(values)) return undefined;
  let max: number | undefined;
  for (const item of values) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      max = max === undefined ? item : Math.max(max, item);
    }
  }
  return max;
}

/**
 * 推导自定义画面（含原理模板的 stages/beats 参数）收缩时的最短安全时长。
 * 未声明绝对时间节点时按比例或时长均分渲染，只需遵守 0.5 秒基础下限。
 */
function customSceneMinDurationTicks(props: Record<string, unknown>): number {
  const rawStages = props.stages;
  if (Array.isArray(rawStages) && rawStages.length > 0) {
    let maxAnchorSec: number | undefined;
    for (const stage of rawStages) {
      if (!isJsonRecord(stage)) continue;
      const at = stage.at;
      if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) continue;
      const stageProps = isJsonRecord(stage.props) ? stage.props : undefined;
      const maxBeat = stageProps ? maxFiniteNonNegativeNumber(stageProps.beats) : undefined;
      const anchorSec = at + (maxBeat ?? 0);
      maxAnchorSec = maxAnchorSec === undefined ? anchorSec : Math.max(maxAnchorSec, anchorSec);
    }
    if (maxAnchorSec !== undefined) {
      return Math.round(maxAnchorSec * TICKS_PER_SECOND) + MIN_MAIN_CLIP_DURATION_TICKS;
    }
  }
  const maxBeat = maxFiniteNonNegativeNumber(props.beats);
  if (maxBeat !== undefined) {
    return Math.round(maxBeat * TICKS_PER_SECOND) + MIN_MAIN_CLIP_DURATION_TICKS;
  }
  return MIN_MAIN_CLIP_DURATION_TICKS;
}

/** 收集每个片段上被其他片段/特效/动作引用的具名节点最晚时刻，防止收缩裁掉有效挂靠点。 */
function referencedCueFloorByClip(work: WorkDocument): Map<string, number> {
  const clipsById = new Map(
    work.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const floors = new Map<string, number>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      for (const { anchor } of clipAnchors(clip)) {
        const target = clipsById.get(anchor.targetClipId);
        const cue = target?.cues.find(({ id }) => id === anchor.cueId);
        if (!cue) continue;
        const required = cue.atTick + 1;
        floors.set(anchor.targetClipId, Math.max(floors.get(anchor.targetClipId) ?? 0, required));
      }
    }
  }
  return floors;
}

/**
 * 计算主画片段在收缩分支允许的最短安全时长：
 * 1. 基础下限 0.5 秒；
 * 2. 保护进出转场重叠与相邻不发生三段重叠；
 * 3. 保护被跨片段挂靠引用的具名节点不被裁掉；
 * 4. 保护原语局部动作与自定义画面显式 stages/beats 动画不被截断；
 * 5. 不超过原时长本身，避免收缩分支反过来拉长原本就很短的片段。
 */
function minSafeMainDurationTicks(
  clip: Clip | undefined,
  oldDuration: number,
  inOverlap: number,
  outOverlap: number,
  transitions: readonly TransitionSpec[],
  cueFloor: number,
): number {
  let floor = Math.max(
    MIN_MAIN_CLIP_DURATION_TICKS,
    inOverlap > 0 ? inOverlap + 1 : 0,
    outOverlap > 0 ? outOverlap + 1 : 0,
    inOverlap + outOverlap,
    cueFloor,
  );
  if (clip) {
    for (const transition of transitions) {
      if (transition.fromClipId === clip.id || transition.toClipId === clip.id) {
        floor = Math.max(floor, transition.durationTicks);
      }
    }
    const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
    if (payload?.kind === 'primitive_scene') {
      for (const action of payload.actions) {
        if ('atTick' in action.timing) {
          floor = Math.max(floor, action.timing.atTick + action.durationTicks);
        }
      }
    } else if (payload?.kind === 'custom_scene') {
      floor = Math.max(floor, customSceneMinDurationTicks(payload.props));
    }
  }
  return Math.min(oldDuration, floor);
}

/** 一句旁白只归属一次，优先选含中点的片段，再比较重叠；同分保留时间轴原序。 */
function findMainOwner(range: TickRange, orderedMain: readonly TimelineClip[]) {
  const middle = range.startTick + Math.floor((range.endTick - range.startTick) / 2);
  let best: TimelineClip | undefined;
  let bestOverlapTicks = 0;
  let bestContainsMiddle = false;
  for (const main of orderedMain) {
    const { startTick, endTick } = main.range;
    if (startTick >= range.endTick) break;
    const overlap = overlapTicks(range, main.range);
    const containsMiddle = startTick <= middle && middle < endTick;
    if (!overlap || (bestContainsMiddle && !containsMiddle)) continue;
    if (containsMiddle === bestContainsMiddle && overlap <= bestOverlapTicks) continue;
    best = main;
    bestOverlapTicks = overlap;
    bestContainsMiddle = containsMiddle;
  }
  return best;
}

/**
 * 规划每条受影响主画轨的最终起止区间：
 * - 变长时延展覆盖新句尾并顺延后续镜头；
 * - 变短且允许收缩时，保留原句尾留白与安全最小时长并前移收拢后续镜头；
 * - 保护归属旁白入点与未移动下段镜头，避免产生黑场或声画错位；
 * - 始终保留相邻间距与既有转场重叠量。
 */
function planMainRanges(
  workBefore: WorkDocument,
  mainTracks: readonly TimelineClip[][],
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
  allowShrink: boolean,
) {
  const clipsById = new Map(
    workBefore.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const cueFloors = referencedCueFloorByClip(workBefore);
  const placements: MainPlacement[] = [];
  const transitionOverlaps = new Map<string, TransitionOverlap>();

  for (const track of mainTracks) {
    const hasTrigger = track.some(({ clipId }) =>
      (ownedVoicesByMain.get(clipId) ?? []).some(
        ({ before, after, isAffected }) =>
          isAffected &&
          (after.range.endTick > before.range.endTick ||
            (allowShrink && after.range.endTick < before.range.endTick)),
      ),
    );
    if (!hasTrigger) continue;

    const offsets: number[] = [];
    const incomingTransitions: (TransitionSpec | undefined)[] = [];
    const oldDurations: number[] = [];
    const voiceMinStarts: number[] = [];

    for (let index = 0; index < track.length; index++) {
      const main = track[index];
      if (!main) continue;
      const previous = track[index - 1];
      const oldStart = main.range.startTick;
      const oldEnd = main.range.endTick;
      const oldOffset = oldStart - (previous?.range.endTick ?? 0);
      const overlappingTransition =
        previous && oldOffset < 0
          ? workBefore.transitions.find(
              ({ fromClipId, toClipId }) =>
                fromClipId === previous.clipId && toClipId === main.clipId,
            )
          : undefined;
      incomingTransitions.push(overlappingTransition);
      offsets.push(overlappingTransition ? oldOffset : Math.max(0, oldOffset));
      oldDurations.push(oldEnd - oldStart);

      const owned = ownedVoicesByMain.get(main.clipId) ?? [];
      if (!allowShrink) {
        voiceMinStarts.push(oldStart);
      } else if (owned.length > 0) {
        // 保护归属旁白的原始前导留白：若旁白未前移（如 compress_gaps），对应镜头也不得抢跑。
        const earliest = Math.min(
          ...owned.map(
            ({ before, after }) =>
              after.range.startTick - Math.max(0, before.range.startTick - oldStart),
          ),
        );
        voiceMinStarts.push(Math.min(oldStart, Math.max(0, earliest)));
      } else {
        voiceMinStarts.push(0);
      }
    }

    // 反向传递无旁白中继镜头的起点下限，防止前段收缩后在无旁白段与未前移后段之间撕出黑场。
    const effectiveMinStarts = new Array<number>(track.length).fill(0);
    for (let index = track.length - 1; index >= 0; index--) {
      const main = track[index];
      if (!main) continue;
      let floor = voiceMinStarts[index] ?? 0;
      const nextFloor = effectiveMinStarts[index + 1] ?? 0;
      if (index + 1 < track.length && nextFloor > 0) {
        const owned = ownedVoicesByMain.get(main.clipId) ?? [];
        if (owned.length === 0) {
          const nextOffset = offsets[index + 1] ?? 0;
          const duration = oldDurations[index] ?? 0;
          floor = Math.max(
            floor,
            Math.min(main.range.startTick, Math.max(0, nextFloor - nextOffset - duration)),
          );
        }
      }
      if (index === 0) floor = Math.max(floor, main.range.startTick);
      effectiveMinStarts[index] = floor;
    }

    let previousRange: TickRange | undefined;
    let earlierEndTick = 0;
    for (let index = 0; index < track.length; index++) {
      const main = track[index];
      if (!main) continue;
      const { startTick: oldStartTick, endTick: oldEndTick } = main.range;
      const oldDuration = oldDurations[index] ?? oldEndTick - oldStartTick;
      const offset = offsets[index] ?? 0;
      const overlappingTransition = incomingTransitions[index];
      const nextTransition = incomingTransitions[index + 1];
      const inOverlap = overlappingTransition ? -offset : 0;
      const outOverlap = nextTransition ? -(offsets[index + 1] ?? 0) : 0;
      const minStart = effectiveMinStarts[index] ?? oldStartTick;
      const startTick =
        index === 0
          ? oldStartTick
          : allowShrink
            ? Math.max(minStart, (previousRange?.endTick ?? 0) + offset)
            : Math.max(oldStartTick, (previousRange?.endTick ?? 0) + offset);
      const baseEnd = startTick + oldDuration;
      let endTick = baseEnd;

      const owned = ownedVoicesByMain.get(main.clipId) ?? [];
      const affectedOwned = owned.filter(({ isAffected }) => isAffected);
      for (const { after } of affectedOwned) {
        endTick = Math.max(endTick, after.range.endTick);
      }

      if (allowShrink && endTick === baseEnd && affectedOwned.length > 0) {
        const origMaxVoiceEnd = Math.max(...owned.map(({ before }) => before.range.endTick));
        const afterMaxVoiceEnd = Math.max(...owned.map(({ after }) => after.range.endTick));
        const tailMargin = Math.max(0, oldEndTick - origMaxVoiceEnd);
        const desiredEnd = afterMaxVoiceEnd + tailMargin;
        if (desiredEnd < baseEnd) {
          const minDuration = minSafeMainDurationTicks(
            clipsById.get(main.clipId),
            oldDuration,
            inOverlap,
            outOverlap,
            workBefore.transitions,
            cueFloors.get(main.clipId) ?? 0,
          );
          const nextFloor = effectiveMinStarts[index + 1] ?? 0;
          const nextFloorEnd =
            index + 1 < track.length && nextFloor > 0
              ? Math.min(baseEnd, nextFloor - (offsets[index + 1] ?? 0))
              : 0;
          endTick = Math.min(
            baseEnd,
            Math.max(startTick + minDuration, afterMaxVoiceEnd, desiredEnd, nextFloorEnd),
          );
        }
      }

      if (!Number.isSafeInteger(endTick)) throw new Error(`主画顺延超出刻度范围 ${main.clipId}`);
      if (overlappingTransition && previousRange) {
        if (
          startTick < previousRange.startTick ||
          previousRange.endTick - startTick !== inOverlap ||
          endTick <= previousRange.endTick ||
          startTick < earlierEndTick
        )
          throw new Error(`主画顺延无法保留转场重叠 ${overlappingTransition.id}`);
        transitionOverlaps.set(main.clipId, {
          fromClipId: overlappingTransition.fromClipId,
          ticks: inOverlap,
        });
      }
      placements.push({
        clipId: main.clipId,
        trackId: main.trackId,
        range: { startTick, endTick },
      });
      earlierEndTick = previousRange?.endTick ?? 0;
      previousRange = { startTick, endTick };
    }
  }

  return { placements, transitionOverlaps };
}

/** 收集严格落在已移位主画片段区间内的未挂靠叠加轨片段，令其跟随所属主画同步位移。 */
function planOverlayFollowMoves(
  workBefore: WorkDocument,
  beforeClips: readonly TimelineClip[],
  orderedMain: readonly TimelineClip[],
  placements: readonly MainPlacement[],
): OverlayMove[] {
  const placementById = new Map(placements.map((item) => [item.clipId, item]));
  const beforeById = new Map(beforeClips.map((item) => [item.clipId, item]));
  const moves: OverlayMove[] = [];
  for (const track of workBefore.tracks) {
    if (track.kind !== 'overlay') continue;
    for (const clip of track.clips) {
      // 已声明锚点的叠加片段会随挂靠目标自动展开位移，不重复发 move_clip。
      if (clip.anchor) continue;
      const before = beforeById.get(clip.id);
      if (!before) continue;
      const owner = findMainOwner(before.range, orderedMain);
      if (
        !owner ||
        before.range.startTick < owner.range.startTick ||
        before.range.endTick > owner.range.endTick
      )
        continue;
      const target = placementById.get(owner.clipId);
      if (!target) continue;
      const startDelta = target.range.startTick - owner.range.startTick;
      if (startDelta === 0) continue;
      const startTick = before.range.startTick + startDelta;
      if (startTick >= 0) moves.push({ clipId: clip.id, trackId: track.id, startTick });
    }
  }
  return moves;
}

function planMainMoves(
  work: WorkDocument,
  placements: readonly MainPlacement[],
  current: ReturnType<typeof resolveClipRanges>,
) {
  const targetStarts = new Map(placements.map(({ clipId, range }) => [clipId, range.startTick]));
  const anchors = new Map(
    work.tracks.flatMap(({ clips }) => clips.map(({ id, anchor }) => [id, anchor?.targetClipId])),
  );
  const shifts = new Map<string, number>();
  const offsets = new Map<string, number>();
  // 解析区间已按挂靠先后排列。只写入扣除继承位移后的差值，避免同一次排时叠加两次。
  for (const [clipId, range] of current.ranges) {
    const parentId = anchors.get(clipId);
    const inherited = parentId && !current.invalid.has(clipId) ? (shifts.get(parentId) ?? 0) : 0;
    const target = targetStarts.get(clipId);
    const shift = target === undefined ? inherited : target - range.startTick;
    shifts.set(clipId, shift);
    if (shift !== inherited) offsets.set(clipId, shift - inherited);
  }
  // 右移优先从右往左腾空，左移优先从左往右收拢，降低冲突重试并保持纯变长命令顺序稳定。
  const rightMoves = placements.toReversed().flatMap(({ clipId, trackId }) => {
    const offsetTicks = offsets.get(clipId);
    return offsetTicks !== undefined && offsetTicks > 0 ? [{ clipId, trackId, offsetTicks }] : [];
  });
  const leftMoves = placements.flatMap(({ clipId, trackId }) => {
    const offsetTicks = offsets.get(clipId);
    return offsetTicks !== undefined && offsetTicks < 0 ? [{ clipId, trackId, offsetTicks }] : [];
  });
  return [...rightMoves, ...leftMoves];
}

function addsMainOverlap(
  tracks: readonly TimelineClip[][],
  current: ReadonlyMap<string, TickRange>,
  next: ReadonlyMap<string, TickRange>,
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>,
) {
  return tracks.some((track) =>
    track.some(({ clipId }) => {
      const before = current.get(clipId);
      const after = next.get(clipId);
      if (before?.startTick === after?.startTick && before?.endTick === after?.endTick)
        return false;
      // 分步移动可能先拉开转场；之后只允许恢复原先规划的重叠量。
      return track.some(({ clipId: otherId }) => {
        if (otherId === clipId) return false;
        const intoClip = transitionOverlaps.get(clipId);
        const intoOther = transitionOverlaps.get(otherId);
        const allowed = intoClip?.fromClipId === otherId ? intoClip.ticks : 0;
        const reverseAllowed = intoOther?.fromClipId === clipId ? intoOther.ticks : 0;
        return (
          overlapTicks(after, next.get(otherId)) >
          Math.max(overlapTicks(before, current.get(otherId)), allowed, reverseAllowed)
        );
      });
    }),
  );
}

/**
 * 为同一作品旁白排时前后的快照规划绝对刻度命令，可按原旁白 ID 限定同步范围。
 * 同时支持旁白变长延展与变短收拢（可通过 `options.allowShrink: false` 关闭收缩）。
 * 画面保留空白、转场重叠与最小时长安全边界，所属叠加轨跟随移动，定稿冲突撤回整批命令。
 * 刻度越界或挂靠关系无法排出合法时间轴时抛错，输入快照始终不变。
 */
export function planVisualSyncToNarration(
  workBeforeVoiceRetime: WorkDocument,
  workAfterVoiceRetime: WorkDocument,
  affectedVoiceClipIds?: readonly string[],
  options?: VisualSyncOptions,
): VisualSyncPlan {
  const allowShrink = options?.allowShrink ?? true;
  const before = resolveTimeline(workBeforeVoiceRetime).clips;
  const after = resolveTimeline(workAfterVoiceRetime).clips;
  const tracksAfter = new Map(workAfterVoiceRetime.tracks.map(({ id, kind }) => [id, kind]));
  const voicesAfter = new Map(
    after
      .filter(({ trackId }) => tracksAfter.get(trackId) === 'voice')
      .map((clip) => [clip.clipId, clip]),
  );
  const affected = affectedVoiceClipIds && new Set(affectedVoiceClipIds);
  const voiceTracks = new Set(
    workBeforeVoiceRetime.tracks.filter(({ kind }) => kind === 'voice').map(({ id }) => id),
  );
  const mainTracks = workBeforeVoiceRetime.tracks
    .filter(({ kind }) => kind === 'main')
    .map(({ id }) => before.filter(({ trackId }) => trackId === id).sort(byStartTick));
  const orderedMain = mainTracks.flat().sort(byStartTick);
  const ownedVoicesByMain = new Map<string, OwnedVoice[]>();

  for (const voice of before) {
    if (!voiceTracks.has(voice.trackId)) continue;
    const updated = voicesAfter.get(voice.clipId);
    if (!updated) continue;
    const owner = findMainOwner(voice.range, orderedMain);
    if (!owner) continue;
    const entry: OwnedVoice = {
      before: voice,
      after: updated,
      isAffected: !affected || affected.has(voice.clipId),
    };
    const list = ownedVoicesByMain.get(owner.clipId);
    if (list) list.push(entry);
    else ownedVoicesByMain.set(owner.clipId, [entry]);
  }

  const { placements, transitionOverlaps } = planMainRanges(
    workBeforeVoiceRetime,
    mainTracks,
    ownedVoicesByMain,
    allowShrink,
  );
  const overlayMoves = planOverlayFollowMoves(
    workBeforeVoiceRetime,
    before,
    orderedMain,
    placements,
  );
  return applyVisualSyncPlan(
    workAfterVoiceRetime,
    mainTracks,
    placements,
    ownedVoicesByMain,
    transitionOverlaps,
    overlayMoves,
  );
}

function applyVisualSyncPlan(
  work: WorkDocument,
  mainTracks: readonly TimelineClip[][],
  placements: readonly MainPlacement[],
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>,
  overlayMoves: readonly OverlayMove[],
): VisualSyncPlan {
  const commands: ProposedCommand[] = [];
  const blockedByLockedClipIds: string[] = [];
  const extendedMainClipIds: string[] = [];
  const shrunkMainClipIds: string[] = [];
  const aborted = (): VisualSyncPlan => ({
    commands: [],
    blockedByLockedClipIds,
    extendedMainClipIds: [],
    shrunkMainClipIds: [],
  });
  const result: VisualSyncPlan = {
    commands,
    blockedByLockedClipIds,
    extendedMainClipIds,
    shrunkMainClipIds,
  };
  if (!placements.length) return result;

  let draft = work;
  let current = resolveClipRanges(draft);
  function tryCommand(command: ProposedCommand): boolean {
    const checked = ProposedCommandSchema.parse(command);
    const next = applyCommandToCopy(draft, checked);
    const resolved = resolveClipRanges(next);
    if (addsMainOverlap(mainTracks, current.ranges, resolved.ranges, transitionOverlaps))
      return false;
    const locks = commandLockConflicts(draft, checked, next);
    // 连带移动其他轨道的定稿元素也撤回整组提案。
    if (locks.length) {
      blockedByLockedClipIds.push(...new Set(locks.map(({ clipId }) => clipId)));
      return true;
    }
    if ([...resolved.invalid].some((id) => !current.invalid.has(id))) return false;
    commands.push(checked);
    draft = next;
    current = resolved;
    return true;
  }

  // 第一阶段：先原地缩短变短的主画片段，腾出右侧空间供后续片段左移且不引发重叠。
  for (const { clipId, range } of placements) {
    const actual = current.ranges.get(clipId);
    if (!actual) throw new Error(`缺少待同步的主画片段 ${clipId}`);
    const targetDuration = range.endTick - range.startTick;
    if (targetDuration >= actual.endTick - actual.startTick) continue;
    const shrunkRange = { startTick: actual.startTick, endTick: actual.startTick + targetDuration };
    if (!tryCommand({ type: 'trim_clip', clipId, range: shrunkRange }))
      throw new Error(`缩短主画会引起重叠或使挂靠失效 ${clipId}`);
    if (blockedByLockedClipIds.length) return aborted();
    shrunkMainClipIds.push(clipId);
  }

  // 第二阶段：移动主画片段；挂靠带动的多段移动若暂时占道，先尝试其他可落位的片段。
  const moves = planMainMoves(draft, placements, current);
  while (moves.length) {
    const moved = moves.findIndex(({ clipId, trackId, offsetTicks }) => {
      const range = current.ranges.get(clipId);
      if (!range) throw new Error(`缺少待同步的主画片段 ${clipId}`);
      const startTick = range.startTick + offsetTicks;
      if (startTick < 0 || !Number.isSafeInteger(range.endTick + offsetTicks)) return false;
      return tryCommand({ type: 'move_clip', clipId, trackId, startTick });
    });
    if (blockedByLockedClipIds.length) return aborted();
    if (moved === -1) throw new Error('主画顺延无法在保留挂靠的同时避开重叠');
    moves.splice(moved, 1);
  }

  // 第三阶段：在已腾空的新位置上延长变长的主画片段。
  for (const { clipId, range } of placements) {
    const actual = current.ranges.get(clipId);
    if (actual?.startTick !== range.startTick || actual.endTick > range.endTick)
      throw new Error(`无法保留主画片段的计划入点或时长 ${clipId}`);
    if (actual.endTick === range.endTick) continue;
    if (!tryCommand({ type: 'trim_clip', clipId, range }))
      throw new Error(`延长主画会引起重叠或使挂靠失效 ${clipId}`);
    if (blockedByLockedClipIds.length) return aborted();
    extendedMainClipIds.push(clipId);
  }

  // 第四阶段：未挂靠但严格落在已移位主画区间内的叠加轨片段跟随主画同步位移。
  for (const { clipId, trackId, startTick } of overlayMoves) {
    if (current.ranges.get(clipId)?.startTick === startTick) continue;
    if (!tryCommand({ type: 'move_clip', clipId, trackId, startTick }))
      throw new Error(`主画同步无法跟随移动叠加轨片段 ${clipId}`);
    if (blockedByLockedClipIds.length) return aborted();
  }

  const finalRanges = new Map(
    resolveTimeline(draft).clips.map(({ clipId, range }) => [clipId, range]),
  );
  for (const { clipId, range } of placements) {
    const final = finalRanges.get(clipId);
    if (final?.startTick !== range.startTick || final.endTick !== range.endTick)
      throw new Error(`主画同步结果偏离计划区间 ${clipId}`);
    for (const { after, isAffected } of ownedVoicesByMain.get(clipId) ?? []) {
      if (!isAffected) continue;
      if ((finalRanges.get(after.clipId)?.endTick ?? after.range.endTick) > final.endTick)
        throw new Error(`主画顺延导致挂靠的旁白超出镜头尾点 ${after.clipId}`);
    }
  }
  return result;
}
