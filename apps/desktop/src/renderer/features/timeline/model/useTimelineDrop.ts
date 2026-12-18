import {
  useCallback,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { AssetRecord, TransitionSpec, WorkCommand } from '@linetest/contracts';
import {
  clearActiveTimelineDrag,
  peekActiveTimelineDrag,
  readTimelineDrag,
  type Send,
  type WorkView,
} from '../../../shared/model';
import { dispatchLaneDrop } from './timeline-drop';
import { findNearestTrackSeam, snapClientXToTick } from './timeline-seam';
import {
  isLaneDropPayload,
  type DropPreview,
  type LaneDropTargetId,
  type TimelinePoint,
  type TransitionDropPreview,
} from './timeline-types';

export interface UseTimelineDropInput {
  view: WorkView;
  assets: ReadonlyMap<string, AssetRecord>;
  baseEditable: boolean;
  surface: RefObject<HTMLDivElement | null>;
  span: number;
  tick: number;
  snapEnabled: boolean;
  points: readonly TimelinePoint[];
  send: Send;
  runBatch: (list: WorkCommand[]) => Promise<boolean>;
  select: (id: string, frame?: number) => void;
  applyTransitionToSeam: (
    fromClipId: string,
    toClipId: string,
    kind: TransitionSpec['kind'],
  ) => void;
  setDropPreview: Dispatch<SetStateAction<DropPreview | null>>;
  setTransitionPreview: Dispatch<SetStateAction<TransitionDropPreview | null>>;
}

function previewZoneDragOver(input: {
  e: React.DragEvent;
  zone: '__new_overlay__' | '__new_audio__';
  clientXToTick: (clientX: number, durationTicks: number) => number;
  setDropPreview: Dispatch<SetStateAction<DropPreview | null>>;
}): void {
  const { e, zone, clientXToTick, setDropPreview } = input;
  const active = peekActiveTimelineDrag();
  if (!isLaneDropPayload(active)) return;
  if (
    zone === '__new_overlay__' &&
    (active.kind === 'bgm_preset' || active.kind === 'sfx_preset')
  ) {
    return;
  }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const startTick = clientXToTick(e.clientX, active.durationTicks);
  setDropPreview({ trackId: zone, startTick, durationTicks: active.durationTicks });
}

function previewLaneDragOver(input: {
  e: React.DragEvent;
  trackId: string;
  view: WorkView;
  box: DOMRect | undefined;
  span: number;
  clientXToTick: (clientX: number, durationTicks: number) => number;
  setDropPreview: Dispatch<SetStateAction<DropPreview | null>>;
  setTransitionPreview: Dispatch<SetStateAction<TransitionDropPreview | null>>;
}): void {
  const { e, trackId, view, box, span, clientXToTick, setDropPreview, setTransitionPreview } =
    input;
  const active = peekActiveTimelineDrag();
  if (!active) return;
  if (active.kind === 'transition') {
    const seam = findNearestTrackSeam({ view, trackId, clientX: e.clientX, box, span });
    if (!seam) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropPreview(null);
    setTransitionPreview({
      trackId,
      fromClipId: seam.from.clipId,
      toClipId: seam.to.clipId,
      seamTick: seam.seamTick,
      kind: active.transitionKind,
    });
    return;
  }
  if (!isLaneDropPayload(active)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  setTransitionPreview(null);
  const startTick = clientXToTick(e.clientX, active.durationTicks);
  setDropPreview({ trackId, startTick, durationTicks: active.durationTicks });
}

function performLaneDrop(input: {
  e: React.DragEvent;
  targetTrackId: LaneDropTargetId;
  ctx: UseTimelineDropInput;
  clientXToTick: (clientX: number, durationTicks: number) => number;
}): void {
  const { e, targetTrackId, ctx, clientXToTick } = input;
  const dropped = readTimelineDrag(e.dataTransfer);
  if (!dropped) return;
  if (dropped.kind === 'transition') {
    if (targetTrackId === '__new_overlay__' || targetTrackId === '__new_audio__') return;
    const seam = findNearestTrackSeam({
      view: ctx.view,
      trackId: targetTrackId,
      clientX: e.clientX,
      box: ctx.surface.current?.getBoundingClientRect(),
      span: ctx.span,
    });
    if (!seam) return;
    e.preventDefault();
    clearActiveTimelineDrag();
    ctx.applyTransitionToSeam(seam.from.clipId, seam.to.clipId, dropped.transitionKind);
    return;
  }
  if (!isLaneDropPayload(dropped)) return;
  e.preventDefault();
  clearActiveTimelineDrag();
  dispatchLaneDrop({
    dropped,
    targetTrackId,
    dropTick: clientXToTick(e.clientX, dropped.durationTicks),
    view: ctx.view,
    assets: ctx.assets,
    send: ctx.send,
    runBatch: ctx.runBatch,
    select: ctx.select,
  });
}

/** 管理时间轴轨道与顶底新建区的拖放预览与释放落轨逻辑。 */
export function useTimelineDrop(input: UseTimelineDropInput) {
  const { baseEditable, surface, span, snapEnabled, points, setDropPreview, setTransitionPreview } =
    input;

  // 事件读取最近一次已提交的播放头与命令上下文，避免每个时钟刻度都使整条轨道失效。
  const current = useRef(input);
  useLayoutEffect(() => {
    current.current = input;
  }, [input]);

  const clientXToTick = useCallback(
    (clientX: number, durationTicks: number) =>
      snapClientXToTick({
        clientX,
        box: surface.current?.getBoundingClientRect(),
        span,
        fallbackTick: current.current.tick,
        snapEnabled,
        points,
        durationTicks,
      }),
    [points, snapEnabled, span, surface],
  );

  const handleZoneDragOver = useCallback(
    (e: React.DragEvent, zone: '__new_overlay__' | '__new_audio__') => {
      if (baseEditable) previewZoneDragOver({ e, zone, clientXToTick, setDropPreview });
    },
    [baseEditable, clientXToTick, setDropPreview],
  );

  const handleZoneDragLeave = useCallback(
    (zone: '__new_overlay__' | '__new_audio__') => {
      setDropPreview((cur) => (cur?.trackId === zone ? null : cur));
    },
    [setDropPreview],
  );

  const handleLaneDragOver = useCallback(
    (e: React.DragEvent, trackId: string) => {
      if (!baseEditable) return;
      previewLaneDragOver({
        e,
        trackId,
        view: input.view,
        box: surface.current?.getBoundingClientRect(),
        span,
        clientXToTick,
        setDropPreview,
        setTransitionPreview,
      });
    },
    [baseEditable, clientXToTick, input.view, setDropPreview, setTransitionPreview, span, surface],
  );

  const handleLaneDragLeave = useCallback(
    (e: React.DragEvent, trackId: string) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setDropPreview((cur) => (cur?.trackId === trackId ? null : cur));
        setTransitionPreview((cur) => (cur?.trackId === trackId ? null : cur));
      }
    },
    [setDropPreview, setTransitionPreview],
  );

  const handleLaneDrop = useCallback(
    (e: React.DragEvent, targetTrackId: LaneDropTargetId) => {
      setDropPreview(null);
      setTransitionPreview(null);
      if (baseEditable) performLaneDrop({ e, targetTrackId, ctx: current.current, clientXToTick });
    },
    [baseEditable, clientXToTick, setDropPreview, setTransitionPreview],
  );

  return {
    handleZoneDragOver,
    handleZoneDragLeave,
    handleLaneDragOver,
    handleLaneDragLeave,
    handleLaneDrop,
  };
}
