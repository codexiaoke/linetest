import {
  Link04Icon,
  LockIcon,
  SquareUnlock02Icon,
  VolumeHighIcon,
} from '@hugeicons/core-free-icons';
import { originalAudioId, TICKS_PER_SECOND, type TickRange } from '@linetest/contracts';
import { activeTake, markers, type ClipView } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import type { TimelinePoint } from '../model/timeline-types';
import type { waveformWindow } from '../useClipWaveform';
import s from '../ClipStrip.module.css';

export type ClipPayload =
  ReturnType<typeof activeTake> extends infer T
    ? T extends { payload: infer P }
      ? P | undefined
      : never
    : never;

export function computeGroupRange(
  selected: boolean,
  groupDeltaTicks: number | null,
  locked: boolean,
  range: TickRange,
): TickRange | null {
  if (!selected || groupDeltaTicks === null || locked) return null;
  const nextStart = Math.max(0, Math.round(range.startTick + groupDeltaTicks));
  return { startTick: nextStart, endTick: nextStart + (range.endTick - range.startTick) };
}

export function resolveClipLoopOffset(payload: ClipPayload): number | undefined {
  if (payload?.kind !== 'media' || payload.playback?.mode !== 'play' || !payload.playback.loop) {
    return undefined;
  }
  return (payload.loopOffsetTicks ?? 0) + (payload.loopOffsetCarryTicks ?? 0);
}

export function resolveAnchorMeta(
  clip: ClipView,
  points: readonly TimelinePoint[],
  anchorLost: boolean,
) {
  const anchor = clip.anchor;
  const target =
    anchor && points.find((p) => p.owner === anchor.targetClipId && p.cue === anchor.cueId);
  const anchorLabel =
    anchor &&
    (anchorLost ? '锚点失联 · ' : '挂靠 · ') +
      (target?.label ?? anchor.targetClipId + ' / ' + anchor.cueId);
  return { target, anchorLabel };
}

export function ClipAnchorConnector({
  left,
  trackIndex,
  duration,
  target,
}: {
  left: string;
  trackIndex: number;
  duration: number;
  target: TimelinePoint;
}) {
  const x2 = (100 * target.tick) / duration + '%';
  const y2 = (target.trackIndex - trackIndex) * 100 + 92 + '%';
  return (
    <svg className={s.connector} aria-hidden="true">
      <line x1={left} y1={target.trackIndex < trackIndex ? '8%' : '92%'} x2={x2} y2={y2} />
      <circle cx={x2} cy={y2} r="2.5" />
    </svg>
  );
}

export function ClipStripContent({
  clip,
  payload,
  anchorLabel,
  anchorLost,
  durationTicks,
  timingLength,
  draggable,
  drawing,
}: {
  clip: ClipView;
  payload: ClipPayload;
  anchorLabel: string | undefined;
  anchorLost: boolean;
  durationTicks: number;
  timingLength: number;
  draggable: boolean;
  drawing: ReturnType<typeof waveformWindow>;
}) {
  const locked = clip.locks.locked || clip.locks.elementIds.length > 0;
  return (
    <>
      {drawing && (
        <svg
          aria-hidden="true"
          data-waveform=""
          className={s.waveform}
          style={{ width: drawing.width }}
          viewBox={drawing.viewBox}
          preserveAspectRatio="none"
        >
          <path d={drawing.path} vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {draggable && <span className={s.edge} data-edge="left" />}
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
      {originalAudioId(payload) && (
        <span role="img" aria-label="原声">
          <Icon icon={VolumeHighIcon} size={12} />
        </span>
      )}
      <b>{clip.title || clip.id}</b>
      <small>{(durationTicks / TICKS_PER_SECOND).toFixed(1)}s</small>
      {clip.takes.length > 1 && <span className={s.takes}>{clip.takes.length}版</span>}
      {markers(clip).map((m, i) => (
        <i key={i} title={m.text} style={{ left: (100 * m.tick) / timingLength + '%' }} />
      ))}
      {draggable && <span className={s.edge} data-edge="right" />}
    </>
  );
}

export function ClipLockButton({
  clip,
  editable,
  toggleLock,
}: {
  clip: ClipView;
  editable: boolean;
  toggleLock: (clip: ClipView) => void;
}) {
  const lockLabel = clip.locks.locked ? '取消定稿' : '这段满意，定稿';
  return (
    <Button
      iconOnly
      size="xs"
      className={s.lockButton}
      title={lockLabel}
      aria-label={lockLabel}
      disabled={!editable}
      onClick={() => toggleLock(clip)}
    >
      <Icon icon={clip.locks.locked ? SquareUnlock02Icon : LockIcon} size={12} />
    </Button>
  );
}
