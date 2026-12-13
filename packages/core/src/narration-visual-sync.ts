import {
  isPrincipleTemplateId,
  resolveTemplateProps,
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  type Clip,
  type ProposedCommand,
  type SceneTemplateId,
  type TickRange,
  type Transform,
  type TransitionSpec,
  type WorkDocument,
} from '@linetest/contracts';
import { clipAnchors } from './clip-window.js';
import { applyCommandToCopy } from './command-draft.js';
import { commandLockConflicts } from './command-locks.js';
import {
  hasExplicitSceneTiming,
  overlapTicks,
  planAudioFollowEdits,
  planOverlayFollowEdits,
  type AudioFollowEdit,
  type MainPlacement,
  type OverlayFollowEdit,
  type TimelineClip,
} from './narration-follow-sync.js';
import { resolveClipRanges, resolveTimeline } from './timeline-resolver.js';

export { POINT_SFX_MAX_DURATION_TICKS } from './narration-follow-sync.js';

/** 主画同步收缩时的基础最小时长（0.5 秒），避免闪烁帧并满足原理模板的时长下限。 */
export const MIN_MAIN_CLIP_DURATION_TICKS = TICKS_PER_SECOND / 2;

/** 主画联动同步的可选策略。 */
export interface VisualSyncOptions {
  /** 允许在旁白变短时同步缩短对应主画并前移后续主画；缺省为 true。 */
  allowShrink?: boolean;
}

/** 因最小时长安全边界被钳位、未能完全随旁白收缩的主画片段记录。 */
export interface ClampedMainClip {
  clipId: string;
  /** 被钳位主画的片段标题（未设标题时为空字符串）。 */
  title: string;
  /** 按旁白收缩推导出的期望收缩时长（刻度）。 */
  requestedTicks: number;
  /** 受最小时长安全边界限制后实际收缩的时长（刻度）。 */
  appliedTicks: number;
  /** 未能收拢而保留为镜头尾停顿的时长（秒）。 */
  unappliedSeconds: number;
  /** 触发钳位的安全边界中文原因。 */
  reason: string;
}

/** 时长或覆盖主画已变化且含显式 beats/stages 的自定义画面/模板明细（位置取同步后时间轴，秒保留 2 位小数）。 */
export interface BeatsNeedRealignDetail {
  clipId: string;
  /** 片段标题（未设标题时为空字符串）。 */
  title: string;
  /** 所属轨道 ID。 */
  trackId: string;
  /** 内置模板标识（手写自定义画面或旧作品无标记时省略）。 */
  templateId?: SceneTemplateId;
  /** 同步后在时间轴上的起始秒数（保留 2 位小数）。 */
  startSeconds: number;
  /** 同步后在时间轴上的结束秒数（保留 2 位小数）。 */
  endSeconds: number;
}

/** 批量配音完成后的声画联动排时提案。 */
export interface VisualSyncPlan {
  /** 在已完成旁白排时的作品上依次应用的移动、裁切与效果更新命令（含钳位时的旁白回退补偿及叠加/音效/底乐联动）。 */
  commands: ProposedCommand[];
  /** 拦下整批排时的定稿片段，含跨轨挂靠的定稿元素所在片段。 */
  blockedByLockedClipIds: string[];
  /** 实际延长时长的主画片段。 */
  extendedMainClipIds: string[];
  /** 实际缩短时长的主画片段。 */
  shrunkMainClipIds: string[];
  /** 因最小时长安全边界未能完全收缩的主画片段；差值已保留为镜尾停顿并同步回退后续旁白防止整片错位。 */
  clampedMainClips: ClampedMainClip[];
  /** 时长或覆盖主画已变化且含显式 beats/stages 的自定义画面/模板片段 ID，建议按新配音词时间重算节拍。 */
  beatsNeedRealign: string[];
  /** 与 beatsNeedRealign 一一对应的片段标题、轨道、模板与同步后起止秒数明细，便于向创作者点名汇报。 */
  beatsNeedRealignDetails: BeatsNeedRealignDetail[];
  /**
   * 因变更前被叠加轨满幅不透明原理模板完全遮挡而放开原语/自定义动画时长钳位、
   * 且确实因此多收缩了的主画片段 ID（未被遮挡或放开后并未带来额外收缩的主画不列入）。
   */
  occlusionRelaxedMainClipIds: string[];
}

