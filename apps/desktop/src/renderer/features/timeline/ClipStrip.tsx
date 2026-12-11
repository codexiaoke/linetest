import { useState, useRef, useMemo } from 'react';
import { Link04Icon, LockIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { useDrag } from '@use-gesture/react';
import { TICKS_PER_SECOND, type AssetRecord, type TickRange } from '@linetest/contracts';
import {
  type EffectPresetKind,
  type ClipView,
  type Timing,
  type Send,
  activeTake,
  clearActiveTimelineDrag,
  command,
  markers,
  peekActiveTimelineDrag,
  readTimelineDrag,
} from '../../shared/model';
import { gestureCommand, type GestureMode } from './timeline-snap';
import { useClipWaveform } from './useClipWaveform';
import s from './ClipStrip.module.css';

/** 切点与词节点共用绝对刻度；轨道序号用于连回当前呈现顺序中的目标。 */
export interface TimelinePoint {
  owner: string;
  trackIndex: number;
  tick: number;
  cue?: string;
  label?: string;
}
interface StripProps {
  audioAsset?: AssetRecord | undefined;
  clip: ClipView;
  timing: Timing;
  duration: number;
  points: readonly TimelinePoint[];
  trackIndex: number;
  snapEnabled: boolean;
  anchorLost: boolean;
  selected: boolean;
  multiSelected?: boolean;
  groupDeltaTicks?: number | null;
  hasIncomingTransition?: boolean;
  hasOutgoingTransition?: boolean;
  editable: boolean;
  select: (id: string, frame?: number) => void;
  onSelectClip?: (id: string, frame: number, event: React.MouseEvent) => void;
  onDoubleClickClip?: ((clip: ClipView) => void) | undefined;
  onContextMenuClip?: (clip: ClipView, event: React.MouseEvent) => void;
  onGroupDrag?: (deltaTicks: number, done: boolean) => void;
  send: Send;
  rangesForTrack?: (trackId: string, excludeClipId: string) => readonly TickRange[];
  onDropEffect?: (clip: ClipView, kind: EffectPresetKind) => void;
  onMoveToNewTrack?: (clip: ClipView, startTick: number, zone: 'overlay' | 'audio') => void;
}

/** 拖动只更新临时片段外观，指针释放后才向宿主提交移动或修剪命令，支持多选整体平移与防重叠。 */
export function ClipStrip({
  clip,
  audioAsset,
  timing,
  duration,
  points,
  trackIndex,
  snapEnabled,
  anchorLost,
  selected,
  multiSelected = false,
  groupDeltaTicks = null,
  hasIncomingTransition = false,
  hasOutgoingTransition = false,
  editable,
  select,
  onSelectClip,
  onDoubleClickClip,
  onContextMenuClip,
  onGroupDrag,
  send,
  rangesForTrack,
  onDropEffect,
  onMoveToNewTrack,
}: StripProps) {
  const peaks = useClipWaveform(audioAsset);
  const [draft, setDraft] = useState<TickRange | null>(null);
  const [dropHighlight, setDropHighlight] = useState(false);
  const start = useRef<{ mode: GestureMode; width: number; targets: number[] } | null>(null);
  const bind = useDrag(
    ({ event, first, last, canceled, movement: [dx], xy: [x, y], tap }) => {
      if (first) {
        const el = event.currentTarget;
        if (!(el instanceof HTMLElement)) return;
        const edge = event.target instanceof HTMLElement ? event.target.dataset.edge : undefined;
        const mode = edge === 'left' || edge === 'right' ? edge : 'move';
        start.current = {
          mode,
          width: el.parentElement?.getBoundingClientRect().width ?? 0,
          targets: snapEnabled ? points.filter((p) => p.owner !== clip.id).map((p) => p.tick) : [],
        };
      }
      const gesture = start.current;
      if (!gesture?.width) return;
      if (last && tap) {
        setDraft(null);
        start.current = null;
        return;
      }
      if (!editable || clip.locks.locked || canceled) {
        setDraft(null);
        if (multiSelected && onGroupDrag) onGroupDrag(0, true);
        if (last) start.current = null;
        return;
      }
      // 多选状态下整段拖动交由时间轴统一整体平移，保持各片段相对时距。
      if (gesture.mode === 'move' && multiSelected && onGroupDrag) {
        const deltaTicks = (dx * duration) / gesture.width;
        if (last) {
          start.current = null;
          onGroupDrag(deltaTicks, true);
        } else {
          onGroupDrag(deltaTicks, false);
        }
        return;
      }
      const hitEl =
        typeof document !== 'undefined' && 'elementFromPoint' in document
          ? document.elementFromPoint(x, y)
          : null;
      const newTrackZone = hitEl?.closest<HTMLElement>('[data-new-track-drop]');
      const hoveredTrackId = hitEl?.closest<HTMLElement>('[data-track]')?.dataset.track;
      const surfaceRoot = hitEl?.closest<HTMLElement>('[data-timeline-surface]');
      const firstLane = surfaceRoot?.querySelector<HTMLElement>('[data-track]');
      const draggedAboveTop =
        !hoveredTrackId && firstLane != null && y < firstLane.getBoundingClientRect().top;
      const zoneKind =
        newTrackZone?.dataset.newTrackDrop === 'overlay' || draggedAboveTop
          ? 'overlay'
          : newTrackZone
            ? 'audio'
            : undefined;
      const targetTrackId =
        gesture.mode === 'move' ? (hoveredTrackId ?? timing.trackId) : timing.trackId;
      const occupied = rangesForTrack ? rangesForTrack(targetTrackId, clip.id) : [];
      const cmd = gestureCommand(
        gesture.mode,
        timing,
        (dx * duration) / gesture.width,
        gesture.targets,
        (7 * duration) / gesture.width,
        targetTrackId,
        occupied,
      );
      const range =
        cmd.type === 'trim_clip'
          ? cmd.range
          : cmd.type === 'move_clip'
            ? {
                startTick: cmd.startTick,
                endTick: cmd.startTick + timing.range.endTick - timing.range.startTick,
              }
            : timing.range;
      // 拖动中只画片段的临时位置；释放时提交一次绝对刻度，拖入顶/底隐形区则自动开辟新轨。
      if (last) {
        start.current = null;
        setDraft(null);
        select(clip.id);
        if (gesture.mode === 'move' && zoneKind && onMoveToNewTrack) {
          onMoveToNewTrack(clip, range.startTick, zoneKind);
          return;
        }
        if (
          (hoveredTrackId && hoveredTrackId !== timing.trackId) ||
          range.startTick !== timing.range.startTick ||
          range.endTick !== timing.range.endTick
        )
          void send(command(cmd));
      } else setDraft(range);
    },
    { filterTaps: true, threshold: 0, pointer: { keys: false } },
  );
  const groupRange =
    selected && groupDeltaTicks !== null && !clip.locks.locked
      ? {
          startTick: Math.max(0, Math.round(timing.range.startTick + groupDeltaTicks)),
          endTick:
            Math.max(0, Math.round(timing.range.startTick + groupDeltaTicks)) +
            (timing.range.endTick - timing.range.startTick),
        }
      : null;
  const range = draft ?? groupRange ?? timing.range;
  const durationTicks = range.endTick - range.startTick;
  const payload = activeTake(clip)?.payload;
  const source =
    payload?.kind === 'media' || payload?.kind === 'narration' ? payload.sourceRange : undefined;
  const fullTicks = audioAsset?.durationTicks ?? durationTicks;
  const sourceStart = source?.startTick ?? 0;
  const sourceEnd = Math.min(source?.endTick ?? fullTicks, fullTicks, sourceStart + durationTicks);
  const waveformWidth = (peaks?.length ?? 0) * 2;
  const waveformPath = useMemo(
    () => peaks?.map((v, i) => 'M' + (2 * i + 1) + ' ' + (10 - v * 10) + 'v' + v * 20).join(' '),
    [peaks],
  );
  const anchor = clip.anchor;
  const target =
    anchor && points.find((p) => p.owner === anchor.targetClipId && p.cue === anchor.cueId);
  const anchorLabel =
    anchor &&
    (anchorLost ? '锚点失联 · ' : '挂靠 · ') +
      (target?.label ?? anchor.targetClipId + ' / ' + anchor.cueId);
  const locked = clip.locks.locked || clip.locks.elementIds.length > 0;
  const left = (100 * range.startTick) / duration + '%';
  return (
    <>
      {target && !anchorLost && (
        <svg className={s.connector} aria-hidden="true">
          <line
            x1={left}
            y1={target.trackIndex < trackIndex ? '8%' : '92%'}
            x2={(100 * target.tick) / duration + '%'}
            y2={(target.trackIndex - trackIndex) * 100 + 92 + '%'}
          />
          <circle
            cx={(100 * target.tick) / duration + '%'}
            cy={(target.trackIndex - trackIndex) * 100 + 92 + '%'}
            r="2.5"
          />
        </svg>
      )}
      <Button
        {...bind()}
        className={s.strip}
        data-clip-id={clip.id}
        aria-pressed={selected}
        aria-description={anchorLabel}
        data-drop-target={dropHighlight || undefined}
        data-in-transition={hasIncomingTransition || undefined}
        data-out-transition={hasOutgoingTransition || undefined}
        style={{ left, width: (100 * durationTicks) / duration + '%' }}
        aria-label={clip.title || clip.id}
        onClick={(e) => {
          if (onSelectClip) onSelectClip(clip.id, timing.startFrame, e);
          else select(clip.id, timing.startFrame);
        }}
        onDoubleClick={(e) => {
          if (!onDoubleClickClip) return;
          e.preventDefault();
          e.stopPropagation();
          onDoubleClickClip(clip);
        }}
        onContextMenu={(e) => {
          if (!onContextMenuClip) return;
          e.preventDefault();
          e.stopPropagation();
          onContextMenuClip(clip, e);
        }}
        onDragOver={(e) => {
          if (!editable || clip.locks.locked) return;
          const active = peekActiveTimelineDrag();
          // 仅片段特效直接命中单片；转场透传给父轨道按最近接缝居中吸附。
          if (active?.kind !== 'effect') return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          if (!dropHighlight) setDropHighlight(true);
        }}
        onDragLeave={() => setDropHighlight(false)}
        onDrop={(e) => {
          setDropHighlight(false);
          if (!editable || clip.locks.locked) return;
          const dropped = readTimelineDrag(e.dataTransfer);
          if (dropped?.kind === 'effect' && onDropEffect) {
            e.preventDefault();
            e.stopPropagation();
            clearActiveTimelineDrag();
            onDropEffect(clip, dropped.effectKind);
          }
        }}
      >
        {waveformPath && sourceEnd > sourceStart && (
          <svg
            aria-hidden="true"
            data-waveform=""
            className={s.waveform}
            style={{ width: (100 * (sourceEnd - sourceStart)) / durationTicks + '%' }}
            viewBox={[
              (waveformWidth * sourceStart) / fullTicks,
              0,
              (waveformWidth * (sourceEnd - sourceStart)) / fullTicks,
              20,
            ].join(' ')}
            preserveAspectRatio="none"
          >
            <path d={waveformPath} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        <span className={s.edge} data-edge="left" />
        {anchorLabel && (
          <span className={s.anchor} data-lost={anchorLost} title={anchorLabel}>
            <Icon icon={Link04Icon} size={12} />
          </span>
        )}
        {locked && (
          <span className={s.lock} title={clip.locks.locked ? '片段已定稿' : '元素已定稿'}>
            <Icon icon={LockIcon} size={11} />
          </span>
        )}
        <b>{clip.title || clip.id}</b>
        <small>{(durationTicks / TICKS_PER_SECOND).toFixed(1)}s</small>
        {clip.takes.length > 1 && <span className={s.takes}>{clip.takes.length}版</span>}
        {markers(clip).map((m, i) => (
          <i
            key={i}
            title={m.text}
            style={{ left: (100 * m.tick) / (timing.range.endTick - timing.range.startTick) + '%' }}
          />
        ))}
        <span className={s.edge} data-edge="right" />
      </Button>
    </>
  );
}
