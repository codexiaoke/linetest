import type { RefObject } from 'react';
import {
  promptReferenceLabel,
  type AssetRecord,
  type TickRange,
  type TransitionSpec,
} from '@linetest/contracts';
import {
  tickFrame,
  type ClipView,
  type EffectPresetKind,
  type Send,
  type Timing,
  type TrackView,
} from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { TimeRuler } from '../TimeRuler';
import type {
  DropPreview,
  LaneDropTargetId,
  MarqueeRect,
  TimelineFps,
  TimelineMenuState,
  TimelinePoint,
  TransitionDropPreview,
} from '../model/timeline-types';
import { TrackLane } from './TrackLane';
import s from './TimelineSurface.module.css';

export interface TimelineSurfaceProps {
  surfaceRef: RefObject<HTMLDivElement | null>;
  hasMessages: boolean;
  hasClips: boolean;
  displayTracks: readonly TrackView[];
  span: number;
  end: number;
  zoom: number;
  tick: number;
  fps: TimelineFps;
  surfaceWidth: number;
  range: TickRange | undefined;
  marquee: MarqueeRect | null;
  timings: ReadonlyMap<string, Timing>;
  assets: ReadonlyMap<string, AssetRecord>;
  points: readonly TimelinePoint[];
  unresolvedClipIds: ReadonlySet<string>;
  transitions: readonly TransitionSpec[];
  transitionEdges: { incoming: ReadonlySet<string>; outgoing: ReadonlySet<string> };
  selectedIds: ReadonlySet<string>;
  isMulti: boolean;
  groupDeltaTicks: number | null;
  snapEnabled: boolean;
  baseEditable: boolean;
  dropPreview: DropPreview | null;
  transitionPreview: TransitionDropPreview | null;
  scrubProps: Record<string, unknown>;
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  send: Send;
  seek: (frame: number) => void;
  setSelection: (range: TickRange | undefined) => void;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onSelectClip: (id: string, frame: number, event: React.MouseEvent) => void;
  onContextMenuClip: (clip: ClipView, event: React.MouseEvent) => void;
  onOpenMenu: (menu: TimelineMenuState) => void;
  toggleLock: (clip: ClipView) => void;
  onGroupDrag: (deltaTicks: number, done: boolean) => void;
  rangesForTrack: (trackId: string, excludeClipId: string) => readonly TickRange[];
  onMoveToNewTrack: (clip: ClipView, startTick: number, zone: 'overlay' | 'audio') => void;
  onDropEffect: (clip: ClipView, kind: EffectPresetKind) => void;
  onZoneDragOver: (e: React.DragEvent, zone: '__new_overlay__' | '__new_audio__') => void;
  onZoneDragLeave: (zone: '__new_overlay__' | '__new_audio__') => void;
  onLaneDragOver: (e: React.DragEvent, trackId: string) => void;
  onLaneDragLeave: (e: React.DragEvent, trackId: string) => void;
  onLaneDrop: (e: React.DragEvent, targetTrackId: LaneDropTargetId) => void;
}

function NewTrackDropZone({
  zone,
  kind,
  className,
  dropPreview,
  span,
  onZoneDragOver,
  onZoneDragLeave,
  onLaneDrop,
}: {
  zone: '__new_overlay__' | '__new_audio__';
  kind: 'overlay' | 'audio';
  className: string | undefined;
  dropPreview: DropPreview | null;
  span: number;
  onZoneDragOver: (e: React.DragEvent, zone: '__new_overlay__' | '__new_audio__') => void;
  onZoneDragLeave: (zone: '__new_overlay__' | '__new_audio__') => void;
  onLaneDrop: (e: React.DragEvent, targetTrackId: LaneDropTargetId) => void;
}) {
  const active = dropPreview?.trackId === zone;
  return (
    <div
      className={className}
      data-new-track-drop={kind}
      data-kind={kind}
      data-drop-active={active || undefined}
      aria-hidden="true"
      onDragOver={(e) => onZoneDragOver(e, zone)}
      onDragLeave={() => onZoneDragLeave(zone)}
      onDrop={(e) => onLaneDrop(e, zone)}
    >
      {active && dropPreview && (
        <div
          className={s.dropGhost}
          style={{
            left: (100 * dropPreview.startTick) / span + '%',
            width: (100 * dropPreview.durationTicks) / span + '%',
          }}
        />
      )}
    </div>
  );
}

