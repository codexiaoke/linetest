import { useRef, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import type { TickRange, WorkCommand } from '@linetest/contracts';
import { command, type ClipView, type Send, type Timing } from '../../../shared/model';
import { gestureCommand, type GestureMode } from '../timeline-snap';
import type { TimelinePoint } from './timeline-types';

interface DragStartState {
  mode: GestureMode;
  width: number;
  targets: number[];
}

export interface UseClipDragInput {
  clip: ClipView;
  timing: Timing;
  duration: number;
  points: readonly TimelinePoint[];
  snapEnabled: boolean;
  editable: boolean;
  multiSelected: boolean;
  onGroupDrag?: ((deltaTicks: number, done: boolean) => void) | undefined;
  send?: Send | undefined;
  rangesForTrack?: ((trackId: string, excludeClipId: string) => readonly TickRange[]) | undefined;
  onMoveToNewTrack?:
    ((clip: ClipView, startTick: number, zone: 'overlay' | 'audio') => void) | undefined;
}

function readDragStart(
  event: Event,
  clipId: string,
  points: readonly TimelinePoint[],
  snapEnabled: boolean,
): DragStartState | null {
  const el = event.currentTarget;
  if (!(el instanceof HTMLElement)) return null;
  const laneEl = el.closest<HTMLElement>('[data-track]');
  const edge = event.target instanceof HTMLElement ? event.target.dataset.edge : undefined;
  const mode: GestureMode = edge === 'left' || edge === 'right' ? edge : 'move';
  return {
    mode,
    width: laneEl?.getBoundingClientRect().width ?? 0,
    targets: snapEnabled ? points.filter((p) => p.owner !== clipId).map((p) => p.tick) : [],
  };
}

function detectNewTrackZone(
  hitEl: Element | null,
  hoveredTrackId: string | undefined,
  y: number,
): 'overlay' | 'audio' | undefined {
  const newTrackZone = hitEl?.closest<HTMLElement>('[data-new-track-drop]');
  if (newTrackZone) {
    return newTrackZone.dataset.newTrackDrop === 'overlay' ? 'overlay' : 'audio';
  }
  if (hoveredTrackId) return undefined;
  const firstLane = hitEl
    ?.closest<HTMLElement>('[data-timeline-surface]')
    ?.querySelector<HTMLElement>('[data-track]');
  return firstLane && y < firstLane.getBoundingClientRect().top ? 'overlay' : undefined;
}

function resolveHoveredDropTarget(
  x: number,
  y: number,
  mode: GestureMode,
  defaultTrackId: string,
): {
  hoveredTrackId: string | undefined;
  targetTrackId: string;
  zoneKind: 'overlay' | 'audio' | undefined;
} {
  const hitEl =
    typeof document !== 'undefined' && 'elementFromPoint' in document
      ? document.elementFromPoint(x, y)
      : null;
  const hoveredTrackId = hitEl?.closest<HTMLElement>('[data-track]')?.dataset.track;
  const zoneKind = detectNewTrackZone(hitEl, hoveredTrackId, y);
  const targetTrackId = mode === 'move' ? (hoveredTrackId ?? defaultTrackId) : defaultTrackId;
  return { hoveredTrackId, targetTrackId, zoneKind };
}

function rangeFromGestureCommand(cmd: WorkCommand, original: TickRange): TickRange {
  if (cmd.type === 'trim_clip') return cmd.range;
  if (cmd.type === 'move_clip') {
    return {
      startTick: cmd.startTick,
      endTick: cmd.startTick + original.endTick - original.startTick,
    };
  }
  return original;
}

function commitClipGesture(input: {
  mode: GestureMode;
  clip: ClipView;
  timing: Timing;
  hoveredTrackId: string | undefined;
  zoneKind: 'overlay' | 'audio' | undefined;
  nextRange: TickRange;
  cmd: WorkCommand;
  send: Send;
  onMoveToNewTrack?:
    ((clip: ClipView, startTick: number, zone: 'overlay' | 'audio') => void) | undefined;
}): void {
  const { mode, clip, timing, hoveredTrackId, zoneKind, nextRange, cmd, send, onMoveToNewTrack } =
    input;
  if (mode === 'move' && zoneKind && onMoveToNewTrack) {
    onMoveToNewTrack(clip, nextRange.startTick, zoneKind);
    return;
  }
  const movedTrack = Boolean(hoveredTrackId && hoveredTrackId !== timing.trackId);
  const changedRange =
    nextRange.startTick !== timing.range.startTick || nextRange.endTick !== timing.range.endTick;
  if (movedTrack || changedRange) void send(command(cmd));
}

function applySingleClipStep(input: {
  gesture: DragStartState;
  dx: number;
  x: number;
  y: number;
  last: boolean;
  props: UseClipDragInput;
  send: Send;
  setDraft: (range: TickRange | null) => void;
}): void {
  const { gesture, dx, x, y, last, props, send, setDraft } = input;
  const { clip, timing, duration, rangesForTrack, onMoveToNewTrack } = props;
  const { hoveredTrackId, targetTrackId, zoneKind } = resolveHoveredDropTarget(
    x,
    y,
    gesture.mode,
    timing.trackId,
  );
  const occupiedRanges = rangesForTrack ? rangesForTrack(targetTrackId, clip.id) : [];
  const cmd = gestureCommand({
    mode: gesture.mode,
    timing,
    deltaTicks: (dx * duration) / gesture.width,
    targets: gesture.targets,
    tolerance: (7 * duration) / gesture.width,
    trackId: targetTrackId,
    occupiedRanges,
  });
  const nextRange = rangeFromGestureCommand(cmd, timing.range);
  if (!last) {
    setDraft(nextRange);
    return;
  }
  setDraft(null);
  commitClipGesture({
    mode: gesture.mode,
    clip,
    timing,
    hoveredTrackId,
    zoneKind,
    nextRange,
    cmd,
    send,
    onMoveToNewTrack,
  });
}

function abortDragIfNeeded(input: {
  last: boolean;
  tap: boolean;
  blocked: boolean;
  multiSelected: boolean;
  onGroupDrag?: ((deltaTicks: number, done: boolean) => void) | undefined;
  setDraft: (range: TickRange | null) => void;
  clearStart: () => void;
}): boolean {
  const { last, tap, blocked, multiSelected, onGroupDrag, setDraft, clearStart } = input;
  if (last && tap) {
    setDraft(null);
    clearStart();
    return true;
  }
  if (!blocked) return false;
  setDraft(null);
  if (multiSelected && onGroupDrag) onGroupDrag(0, true);
  if (last) clearStart();
  return true;
}

/** 管理单个片段条的拖动移动、跨轨/新建轨及左右手柄裁切交互。 */
export function useClipDrag(props: UseClipDragInput) {
  const { clip, duration, points, snapEnabled, editable, multiSelected, onGroupDrag, send } = props;
  const [draft, setDraft] = useState<TickRange | null>(null);
  const start = useRef<DragStartState | null>(null);

  const bind = useDrag(
    ({ event, first, last, canceled, movement: [dx], xy: [x, y], tap }) => {
      if (first) start.current = readDragStart(event, clip.id, points, snapEnabled);
      const gesture = start.current;
      if (!gesture?.width) return;
      const blocked = !editable || clip.locks.locked || canceled || !send;
      const clearStart = () => {
        start.current = null;
      };
      if (
        abortDragIfNeeded({ last, tap, blocked, multiSelected, onGroupDrag, setDraft, clearStart })
      ) {
        return;
      }
      if (last) clearStart();
      // 多选状态下整段拖动交由时间轴统一整体平移，保持各片段相对时距。
      if (gesture.mode === 'move' && multiSelected && onGroupDrag) {
        onGroupDrag((dx * duration) / gesture.width, last);
        return;
      }
      if (send) applySingleClipStep({ gesture, dx, x, y, last, props, send, setDraft });
    },
    { filterTaps: true, threshold: 0, pointer: { keys: false } },
  );

  return { draft, bind };
}
