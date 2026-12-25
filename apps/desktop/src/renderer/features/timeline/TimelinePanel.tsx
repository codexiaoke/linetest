import { memo } from 'react';
import type { TimelinePanelProps } from './model/timeline-types';
import { useTimelineController } from './model/useTimelineController';
import { ContextMenu } from '../../shared/ui';
import { StoryStrip } from './ui/StoryStrip';
import { TimelineSurface } from './ui/TimelineSurface';
import { TimelineToolbar } from './ui/TimelineToolbar';
import { TrackSidebar } from './ui/TrackSidebar';
import s from './TimelinePanel.module.css';

/** 融合对话引用与高频微调的多轨时间轴：支持拖动/裁切/切分/复制粘贴/删除/吸附/轨道增益，同时保留定稿锁与导演引用。 */
export const TimelinePanel = memo(function TimelinePanel(props: TimelinePanelProps) {
  const {
    hasMessages = false,
    expanded = true,
    onToggleExpand,
    view,
    clip,
    tick,
    seek,
    playLoop,
    onOpenClipSource,
    send,
    audition,
    toggleAudition,
  } = props;
  const { state, derived, sel, viewport, clipCmds, trackCmds, drop, scrub, contextActions } =
    useTimelineController(props);

  return (
    <section
      className={s.timeline}
      data-compact={!expanded || undefined}
      aria-label="多轨语义时间轴"
    >
      <TimelineToolbar
        expanded={expanded}
        onToggleExpand={onToggleExpand}
        isMulti={sel.isMulti}
        selectedCount={sel.selectedIds.size}
        unlockedSelectedCount={sel.unlockedSelectedCount}
        allSelectedLocked={sel.allSelectedLocked}
        clip={clip}
        baseEditable={sel.baseEditable}
        clipEditable={sel.clipEditable}
        canSplitClip={sel.canSplitClip}
        overlapCount={derived.overlaps.length}
        snapEnabled={state.snapEnabled}
        zoom={state.zoom}
        send={send}
        onOpenClipSource={onOpenClipSource}
        setSnapEnabled={state.setSnapEnabled}
        setZoom={state.setZoom}
        toggleLock={clipCmds.toggleLock}
        toggleSelectedLocks={clipCmds.toggleSelectedLocks}
        handleCopy={clipCmds.handleCopy}
        handleDuplicate={clipCmds.handleDuplicate}
        handleDeleteSelected={clipCmds.handleDeleteSelected}
        handleSplitSelected={clipCmds.handleSplitSelected}
        handleResolveOverlaps={trackCmds.handleResolveOverlaps}
        deselect={sel.deselect}
      />
      {!expanded ? (
        <StoryStrip
          hasMessages={hasMessages}
          storyClips={derived.storyClips}
          timings={derived.timings}
          selectedIds={sel.selectedIds}
          transitionByToClip={derived.transitionByToClip}
          fps={view.work.fps}
          span={derived.span}
          seek={seek}
          playLoop={playLoop}
          onSelectClip={sel.handleSelectClip}
          onOpenMenu={state.setContextMenu}
        />
      ) : (
        <div ref={viewport.scroller} className={s.scroller}>
          <div className={s.sheet} style={{ width: state.zoom * 100 + '%' }}>
            <TrackSidebar
              displayTracks={derived.displayTracks}
              trackOrdinal={derived.trackOrdinal}
              kindTotals={derived.kindTotals}
              mainTrackCount={derived.mainTrackCount}
              baseEditable={sel.baseEditable}
              audition={audition}
              toggleAudition={toggleAudition}
              send={send}
              onAddTrack={trackCmds.handleAddTrack}
              onRemoveTrack={trackCmds.handleRemoveTrack}
            />
            <TimelineSurface
              surfaceRef={viewport.surface}
              hasMessages={hasMessages}
              hasClips={derived.allClipMap.size > 0}
              displayTracks={derived.displayTracks}
              span={derived.span}
              end={derived.end}
              zoom={state.zoom}
              tick={tick}
              fps={view.work.fps}
              surfaceWidth={viewport.surfaceWidth}
              range={sel.range}
              marquee={state.marquee}
              timings={derived.timings}
              assets={derived.assets}
              points={derived.points}
              unresolvedClipIds={sel.unresolvedClipIds}
              transitions={view.work.transitions}
              transitionEdges={derived.transitionEdges}
              selectedIds={sel.selectedIds}
              isMulti={sel.isMulti}
              groupDeltaTicks={state.groupDeltaTicks}
              snapEnabled={state.snapEnabled}
              baseEditable={sel.baseEditable}
              dropPreview={state.dropPreview}
              transitionPreview={state.transitionPreview}
              scrubProps={scrub()}
              playLoop={playLoop}
              send={send}
              seek={seek}
              setSelection={state.setSelection}
              onPointerDown={viewport.handleSurfacePointerDown}
              onSelectClip={sel.handleSelectClip}
              onContextMenuClip={sel.handleContextMenuClip}
              onOpenMenu={state.setContextMenu}
              toggleLock={clipCmds.toggleLock}
              onGroupDrag={clipCmds.handleGroupDrag}
              rangesForTrack={trackCmds.rangesForTrack}
              onMoveToNewTrack={trackCmds.handleMoveToNewTrack}
              onDropEffect={trackCmds.handleDropEffect}
              onZoneDragOver={drop.handleZoneDragOver}
              onZoneDragLeave={drop.handleZoneDragLeave}
              onLaneDragOver={drop.handleLaneDragOver}
              onLaneDragLeave={drop.handleLaneDragLeave}
              onLaneDrop={drop.handleLaneDrop}
            />
          </div>
        </div>
      )}
      {state.contextMenu && contextActions.length > 0 && (
        <ContextMenu
          label="片段快捷操作"
          x={state.contextMenu.x}
          y={state.contextMenu.y}
          actions={contextActions}
          close={() => state.setContextMenu(null)}
        />
      )}
    </section>
  );
});