/** 时间轴右侧主编辑表面：时间标尺、顶底新建轨道拖放区、时间段选区、所有轨道泳道、框选矩形与播放头。 */
export function TimelineSurface(p: TimelineSurfaceProps) {
  return (
    <div
      ref={p.surfaceRef}
      className={s.surface}
      data-timeline-surface=""
      onPointerDown={p.onPointerDown}
    >
      <TimeRuler
        span={p.span}
        zoom={p.zoom}
        end={p.end}
        select={p.setSelection}
        seek={(value) => p.seek(tickFrame(value, p.fps))}
      />
      <NewTrackDropZone
        zone="__new_overlay__"
        kind="overlay"
        className={s.topDropZone}
        dropPreview={p.dropPreview}
        span={p.span}
        onZoneDragOver={p.onZoneDragOver}
        onZoneDragLeave={p.onZoneDragLeave}
        onLaneDrop={p.onLaneDrop}
      />
      {p.range && (
        <div
          className={s.selection}
          aria-label={promptReferenceLabel({ kind: 'range', range: p.range }, '')}
          style={{
            left: (100 * p.range.startTick) / p.span + '%',
            width: (100 * (p.range.endTick - p.range.startTick)) / p.span + '%',
          }}
        />
      )}
      {p.displayTracks.map((track, trackIndex) => (
        <TrackLane
          key={track.id}
          track={track}
          trackIndex={trackIndex}
          span={p.span}
          fps={p.fps}
          surfaceWidth={p.surfaceWidth}
          timings={p.timings}
          assets={p.assets}
          points={p.points}
          unresolvedClipIds={p.unresolvedClipIds}
          transitions={p.transitions}
          transitionEdges={p.transitionEdges}
          selectedIds={p.selectedIds}
          isMulti={p.isMulti}
          groupDeltaTicks={p.groupDeltaTicks}
          snapEnabled={p.snapEnabled}
          baseEditable={p.baseEditable}
          dropPreview={p.dropPreview}
          transitionPreview={p.transitionPreview}
          playLoop={p.playLoop}
          send={p.send}
          onSelectClip={p.onSelectClip}
          onContextMenuClip={p.onContextMenuClip}
          onOpenMenu={p.onOpenMenu}
          toggleLock={p.toggleLock}
          onGroupDrag={p.onGroupDrag}
          rangesForTrack={p.rangesForTrack}
          onMoveToNewTrack={p.onMoveToNewTrack}
          onDropEffect={p.onDropEffect}
          onDragOver={p.onLaneDragOver}
          onDragLeave={p.onLaneDragLeave}
          onDrop={p.onLaneDrop}
        />
      ))}
      <NewTrackDropZone
        zone="__new_audio__"
        kind="audio"
        className={s.bottomDropZone}
        dropPreview={p.dropPreview}
        span={p.span}
        onZoneDragOver={p.onZoneDragOver}
        onZoneDragLeave={p.onZoneDragLeave}
        onLaneDrop={p.onLaneDrop}
      />
      {!p.hasClips && (
        <p className={s.empty}>
          {p.hasMessages
            ? '导演做好的修改，接受后会出现在这里。'
            : '时间轴还是空的。在右侧告诉导演你想做什么，比如“把这几段海边素材剪成 30 秒 Vlog”。'}
        </p>
      )}
      {p.marquee && (
        <div
          className={s.marquee}
          style={{
            left: p.marquee.left,
            top: p.marquee.top,
            width: p.marquee.width,
            height: p.marquee.height,
          }}
        />
      )}
      <div className={s.head} style={{ left: (100 * p.tick) / p.span + '%' }}>
        <Button {...p.scrubProps} aria-label="拖动播放头" />
      </div>
    </div>
  );
}
