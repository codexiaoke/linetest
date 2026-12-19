import type { ContextType } from 'react';
import { promptReferenceLabel, type TrackKind, type TransitionSpec } from '@linetest/contracts';
import type {
  Audition,
  ClipView,
  DirectorComposerContext,
  Send,
  TimelineDragPayload,
  WorkView,
} from '../../../shared/model';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 16;
export const ADD_TRACK_KINDS: readonly TrackKind[] = ['overlay', 'voice', 'audio', 'cue'];

export type TimelineFps = WorkView['work']['fps'];
export type TimelineComposer = ContextType<typeof DirectorComposerContext>;

export function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

export function clipReference(clip: ClipView) {
  const ref = { kind: 'clip' as const, clipId: clip.id };
  return { ...ref, label: promptReferenceLabel(ref, clip.title || clip.id) };
}

/** 剪贴板中的单条片段副本，记录相对整组起点的偏移与原轨道语义。 */
export interface CopiedClip {
  readonly trackId: string;
  readonly trackKind: TrackKind;
  readonly offsetTicks: number;
  readonly clip: ClipView;
}

/** 词节点使用绝对刻度；轨道序号用于连回当前呈现顺序中的目标。 */
export interface TimelinePoint {
  owner: string;
  trackIndex: number;
  tick: number;
  cue?: string | undefined;
  label?: string | undefined;
}

export interface ContextMenuAction {
  label: string;
  shortcut?: string | undefined;
  danger?: boolean | undefined;
  disabled?: boolean | undefined;
  separatorBefore?: boolean | undefined;
  run: () => void;
}

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DropPreview {
  trackId: string;
  startTick: number;
  durationTicks: number;
}

export interface TransitionDropPreview {
  trackId: string;
  fromClipId: string;
  toClipId: string;
  seamTick: number;
  kind: TransitionSpec['kind'];
}

export type TimelineMenuState =
  | { kind: 'clip'; id: string; x: number; y: number }
  | { kind: 'transition'; transitionId: string; x: number; y: number };

export type LaneDropTargetId = string | '__new_overlay__' | '__new_audio__';

export type LaneDropPayload = Extract<
  TimelineDragPayload,
  {
    kind:
      | 'asset'
      | 'primitive'
      | 'cosmic_widget'
      | 'scene_template'
      | 'component_template'
      | 'bgm_preset'
      | 'sfx_preset';
  }
>;

export function isLaneDropPayload(
  payload: TimelineDragPayload | undefined,
): payload is LaneDropPayload {
  return (
    payload !== undefined &&
    (payload.kind === 'asset' ||
      payload.kind === 'primitive' ||
      payload.kind === 'cosmic_widget' ||
      payload.kind === 'scene_template' ||
      payload.kind === 'component_template' ||
      payload.kind === 'bgm_preset' ||
      payload.kind === 'sfx_preset')
  );
}

export interface TimelinePanelProps {
  hasMessages?: boolean;
  /** 默认展开多轨时间轴；支持一键收起为精简分镜故事条。 */
  expanded?: boolean;
  onToggleExpand?: () => void;
  audition: Audition;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  /** 拖动期间允许预览按显示尺寸取帧，松手时恢复精细画面。 */
  onScrubbingChange?: (active: boolean) => void;
  seek: (frame: number) => void;
  /** 循环试看转场切点区间（[startFrame, endFrame]），点击转场徽章直接播放。 */
  playLoop?: (startFrame: number, endFrame: number) => void;
  select: (id: string, frame?: number) => void;
  onOpenClipSource?: (clip: ClipView) => void;
  send: Send;
}