type VoiceMove = { clipId: string; trackId: string; startTick: number };
type TransitionOverlap = { fromClipId: string; ticks: number };
type OwnedVoice = { before: TimelineClip; after: TimelineClip; isAffected: boolean };
type ClampEvent = { afterBeforeStartTick: number; deltaTicks: number };

function byStartTick(a: TimelineClip, b: TimelineClip) {
  return a.range.startTick - b.range.startTick;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ticksToSeconds(ticks: number): number {
  const exact = ticks / TICKS_PER_SECOND;
  const rounded = Number(exact.toFixed(4));
  return rounded > 0 ? rounded : exact;
}

function formatSecondsLabel(ticks: number): string {
  return Number((ticks / TICKS_PER_SECOND).toFixed(2)).toString();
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
function customSceneMinDurationTicks(props: Record<string, unknown>): number | undefined {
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
  return undefined;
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

/** 叠加片段未显式配置 transform 时的默认满幅不透明画布变换。 */
const DEFAULT_FULL_FRAME_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};

function roundSecondsTwoDecimals(ticks: number): number {
  return Number((ticks / TICKS_PER_SECOND).toFixed(2));
}

/**
 * 保守判定给定图层变换是否覆盖整幅画面且完全不透明：
 * 只要存在偏移留边、缩小、旋转、半透明、非 normal 混合或裁剪，均视为不构成完全遮挡。
 */
function isFullFrameOpaqueTransform(transform: Transform): boolean {
  return (
    transform.x <= 0 &&
    transform.y <= 0 &&
    transform.x + transform.width >= 1 &&
    transform.y + transform.height >= 1 &&
    transform.rotationDegrees === 0 &&
    transform.opacity === 1 &&
    transform.blendMode === 'normal' &&
    transform.crop === undefined
  );
}

/**
 * 保守判定单个叠加片段是否具备「满幅不透明原理模板」遮挡资格：
 * 1. 当前采用候选必须为 custom_scene 且 templateId 属于内置原理模板（舞台模板与无 templateId 画面一律不算）；
 * 2. 横屏基础 transform（缺省视为满幅不透明）必须完全覆盖整幅画布且不透明、无旋转/混合/裁剪；
 * 3. 若存在竖屏覆盖 aspectOverrides['9:16']，合并后同样必须满足满幅不透明条件（保证横竖双画幅均不可见）。
 */
function isOpaquePrincipleOverlayClip(clip: Clip): boolean {
  const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
  if (payload?.kind !== 'custom_scene') return false;
  if (!payload.templateId || !isPrincipleTemplateId(payload.templateId)) return false;

  const baseTransform = clip.transform ?? DEFAULT_FULL_FRAME_TRANSFORM;
  if (!isFullFrameOpaqueTransform(baseTransform)) return false;

  const portraitOverride = clip.aspectOverrides['9:16'];
  if (portraitOverride) {
    const crop = portraitOverride.crop ?? baseTransform.crop;
    const mergedPortrait: Transform = {
      x: portraitOverride.x ?? baseTransform.x,
      y: portraitOverride.y ?? baseTransform.y,
      width: portraitOverride.width ?? baseTransform.width,
      height: portraitOverride.height ?? baseTransform.height,
      rotationDegrees: portraitOverride.rotationDegrees ?? baseTransform.rotationDegrees,
      opacity: portraitOverride.opacity ?? baseTransform.opacity,
      blendMode: portraitOverride.blendMode ?? baseTransform.blendMode,
      fit: portraitOverride.fit ?? baseTransform.fit,
      ...(crop !== undefined ? { crop } : {}),
    };
    if (!isFullFrameOpaqueTransform(mergedPortrait)) return false;
  }
  return true;
}

/**
 * 收集变更前时间轴上所有合格「满幅不透明原理模板」叠加片段的区间并合并首尾相接/重叠区间。
 * 轨道目前仅有音频语义的 muted/solo/gainDb 而无视觉隐藏开关，因此 overlay 轨道的 muted 不影响画面遮挡判定。
 */
function collectOpaquePrincipleOverlayIntervals(
  workBefore: WorkDocument,
  beforeClips: readonly TimelineClip[],
): TickRange[] {
  const beforeRangeByClipId = new Map(beforeClips.map((item) => [item.clipId, item.range]));
  const rawIntervals: TickRange[] = [];
  for (const track of workBefore.tracks) {
    if (track.kind !== 'overlay') continue;
    for (const clip of track.clips) {
      if (!isOpaquePrincipleOverlayClip(clip)) continue;
      const range = beforeRangeByClipId.get(clip.id);
      if (!range || range.endTick <= range.startTick) continue;
      rawIntervals.push(range);
    }
  }
  if (rawIntervals.length <= 1) return rawIntervals;

  rawIntervals.sort((a, b) => a.startTick - b.startTick || a.endTick - b.endTick);
  const merged: TickRange[] = [];
  for (const interval of rawIntervals) {
    const last = merged[merged.length - 1];
    if (last && interval.startTick <= last.endTick) {
      last.endTick = Math.max(last.endTick, interval.endTick);
    } else {
      merged.push({ startTick: interval.startTick, endTick: interval.endTick });
    }
  }
  return merged;
}

/** 判断目标主画区间是否被单个或多个首尾相接/重叠的合格不透明原理模板区间连续完整覆盖。 */
function isRangeCoveredByIntervals(
  range: TickRange,
  mergedIntervals: readonly TickRange[],
): boolean {
  for (const interval of mergedIntervals) {
    if (interval.startTick > range.startTick) return false;
    if (interval.endTick >= range.endTick) return true;
  }
  return false;
}

/** 基于同步完成后的最终时间轴为待重对齐片段生成带标题、轨道、模板与秒级起止位置的明细。 */
function buildBeatsNeedRealignDetails(
  workAfter: WorkDocument,
  finalRanges: ReadonlyMap<string, TickRange>,
  clipIds: readonly string[],
): BeatsNeedRealignDetail[] {
  if (!clipIds.length) return [];
  const metaByClipId = new Map<string, { clip: Clip; trackId: string }>();
  for (const track of workAfter.tracks) {
    for (const clip of track.clips) {
      metaByClipId.set(clip.id, { clip, trackId: track.id });
    }
  }
  const details: BeatsNeedRealignDetail[] = [];
  for (const clipId of clipIds) {
    const meta = metaByClipId.get(clipId);
    const range = finalRanges.get(clipId);
    if (!meta || !range) continue;
    const payload = meta.clip.takes.find(({ id }) => id === meta.clip.activeTakeId)?.payload;
    const templateId = payload?.kind === 'custom_scene' ? payload.templateId : undefined;
    details.push({
      clipId,
      title: meta.clip.title,
      trackId: meta.trackId,
      ...(templateId !== undefined ? { templateId } : {}),
      startSeconds: roundSecondsTwoDecimals(range.startTick),
      endSeconds: roundSecondsTwoDecimals(range.endTick),
    });
  }
  return details;
}

/**
 * 计算主画片段在收缩分支允许的最短安全时长及其主导原因：
 * 1. 基础下限 0.5 秒；
 * 2. 保护进出转场重叠与相邻不发生三段重叠；
 * 3. 保护被跨片段挂靠引用的具名节点不被裁掉；
 * 4. 保护原语局部动作与自定义画面显式 stages/beats 动画不被截断（被不透明原理模板完全遮挡的主画跳过此项）；
 * 5. 不超过原时长本身，避免收缩分支反过来拉长原本就很短的片段。
 */
function minSafeMainDuration(
  clip: Clip | undefined,
  oldDuration: number,
  inOverlap: number,
  outOverlap: number,
  work: WorkDocument,
  cueFloor: number,
  ignoreAnimationFloor = false,
): { ticks: number; reason: string } {
  let floor = MIN_MAIN_CLIP_DURATION_TICKS;
  let reason = '主画最小时长下限（0.5 秒）';

  const applyFloor = (candidate: number, candidateReason: string) => {
    if (candidate > floor) {
      floor = candidate;
      reason = candidateReason;
    }
  };

  let transitionFloor = Math.max(
    inOverlap > 0 ? inOverlap + 1 : 0,
    outOverlap > 0 ? outOverlap + 1 : 0,
    inOverlap + outOverlap,
  );
  if (clip) {
    for (const transition of work.transitions) {
      if (transition.fromClipId === clip.id || transition.toClipId === clip.id) {
        transitionFloor = Math.max(transitionFloor, transition.durationTicks);
      }
    }
  }
  applyFloor(transitionFloor, `保留转场重叠与时长（${formatSecondsLabel(transitionFloor)}s）`);
  applyFloor(cueFloor, `保护跨片段挂靠节点（${formatSecondsLabel(cueFloor)}s）`);

  if (clip && !ignoreAnimationFloor) {
    const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
    if (payload?.kind === 'primitive_scene') {
      let actionFloor = 0;
      for (const action of payload.actions) {
        if ('atTick' in action.timing) {
          actionFloor = Math.max(actionFloor, action.timing.atTick + action.durationTicks);
        }
      }
      applyFloor(actionFloor, `保护原语动画最晚动作时刻（${formatSecondsLabel(actionFloor)}s）`);
    } else if (payload?.kind === 'custom_scene') {
      const customFloor =
        customSceneMinDurationTicks(
          resolveTemplateProps(payload.templateId, payload.props, work.variables),
        ) ?? 0;
      applyFloor(
        customFloor,
        `保护自定义画面节拍或阶段最晚时刻（${formatSecondsLabel(customFloor)}s）`,
      );
    }
  }

  return { ticks: Math.min(oldDuration, floor), reason };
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
 * 规划每条受影响主画轨的最终起止区间，并在主画被最小时长钳位时同步计算后续旁白的回退目标：
 * - 变长时延展覆盖新句尾并顺延后续镜头；
 * - 变短且允许收缩时，保留原句尾留白与安全最小时长并前移收拢后续镜头；
 * - 若主画因最小时长安全边界被钳位，差值保留为该镜头内的尾部停顿，同时把后续旁白回退至与后续主画起点保持原相对关系，防止后续整片永久错位；
 * - 始终保留相邻间距与既有转场重叠量。
 */
function planMainRanges(
  workBefore: WorkDocument,
  beforeClips: readonly TimelineClip[],
  mainTracks: readonly TimelineClip[][],
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
  unownedVoices: readonly { before: TimelineClip; after: TimelineClip }[],
  allVoicesByTrack: ReadonlyMap<string, readonly { before: TimelineClip; after: TimelineClip }[]>,
  allowShrink: boolean,
) {
  const clipsById = new Map(
    workBefore.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const cueFloors = referencedCueFloorByClip(workBefore);
  const opaquePrincipleIntervals = allowShrink
    ? collectOpaquePrincipleOverlayIntervals(workBefore, beforeClips)
    : [];
  const placements: MainPlacement[] = [];
  const transitionOverlaps = new Map<string, TransitionOverlap>();
  const clampedMainClips: ClampedMainClip[] = [];
  const occlusionRelaxedMainClipIds: string[] = [];
  const voiceTargetStarts = new Map<string, VoiceMove>();
  const clampEventsByVoiceTrack = new Map<string, ClampEvent[]>();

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

    const voiceHoldbackByTrack = new Map<string, number>();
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

      const owned = ownedVoicesByMain.get(main.clipId) ?? [];
      // 将前序主画因钳位产生的回退量应用到本镜头的归属旁白，保证主画起点与首条旁白的原相对关系不变。
      const effectiveVoiceEndByClip = new Map<string, number>();
      const ownedByVoiceTrack = new Map<string, OwnedVoice[]>();
      for (const entry of owned) {
        const list = ownedByVoiceTrack.get(entry.after.trackId);
        if (list) list.push(entry);
        else ownedByVoiceTrack.set(entry.after.trackId, [entry]);
      }
      for (const [vTrackId, entries] of ownedByVoiceTrack) {
        entries.sort((a, b) => a.before.range.startTick - b.before.range.startTick);
        const holdback = voiceHoldbackByTrack.get(vTrackId) ?? 0;
        const first = entries[0];
        let appliedShift = 0;
        if (holdback > 0 && first) {
          const origLead = first.before.range.startTick - oldStartTick;
          const desiredFirstStart = Math.max(0, startTick + origLead);
          appliedShift = Math.min(
            holdback,
            Math.max(0, desiredFirstStart - first.after.range.startTick),
          );
        }
        for (const entry of entries) {
          const shiftedStart = entry.after.range.startTick + appliedShift;
          const shiftedEnd = entry.after.range.endTick + appliedShift;
          effectiveVoiceEndByClip.set(entry.after.clipId, shiftedEnd);
          if (appliedShift > 0) {
            voiceTargetStarts.set(entry.after.clipId, {
              clipId: entry.after.clipId,
              trackId: vTrackId,
              startTick: shiftedStart,
            });
          }
        }
      }

      const effectiveEnd = (entry: OwnedVoice) =>
        effectiveVoiceEndByClip.get(entry.after.clipId) ?? entry.after.range.endTick;

      const baseEnd = startTick + oldDuration;
      let endTick = baseEnd;

      const affectedOwned = owned.filter(({ isAffected }) => isAffected);
      for (const entry of affectedOwned) {
        endTick = Math.max(endTick, effectiveEnd(entry));
      }

      if (allowShrink && endTick === baseEnd && affectedOwned.length > 0) {
        const origMaxVoiceEnd = Math.max(...owned.map(({ before }) => before.range.endTick));
        const afterMaxVoiceEnd = Math.max(...owned.map((entry) => effectiveEnd(entry)));
        const tailMargin = Math.max(0, oldEndTick - origMaxVoiceEnd);
        const desiredEnd = afterMaxVoiceEnd + tailMargin;
        if (desiredEnd < baseEnd) {
          const mainClip = clipsById.get(main.clipId);
          const cueFloor = cueFloors.get(main.clipId) ?? 0;
          // 变更前被叠加轨满幅不透明原理模板完全遮挡的主画画面不可见，放开动画时长下限但仍守护结构下限。
          const isOccluded = isRangeCoveredByIntervals(main.range, opaquePrincipleIntervals);
          const minSafe = minSafeMainDuration(
            mainClip,
            oldDuration,
            inOverlap,
            outOverlap,
            workBefore,
            cueFloor,
            isOccluded,
          );
          const nextFloor = effectiveMinStarts[index + 1] ?? 0;
          const nextFloorEnd =
            index + 1 < track.length && nextFloor > 0
              ? Math.min(baseEnd, nextFloor - (offsets[index + 1] ?? 0))
              : 0;
          const unclampedEnd = Math.min(
            baseEnd,
            Math.max(afterMaxVoiceEnd, desiredEnd, nextFloorEnd),
          );
          endTick = Math.min(baseEnd, Math.max(startTick + minSafe.ticks, unclampedEnd));

          if (isOccluded) {
            const minSafeWithAnimation = minSafeMainDuration(
              mainClip,
              oldDuration,
              inOverlap,
              outOverlap,
              workBefore,
              cueFloor,
              false,
            );
            const endTickWithAnimation = Math.min(
              baseEnd,
              Math.max(startTick + minSafeWithAnimation.ticks, unclampedEnd),
            );
            // 仅当放开动画下限确实让该主画比原先多收缩了时，才列入 occlusionRelaxedMainClipIds。
            if (endTick < endTickWithAnimation) {
              occlusionRelaxedMainClipIds.push(main.clipId);
            }
          }

          const clampDelta = endTick - unclampedEnd;
          if (clampDelta > 0) {
            const requestedTicks = baseEnd - unclampedEnd;
            const appliedTicks = baseEnd - endTick;
            clampedMainClips.push({
              clipId: main.clipId,
              title: mainClip?.title ?? '',
              requestedTicks,
              appliedTicks,
              unappliedSeconds: ticksToSeconds(clampDelta),
              reason: minSafe.reason,
            });
            // 只把差值累加到驱动本次收缩的人声轨，使后续旁白只能前移主画实际收缩的量。
            const shrunkTracks = new Set<string>();
            for (const entry of affectedOwned) {
              if (effectiveEnd(entry) < entry.before.range.endTick) {
                shrunkTracks.add(entry.after.trackId);
              }
            }
            if (shrunkTracks.size === 0) {
              for (const entry of affectedOwned) shrunkTracks.add(entry.after.trackId);
            }
            for (const vTrackId of shrunkTracks) {
              voiceHoldbackByTrack.set(
                vTrackId,
                (voiceHoldbackByTrack.get(vTrackId) ?? 0) + clampDelta,
              );
              const maxBeforeStart = Math.max(
                ...owned
                  .filter((entry) => entry.after.trackId === vTrackId)
                  .map((entry) => entry.before.range.startTick),
              );
              const events = clampEventsByVoiceTrack.get(vTrackId);
              if (events)
                events.push({ afterBeforeStartTick: maxBeforeStart, deltaTicks: clampDelta });
              else {
                clampEventsByVoiceTrack.set(vTrackId, [
                  { afterBeforeStartTick: maxBeforeStart, deltaTicks: clampDelta },
                ]);
              }
            }
          }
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

  // 主画区间外的未归属旁白（如片尾或幕间旁白）若曾因 ripple 前移，同样按前序钳位量回退。
  for (const { before, after } of unownedVoices) {
    const events = clampEventsByVoiceTrack.get(after.trackId);
    if (!events?.length) continue;
    const totalDelta = events.reduce(
      (sum, event) =>
        event.afterBeforeStartTick < before.range.startTick ? sum + event.deltaTicks : sum,
      0,
    );
    if (totalDelta <= 0 || after.range.startTick >= before.range.startTick) continue;
    const shift = Math.min(totalDelta, before.range.startTick - after.range.startTick);
    if (shift > 0) {
      voiceTargetStarts.set(after.clipId, {
        clipId: after.clipId,
        trackId: after.trackId,
        startTick: after.range.startTick + shift,
      });
    }
  }

  // 保障同轨人声回退后仍严格单调无重叠。
  for (const [vTrackId, entries] of allVoicesByTrack) {
    if (!entries.some(({ after }) => voiceTargetStarts.has(after.clipId))) continue;
    const ordered = [...entries].sort((a, b) => a.after.range.startTick - b.after.range.startTick);
    let prevEnd = 0;
    for (const { after } of ordered) {
      const planned = voiceTargetStarts.get(after.clipId);
      const currentStart = planned?.startTick ?? after.range.startTick;
      const safeStart = Math.max(currentStart, prevEnd);
      if (safeStart !== after.range.startTick) {
        voiceTargetStarts.set(after.clipId, {
          clipId: after.clipId,
          trackId: vTrackId,
          startTick: safeStart,
        });
      }
      prevEnd = safeStart + (after.range.endTick - after.range.startTick);
    }
  }

  return {
    placements,
    transitionOverlaps,
    clampedMainClips,
    occlusionRelaxedMainClipIds,
    voiceMoves: [...voiceTargetStarts.values()],
  };
}

function planTrackMoves(
  work: WorkDocument,
  mainPlacements: readonly MainPlacement[],
  voiceMoves: readonly VoiceMove[],
  current: ReturnType<typeof resolveClipRanges>,
) {
  const targetStarts = new Map<string, number>();
  const trackByClip = new Map<string, string>();
  for (const { clipId, trackId, range } of mainPlacements) {
    targetStarts.set(clipId, range.startTick);
    trackByClip.set(clipId, trackId);
  }
  for (const { clipId, trackId, startTick } of voiceMoves) {
    targetStarts.set(clipId, startTick);
    trackByClip.set(clipId, trackId);
  }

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

  // 右移优先从右往左腾空，左移优先从左往右收拢，降低冲突重试并保持命令顺序稳定。
  const rightMoves: {
    clipId: string;
    trackId: string;
    offsetTicks: number;
    currentStart: number;
  }[] = [];
  const leftMoves: {
    clipId: string;
    trackId: string;
    offsetTicks: number;
    currentStart: number;
  }[] = [];
  for (const [clipId, offsetTicks] of offsets) {
    const trackId = trackByClip.get(clipId);
    if (!trackId) continue;
    const currentStart = current.ranges.get(clipId)?.startTick ?? 0;
    if (offsetTicks > 0) rightMoves.push({ clipId, trackId, offsetTicks, currentStart });
    else if (offsetTicks < 0) leftMoves.push({ clipId, trackId, offsetTicks, currentStart });
  }
  rightMoves.sort((a, b) => b.currentStart - a.currentStart);
  leftMoves.sort((a, b) => a.currentStart - b.currentStart);
  return [...rightMoves, ...leftMoves];
}

function addsTrackOverlap(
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
 * 同时支持旁白变长延展与变短收拢（可通过 `options.allowShrink: false` 关闭收缩）：
 * - 主画保留空白、转场重叠与最小时长安全边界；主画受钳位时将多余时长保留为镜尾停顿并回退后续旁白防止整片错位；
 * - 叠加轨支持单主画内部跟随、多主画整幕叠加起止边界映射与铺满全片水印裁尾，含显式 beats/stages 的受影响模板记入 beatsNeedRealign；
 * - 音频轨支持点状音效随主画位移（超尾夹回）与铺满全片底乐裁至新片尾（保留淡出与循环相位），其他音频不动；
 * - 任意定稿冲突撤回整批命令；刻度越界或挂靠关系无法排出合法时间轴时抛错，输入快照始终不变。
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
  const voiceTrackIds = new Set(
    workBeforeVoiceRetime.tracks.filter(({ kind }) => kind === 'voice').map(({ id }) => id),
  );
  const mainTracks = workBeforeVoiceRetime.tracks
    .filter(({ kind }) => kind === 'main')
    .map(({ id }) => before.filter(({ trackId }) => trackId === id).sort(byStartTick));
  const voiceTracksAfter = workAfterVoiceRetime.tracks
    .filter(({ kind }) => kind === 'voice')
    .map(({ id }) => after.filter(({ trackId }) => trackId === id).sort(byStartTick));
  const orderedMain = mainTracks.flat().sort(byStartTick);
  const ownedVoicesByMain = new Map<string, OwnedVoice[]>();
  const unownedVoices: { before: TimelineClip; after: TimelineClip }[] = [];
  const allVoicesByTrack = new Map<string, { before: TimelineClip; after: TimelineClip }[]>();

  for (const voice of before) {
    if (!voiceTrackIds.has(voice.trackId)) continue;
    const updated = voicesAfter.get(voice.clipId);
    if (!updated) continue;
    const trackList = allVoicesByTrack.get(updated.trackId);
    if (trackList) trackList.push({ before: voice, after: updated });
    else allVoicesByTrack.set(updated.trackId, [{ before: voice, after: updated }]);

    const owner = findMainOwner(voice.range, orderedMain);
    if (!owner) {
      unownedVoices.push({ before: voice, after: updated });
      continue;
    }
    const entry: OwnedVoice = {
      before: voice,
      after: updated,
      isAffected: !affected || affected.has(voice.clipId),
    };
    const list = ownedVoicesByMain.get(owner.clipId);
    if (list) list.push(entry);
    else ownedVoicesByMain.set(owner.clipId, [entry]);
  }

  const {
    placements,
    transitionOverlaps,
    clampedMainClips,
    occlusionRelaxedMainClipIds,
    voiceMoves,
  } = planMainRanges(
    workBeforeVoiceRetime,
    before,
    mainTracks,
    ownedVoicesByMain,
    unownedVoices,
    allVoicesByTrack,
    allowShrink,
  );
  const { edits: overlayEdits, beatsNeedRealign: overlayBeatsNeedRealign } = planOverlayFollowEdits(
    workBeforeVoiceRetime,
    before,
    orderedMain,
    placements,
  );
  const audioEdits = planAudioFollowEdits(workBeforeVoiceRetime, before, orderedMain, placements);

  // 合并带显式 beats/stages 且时长缩减或受钳位的主画自定义场景，确保导演能核对所有需重对齐节拍的镜头。
  const beatsNeedRealignSet = new Set(overlayBeatsNeedRealign);
  const clampedMainIds = new Set(clampedMainClips.map(({ clipId }) => clipId));
  const beforeMainById = new Map(orderedMain.map((item) => [item.clipId, item]));
  const clipsById = new Map(
    workBeforeVoiceRetime.tracks.flatMap(({ clips }) =>
      clips.map((clip) => [clip.id, clip] as const),
    ),
  );
  for (const placement of placements) {
    const oldMain = beforeMainById.get(placement.clipId);
    const clip = clipsById.get(placement.clipId);
    if (!oldMain || !clip) continue;
    const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
    if (payload?.kind !== 'custom_scene' || !hasExplicitSceneTiming(payload.props)) continue;
    const oldDur = oldMain.range.endTick - oldMain.range.startTick;
    const newDur = placement.range.endTick - placement.range.startTick;
    if (newDur !== oldDur || clampedMainIds.has(placement.clipId)) {
      beatsNeedRealignSet.add(placement.clipId);
    }
  }

  return applyVisualSyncPlan(
    workAfterVoiceRetime,
    mainTracks,
    voiceTracksAfter,
    placements,
    voiceMoves,
    ownedVoicesByMain,
    transitionOverlaps,
    overlayEdits,
    audioEdits,
    clampedMainClips,
    [...beatsNeedRealignSet],
    occlusionRelaxedMainClipIds,
  );
}

function applyVisualSyncPlan(
  work: WorkDocument,
  mainTracks: readonly TimelineClip[][],
  voiceTracks: readonly TimelineClip[][],
  placements: readonly MainPlacement[],
  voiceMoves: readonly VoiceMove[],
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>,
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>,
  overlayEdits: readonly OverlayFollowEdit[],
  audioEdits: readonly AudioFollowEdit[],
  clampedMainClips: readonly ClampedMainClip[],
  beatsNeedRealign: readonly string[],
  occlusionRelaxedMainClipIds: readonly string[],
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
    clampedMainClips: [],
    beatsNeedRealign: [],
    beatsNeedRealignDetails: [],
    occlusionRelaxedMainClipIds: [],
  });
  const result: VisualSyncPlan = {
    commands,
    blockedByLockedClipIds,
    extendedMainClipIds,
    shrunkMainClipIds,
    clampedMainClips: [...clampedMainClips],
    beatsNeedRealign: [...beatsNeedRealign],
    beatsNeedRealignDetails: [],
    occlusionRelaxedMainClipIds: [...occlusionRelaxedMainClipIds],
  };
  if (!placements.length) return result;

  const nonOverlapTracks = [...mainTracks, ...voiceTracks];
  let draft = work;
  let current = resolveClipRanges(draft);
  function tryCommand(command: ProposedCommand): boolean {
    const checked = ProposedCommandSchema.parse(command);
    const next = applyCommandToCopy(draft, checked);
    const resolved = resolveClipRanges(next);
    if (addsTrackOverlap(nonOverlapTracks, current.ranges, resolved.ranges, transitionOverlaps))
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

  // 第二阶段：联合移动主画片段与因钳位需要回退的旁白片段，统一按挂靠拓扑扣除继承位移。
  const moves = planTrackMoves(draft, placements, voiceMoves, current);
  while (moves.length) {
    const moved = moves.findIndex(({ clipId, trackId, offsetTicks }) => {
      const range = current.ranges.get(clipId);
      if (!range) throw new Error(`缺少待同步的片段 ${clipId}`);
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

  // 第四阶段：同步叠加轨（先 move_clip 平移入点保留局部坐标，再按需 trim_clip 调整尾点）。
  for (const { clipId, trackId, newRange } of overlayEdits) {
    const actual = current.ranges.get(clipId);
    if (!actual) continue;
    if (actual.startTick !== newRange.startTick) {
      if (!tryCommand({ type: 'move_clip', clipId, trackId, startTick: newRange.startTick }))
        throw new Error(`主画同步无法跟随移动叠加轨片段 ${clipId}`);
      if (blockedByLockedClipIds.length) return aborted();
    }
    const afterMove = current.ranges.get(clipId);
    if (afterMove && afterMove.endTick !== newRange.endTick) {
      if (!tryCommand({ type: 'trim_clip', clipId, range: newRange }))
        throw new Error(`主画同步无法调整叠加轨片段时长 ${clipId}`);
      if (blockedByLockedClipIds.length) return aborted();
    }
  }

  // 第五阶段：同步音频轨（点状音效跟随平移；铺满全片底乐先保尾部淡出窗再裁至新片尾）。
  for (const { clipId, trackId, newRange, tailFadeUpdates } of audioEdits) {
    const actual = current.ranges.get(clipId);
    if (!actual) continue;
    for (const effect of tailFadeUpdates) {
      if (!tryCommand({ type: 'update_effect', clipId, effect }))
        throw new Error(`主画同步无法保留底乐淡出效果 ${clipId}`);
      if (blockedByLockedClipIds.length) return aborted();
    }
    if (actual.startTick !== newRange.startTick) {
      if (!tryCommand({ type: 'move_clip', clipId, trackId, startTick: newRange.startTick }))
        throw new Error(`主画同步无法跟随移动音频片段 ${clipId}`);
      if (blockedByLockedClipIds.length) return aborted();
    }
    const afterMove = current.ranges.get(clipId);
    if (afterMove && afterMove.endTick !== newRange.endTick) {
      if (!tryCommand({ type: 'trim_clip', clipId, range: newRange }))
        throw new Error(`主画同步无法裁切音频片段至新片尾 ${clipId}`);
      if (blockedByLockedClipIds.length) return aborted();
    }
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
  result.beatsNeedRealignDetails = buildBeatsNeedRealignDetails(
    draft,
    finalRanges,
    beatsNeedRealign,
  );
  return result;
}
