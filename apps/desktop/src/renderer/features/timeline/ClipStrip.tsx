import { useMemo, useState } from 'react';
import type { AssetRecord, TickRange } from '@linetest/contracts';
import {
  activeTake,
  clearActiveTimelineDrag,
  peekActiveTimelineDrag,
  readTimelineDrag,
  type ClipView,
  type EffectPresetKind,
  type Send,
  type Timing,
} from '../../shared/model';
import { Button } from '../../shared/ui';
import type { TimelinePoint } from './model/timeline-types';
import { useClipDrag } from './model/useClipDrag';
import {
  ClipAnchorConnector,
  ClipLockButton,
  ClipStripContent,
  computeGroupRange,
  resolveAnchorMeta,
  resolveClipLoopOffset,
} from './ui/ClipStripParts';
import { useClipWaveform, waveformWindow } from './useClipWaveform';
import s from './ClipStrip.module.css';

export type { TimelinePoint };

interface StripProps {
  audioAsset?: AssetRecord | undefined;
  clip: ClipView;
  timing: Timing;
  duration: number;
  points: readonly TimelinePoint[];
  trackIndex: number;
  snapEnabled?: boolean;
  anchorLost: boolean;
  selected: boolean;
  multiSelected?: boolean;
  groupDeltaTicks?: number | null;
  hasIncomingTransition?: boolean;
  hasOutgoingTransition?: boolean;
  editable: boolean;
  select: (id: string, frame: number, event: React.MouseEvent) => void;
  onContextMenuClip: (clip: ClipView, event: React.MouseEvent) => void;
  toggleLock: (clip: ClipView) => void;
  onGroupDrag?: (deltaTicks: number, done: boolean) => void;
  send?: Send;
  rangesForTrack?: (trackId: string, excludeClipId: string) => readonly TickRange[];
  onMoveToNewTrack?: (clip: ClipView, startTick: number, zone: 'overlay' | 'audio') => void;
  onDropEffect?: (clip: ClipView, kind: EffectPresetKind) => void;
}

function handleEffectDragOver(
  e: React.DragEvent,
  canDrop: boolean,
  dropHighlight: boolean,
  setDropHighlight: (value: boolean) => void,
): void {
  if (!canDrop || peekActiveTimelineDrag()?.kind !== 'effect') return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = 'copy';
  if (!dropHighlight) setDropHighlight(true);
}

function handleEffectDrop(input: {
  e: React.DragEvent;
  canDrop: boolean;
  clip: ClipView;
  onDropEffect?: ((clip: ClipView, kind: EffectPresetKind) => void) | undefined;
  setDropHighlight: (value: boolean) => void;
}): void {
  input.setDropHighlight(false);
  if (!input.canDrop) return;
  const dropped = readTimelineDrag(input.e.dataTransfer);
  if (dropped?.kind === 'effect' && input.onDropEffect) {
    input.e.preventDefault();
    input.e.stopPropagation();
    clearActiveTimelineDrag();
    input.onDropEffect(input.clip, dropped.effectKind);
  }
}

function resolveStripDataAttrs(input: {
  clip: ClipView;
  draggable: boolean;
  dropHighlight: boolean;
  selected: boolean;
  anchorLabel: string | undefined;
  hasIncomingTransition?: boolean | undefined;
  hasOutgoingTransition?: boolean | undefined;
}) {
  return {
    'data-clip-id': input.clip.id,
    'data-draggable': input.draggable || undefined,
    'data-drop-target': input.dropHighlight || undefined,
    'aria-pressed': input.selected,
    'aria-description': input.anchorLabel,
    'data-in-transition': input.hasIncomingTransition || undefined,
    'data-out-transition': input.hasOutgoingTransition || undefined,
    'aria-label': input.clip.title || input.clip.id,
  };
}

/** 支持拖动移动、跨轨/新建轨与左右裁切手柄；释放时提交一次原子命令，同时保留快捷定稿锁和原声标识。 */
export function ClipStrip(props: StripProps) {
  const {
    clip,
    audioAsset,
    timing,
    duration,
    points,
    trackIndex,
    anchorLost,
    selected,
    editable,
    select,
    onContextMenuClip,
    toggleLock,
    send,
    onDropEffect,
  } = props;

  const waveform = useClipWaveform(audioAsset);
  const [dropHighlight, setDropHighlight] = useState(false);
  const { draft, bind } = useClipDrag({
    clip,
    timing,
    duration,
    points,
    snapEnabled: props.snapEnabled ?? true,
    editable,
    multiSelected: props.multiSelected ?? false,
    onGroupDrag: props.onGroupDrag,
    send,
    rangesForTrack: props.rangesForTrack,
    onMoveToNewTrack: props.onMoveToNewTrack,
  });

  const groupRange = computeGroupRange(
    selected,
    props.groupDeltaTicks ?? null,
    clip.locks.locked,
    timing.range,
  );
  const range = draft ?? groupRange ?? timing.range;
  const durationTicks = range.endTick - range.startTick;
  const payload = activeTake(clip)?.payload;
  const drawing = useMemo(() => {
    if (!waveform || (payload?.kind !== 'media' && payload?.kind !== 'narration')) return;
    return waveformWindow({
      waveform,
      range,
      sourceRange: payload.sourceRange,
      registeredTicks: audioAsset?.durationTicks,
      loopOffsetTicks: resolveClipLoopOffset(payload),
    });
  }, [waveform, payload, range, audioAsset?.durationTicks]);

  const { target, anchorLabel } = resolveAnchorMeta(clip, points, anchorLost);
  const left = (100 * range.startTick) / duration + '%';
  const canModify = editable && !clip.locks.locked;
  const draggable = canModify && Boolean(send);
  const stripAttrs = resolveStripDataAttrs({
    clip,
    draggable,
    dropHighlight,
    selected,
    anchorLabel,
    hasIncomingTransition: props.hasIncomingTransition,
    hasOutgoingTransition: props.hasOutgoingTransition,
  });

  return (
    <>
      {target && !anchorLost && (
        <ClipAnchorConnector
          left={left}
          trackIndex={trackIndex}
          duration={duration}
          target={target}
        />
      )}
      <div className={s.slot} style={{ left, width: (100 * durationTicks) / duration + '%' }}>
        <Button
          {...(draggable ? bind() : {})}
          {...stripAttrs}
          className={s.strip}
          onClick={(e) => select(clip.id, timing.startFrame, e)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onContextMenuClip(clip, e);
          }}
          onDragOver={(e) => handleEffectDragOver(e, canModify, dropHighlight, setDropHighlight)}
          onDragLeave={() => setDropHighlight(false)}
          onDrop={(e) =>
            handleEffectDrop({ e, canDrop: canModify, clip, onDropEffect, setDropHighlight })
          }
        >
          <ClipStripContent
            clip={clip}
            payload={payload}
            anchorLabel={anchorLabel}
            anchorLost={anchorLost}
            durationTicks={durationTicks}
            timingLength={timing.range.endTick - timing.range.startTick}
            draggable={draggable}
            drawing={drawing}
          />
        </Button>
        <ClipLockButton clip={clip} editable={editable} toggleLock={toggleLock} />
      </div>
    </>
  );
}
