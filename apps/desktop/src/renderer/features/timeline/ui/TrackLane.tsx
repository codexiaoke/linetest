import { memo } from 'react';
import {
  TICKS_PER_SECOND,
  type AssetRecord,
  type TickRange,
  type TransitionSpec,
} from '@linetest/contracts';
import {
  activeTake,
  tickFrame,
  TRANSITIONS,
  type ClipView,
  type EffectPresetKind,
  type Send,
  type Timing,
  type TrackView,
} from '../../../shared/model';
import { TransitionGlyph } from '../../../shared/ui';
import { ClipStrip } from '../ClipStrip';
import type {
  DropPreview,
  LaneDropTargetId,
  TimelineFps,
  TimelineMenuState,
  TimelinePoint,
  TransitionDropPreview,
} from '../model/timeline-types';
import s from './TimelineSurface.module.css';

export interface TrackLaneProps {
  track: TrackView;
  trackIndex: number;
  span: number;
  fps: TimelineFps;
  surfaceWidth: number;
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
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  send: Send;
  onSelectClip: (id: string, frame: number, event: React.MouseEvent) => void;
  onContextMenuClip: (clip: ClipView, event: React.MouseEvent) => void;
  onOpenMenu: (menu: TimelineMenuState) => void;
  toggleLock: (clip: ClipView) => void;
  onGroupDrag: (deltaTicks: number, done: boolean) => void;
  rangesForTrack: (trackId: string, excludeClipId: string) => readonly TickRange[];
  onMoveToNewTrack: (clip: ClipView, startTick: number, zone: 'overlay' | 'audio') => void;
  onDropEffect: (clip: ClipView, kind: EffectPresetKind) => void;
  onDragOver: (e: React.DragEvent, trackId: string) => void;
  onDragLeave: (e: React.DragEvent, trackId: string) => void;
  onDrop: (e: React.DragEvent, targetTrackId: LaneDropTargetId) => void;
}

function resolveClipAudioAsset(
  track: TrackView,
  clip: ClipView,
  assets: ReadonlyMap<string, AssetRecord>,
): AssetRecord | undefined {
  if (track.kind !== 'audio' && track.kind !== 'voice') return undefined;
  const payload = activeTake(clip)?.payload;
  if (payload?.kind !== 'media' && payload?.kind !== 'narration') return undefined;
  if (!payload.assetId) return undefined;
  const raw = assets.get(payload.assetId);
  return raw?.kind === 'audio' ? raw : undefined;
}

function LaneTransitionBadge({
  transition,
  from,
  to,
  surfaceWidth,
  span,
  fps,
  playLoop,
  onOpenMenu,
}: {
  transition: TransitionSpec;
  from: Timing | undefined;
  to: Timing;
  surfaceWidth: number;
  span: number;
  fps: TimelineFps;
  playLoop?: ((startFrame: number, endFrame: number) => void) | undefined;
  onOpenMenu: (menu: TimelineMenuState) => void;
}) {
  const minSpan = from
    ? Math.min(from.range.endTick - from.range.startTick, to.range.endTick - to.range.startTick)
    : 0;
  const compact = !from || (surfaceWidth > 0 && (minSpan * surfaceWidth) / span < 210);
  const seamTick = from
    ? Math.round((from.range.endTick + to.range.startTick) / 2)
    : to.range.startTick;
  const halfWindow = Math.round(TICKS_PER_SECOND * 0.6);
  const loopStartFrame = tickFrame(Math.max(0, seamTick - halfWindow), fps);
  const loopEndFrame = tickFrame(Math.min(span, seamTick + halfWindow), fps);
  const label =
    '转场：' +
    TRANSITIONS[transition.kind] +
    (transition.easing ? ` · ${transition.easing}` : '') +
    (playLoop ? '（点击试看切点 1.2 秒，右键可替换或删除）' : '（右键可替换或删除）');

  return (
    <button
      type="button"
      className={s.transition}
      data-compact={compact || undefined}
      data-clickable="true"
      data-transition-id={transition.id}
      data-transition-kind={transition.kind}
      aria-label={'转场：' + TRANSITIONS[transition.kind]}
      title={label}
      style={{ left: (100 * seamTick) / span + '%' }}
      onClick={(e) => {
        e.stopPropagation();
        if (playLoop) playLoop(loopStartFrame, loopEndFrame);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenMenu({ kind: 'transition', transitionId: transition.id, x: e.clientX, y: e.clientY });
      }}
    >
      <TransitionGlyph kind={transition.kind} />
      {!compact && <span>{TRANSITIONS[transition.kind]}</span>}
    </button>
  );
}

/** 单条时间轴轨道泳道：承载片段条、拖放预览幽灵与接缝转场徽标。 */
export const TrackLane = memo(function TrackLane(p: TrackLaneProps) {
  const { track, span } = p;
  return (
    <div
      className={s.lane}
      data-track={track.id}
      data-kind={track.kind}
      data-drop-active={p.dropPreview?.trackId === track.id || undefined}
      onDragOver={(e) => p.onDragOver(e, track.id)}
      onDragLeave={(e) => p.onDragLeave(e, track.id)}
      onDrop={(e) => p.onDrop(e, track.id)}
    >
      {p.dropPreview?.trackId === track.id && (
        <div
          className={s.dropGhost}
          style={{
            left: (100 * p.dropPreview.startTick) / span + '%',
            width: (100 * p.dropPreview.durationTicks) / span + '%',
          }}
        />
      )}
      {p.transitionPreview?.trackId === track.id && (
        <div
          className={s.transitionDropGhost}
          data-transition-kind={p.transitionPreview.kind}
          style={{ left: (100 * p.transitionPreview.seamTick) / span + '%' }}
        >
          <TransitionGlyph kind={p.transitionPreview.kind} />
          <span>{TRANSITIONS[p.transitionPreview.kind]}</span>
        </div>
      )}
      {track.clips.map((c) => {
        const timing = p.timings.get(c.id);
        if (!timing) return null;
        const isSelected = p.selectedIds.has(c.id);
        return (
          <ClipStrip
            key={c.id}
            clip={c}
            audioAsset={resolveClipAudioAsset(track, c, p.assets)}
            timing={timing}
            duration={span}
            points={p.points}
            trackIndex={p.trackIndex}
            snapEnabled={p.snapEnabled}
            anchorLost={p.unresolvedClipIds.has(c.id)}
            editable={p.baseEditable}
            selected={isSelected}
            multiSelected={p.isMulti && isSelected}
            groupDeltaTicks={p.isMulti && isSelected ? p.groupDeltaTicks : null}
            hasIncomingTransition={p.transitionEdges.incoming.has(c.id)}
            hasOutgoingTransition={p.transitionEdges.outgoing.has(c.id)}
            select={p.onSelectClip}
            onContextMenuClip={p.onContextMenuClip}
            toggleLock={p.toggleLock}
            onGroupDrag={p.onGroupDrag}
            send={p.send}
            rangesForTrack={p.rangesForTrack}
            onMoveToNewTrack={p.onMoveToNewTrack}
            onDropEffect={p.onDropEffect}
          />
        );
      })}
      {p.transitions.map((t) => {
        const to = p.timings.get(t.toClipId);
        if (to?.trackId !== track.id) return null;
        return (
          <LaneTransitionBadge
            key={t.id}
            transition={t}
            from={p.timings.get(t.fromClipId)}
            to={to}
            surfaceWidth={p.surfaceWidth}
            span={span}
            fps={p.fps}
            playLoop={p.playLoop}
            onOpenMenu={p.onOpenMenu}
          />
        );
      })}
    </div>
  );
});
