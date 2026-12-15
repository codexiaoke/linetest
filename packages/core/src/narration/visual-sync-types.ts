import {
  TICKS_PER_SECOND,
  type ProposedCommand,
  type SceneTemplateId,
  type TickRange,
} from '@linetest/contracts';
import type { AudioFollowEdit } from './narration-follow-audio.js';
import type { MainPlacement, OverlayFollowEdit, TimelineClip } from './narration-follow-sync.js';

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

export interface VoiceMove {
  clipId: string;
  trackId: string;
  startTick: number;
}

export interface TransitionOverlap {
  fromClipId: string;
  ticks: number;
}

export interface OwnedVoice {
  before: TimelineClip;
  after: TimelineClip;
  isAffected: boolean;
}

export interface VoicePair {
  before: TimelineClip;
  after: TimelineClip;
}

export interface ClampEvent {
  afterBeforeStartTick: number;
  deltaTicks: number;
}

export interface PlannedMainRanges {
  placements: MainPlacement[];
  transitionOverlaps: Map<string, TransitionOverlap>;
  clampedMainClips: ClampedMainClip[];
  occlusionRelaxedMainClipIds: string[];
  voiceMoves: VoiceMove[];
}

export interface VisualSyncApplyContext {
  mainTracks: readonly TimelineClip[][];
  voiceTracks: readonly TimelineClip[][];
  placements: readonly MainPlacement[];
  voiceMoves: readonly VoiceMove[];
  ownedVoicesByMain: ReadonlyMap<string, OwnedVoice[]>;
  transitionOverlaps: ReadonlyMap<string, TransitionOverlap>;
  overlayEdits: readonly OverlayFollowEdit[];
  audioEdits: readonly AudioFollowEdit[];
  clampedMainClips: readonly ClampedMainClip[];
  beatsNeedRealign: readonly string[];
  occlusionRelaxedMainClipIds: readonly string[];
}

export function byStartTick(a: TimelineClip, b: TimelineClip): number {
  return a.range.startTick - b.range.startTick;
}

export function ticksToSeconds(ticks: number): number {
  const exact = ticks / TICKS_PER_SECOND;
  const rounded = Number(exact.toFixed(4));
  return rounded > 0 ? rounded : exact;
}

export function formatSecondsLabel(ticks: number): string {
  return Number((ticks / TICKS_PER_SECOND).toFixed(2)).toString();
}

export function roundSecondsTwoDecimals(ticks: number): number {
  return Number((ticks / TICKS_PER_SECOND).toFixed(2));
}

export function emptyRangeBounds(range: TickRange): number {
  return range.endTick - range.startTick;
}
