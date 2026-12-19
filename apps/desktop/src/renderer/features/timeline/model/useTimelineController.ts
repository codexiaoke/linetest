import { useMemo, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import type { TickRange } from '@linetest/contracts';
import { tickFrame } from '../../../shared/model';
import { buildTimelineContextActions } from './timeline-context-actions';
import type {
  CopiedClip,
  DropPreview,
  MarqueeRect,
  TimelineMenuState,
  TimelinePanelProps,
  TransitionDropPreview,
} from './timeline-types';
import { useTimelineClipCommands } from './useTimelineCommands';
import { useTimelineDerived } from './useTimelineDerived';
import { useTimelineDrop } from './useTimelineDrop';
import { useTimelineSelection } from './useTimelineSelection';
import { useTimelineShortcuts } from './useTimelineShortcuts';
import { useTimelineTrackCommands } from './useTimelineTrackCommands';
import { useTimelineViewport } from './useTimelineViewport';

function useTimelinePanelState() {
  const [zoom, setZoom] = useState(1);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [multiIds, setMultiIds] = useState<readonly string[]>([]);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [contextMenu, setContextMenu] = useState<TimelineMenuState | null>(null);
  const [selection, setSelection] = useState<TickRange>();
  const [clipboard, setClipboard] = useState<readonly CopiedClip[]>([]);
  const [groupDeltaTicks, setGroupDeltaTicks] = useState<number | null>(null);
  const [revealedTrackIds, setRevealedTrackIds] = useState<readonly string[]>([]);
  const [dropPreview, setDropPreview] = useState<DropPreview | null>(null);
  const [transitionPreview, setTransitionPreview] = useState<TransitionDropPreview | null>(null);
  return {
    zoom,
    setZoom,
    snapEnabled,
    setSnapEnabled,
    multiIds,
    setMultiIds,
    marquee,
    setMarquee,
    contextMenu,
    setContextMenu,
    selection,
    setSelection,
    clipboard,
    setClipboard,
    groupDeltaTicks,
    setGroupDeltaTicks,
    revealedTrackIds,
    setRevealedTrackIds,
    dropPreview,
    setDropPreview,
    transitionPreview,
    setTransitionPreview,
  };
}

function useTimelineMenuActions(input: {
  props: TimelinePanelProps;
  state: ReturnType<typeof useTimelinePanelState>;
  derived: ReturnType<typeof useTimelineDerived>;
  sel: ReturnType<typeof useTimelineSelection>;
  clipCmds: ReturnType<typeof useTimelineClipCommands>;
  trackCmds: ReturnType<typeof useTimelineTrackCommands>;
}) {
  const { props, state, derived, sel, clipCmds, trackCmds } = input;
  return useMemo(
    () =>
      buildTimelineContextActions({
        contextMenu: state.contextMenu,
        view: props.view,
        allClipMap: derived.allClipMap,
        timings: derived.timings,
        selectedIds: sel.selectedIds,
        clipboardCount: state.clipboard.length,
        baseEditable: sel.baseEditable,
        tick: props.tick,
        span: derived.span,
        composer: sel.composer,
        playLoop: props.playLoop,
        onOpenClipSource: props.onOpenClipSource,
        send: props.send,
        applyTransitionToSeam: trackCmds.applyTransitionToSeam,
        setClipboard: state.setClipboard,
        handlePaste: clipCmds.handlePaste,
        handleDuplicate: clipCmds.handleDuplicate,
        toggleLock: clipCmds.toggleLock,
      }),
    [
      clipCmds.handleDuplicate,
      clipCmds.handlePaste,
      clipCmds.toggleLock,
      derived.allClipMap,
      derived.span,
      derived.timings,
      props.onOpenClipSource,
      props.playLoop,
      props.send,
      props.tick,
      props.view,
      sel.baseEditable,
      sel.composer,
      sel.selectedIds,
      state.clipboard.length,
      state.contextMenu,
      state.setClipboard,
      trackCmds.applyTransitionToSeam,
    ],
  );
}

function useTimelineInteractions(input: {
  props: TimelinePanelProps;
  state: ReturnType<typeof useTimelinePanelState>;
  derived: ReturnType<typeof useTimelineDerived>;
  sel: ReturnType<typeof useTimelineSelection>;
  viewport: ReturnType<typeof useTimelineViewport>;
}) {
  const { props, state, derived, sel, viewport } = input;
  const { view, clip, tick, seek, select, send } = props;
  const clipCmds = useTimelineClipCommands({
    view,
    clip,
    tick,
    baseEditable: sel.baseEditable,
    timings: derived.timings,
    selectedIds: sel.selectedIds,
    allSelectedLocked: sel.allSelectedLocked,
    clipboard: state.clipboard,
    send,
    select,
    deselect: sel.deselect,
    setMultiIds: state.setMultiIds,
    setClipboard: state.setClipboard,
    setGroupDeltaTicks: state.setGroupDeltaTicks,
  });
  const trackCmds = useTimelineTrackCommands({
    view,
    baseEditable: sel.baseEditable,
    timings: derived.timings,
    revealedTrackIds: state.revealedTrackIds,
    overlapCount: derived.overlaps.length,
    send,
    runBatch: clipCmds.runBatch,
    select,
    setRevealedTrackIds: state.setRevealedTrackIds,
  });
  const drop = useTimelineDrop({
    view,
    assets: derived.assets,
    baseEditable: sel.baseEditable,
    surface: viewport.surface,
    span: derived.span,
    tick,
    snapEnabled: state.snapEnabled,
    points: derived.points,
    send,
    runBatch: clipCmds.runBatch,
    select,
    applyTransitionToSeam: trackCmds.applyTransitionToSeam,
    setDropPreview: state.setDropPreview,
    setTransitionPreview: state.setTransitionPreview,
  });
  useTimelineShortcuts({
    baseEditable: sel.baseEditable,
    clip,
    clipboardCount: state.clipboard.length,
    selectedCount: sel.selectedIds.size,
    displayTracks: derived.displayTracks,
    setZoom: state.setZoom,
    setMultiIds: state.setMultiIds,
    setSelection: state.setSelection,
    setContextMenu: state.setContextMenu,
    select,
    deselect: sel.deselect,
    handleCopy: clipCmds.handleCopy,
    handlePaste: clipCmds.handlePaste,
    handleDuplicate: clipCmds.handleDuplicate,
    handleDeleteSelected: clipCmds.handleDeleteSelected,
    handleSplitSelected: clipCmds.handleSplitSelected,
  });
  const scrub = useDrag(
    ({ xy: [x], active }) => {
      props.onScrubbingChange?.(active);
      const box = viewport.surface.current?.getBoundingClientRect();
      if (box?.width) seek(tickFrame(((x - box.left) * derived.span) / box.width, view.work.fps));
    },
    { pointer: { keys: false } },
  );
  return { clipCmds, trackCmds, drop, scrub };
}

/** 汇总时间轴全部状态、派生视图、快捷键、拖放与右键菜单逻辑，供 TimelinePanel 渲染组装。 */
export function useTimelineController(props: TimelinePanelProps) {
  const { expanded = true, view, clip, tick, select } = props;
  const state = useTimelinePanelState();
  const derived = useTimelineDerived(view, state.revealedTrackIds);
  const sel = useTimelineSelection({
    view,
    clip,
    tick,
    end: derived.end,
    allClipMap: derived.allClipMap,
    timings: derived.timings,
    displayTracks: derived.displayTracks,
    multiIds: state.multiIds,
    selection: state.selection,
    select,
    setMultiIds: state.setMultiIds,
    setSelection: state.setSelection,
    setContextMenu: state.setContextMenu,
  });
  const viewport = useTimelineViewport({
    expanded,
    transitionCount: view.work.transitions.length,
    zoom: state.zoom,
    setZoom: state.setZoom,
    selectedIds: sel.selectedIds,
    select,
    deselect: sel.deselect,
    setMarquee: state.setMarquee,
    setMultiIds: state.setMultiIds,
    setContextMenu: state.setContextMenu,
  });
  const { clipCmds, trackCmds, drop, scrub } = useTimelineInteractions({
    props,
    state,
    derived,
    sel,
    viewport,
  });
  const contextActions = useTimelineMenuActions({
    props,
    state,
    derived,
    sel,
    clipCmds,
    trackCmds,
  });
  return { state, derived, sel, viewport, clipCmds, trackCmds, drop, scrub, contextActions };
}
