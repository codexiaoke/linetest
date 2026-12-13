import { useMemo } from 'react';
import {
  Link04Icon,
  LockIcon,
  SquareUnlock02Icon,
  VolumeHighIcon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { originalAudioId, TICKS_PER_SECOND, type AssetRecord } from '@linetest/contracts';
import { type ClipView, type Timing, activeTake, markers } from '../../shared/model';
import { useClipWaveform } from './useClipWaveform';
import s from './ClipStrip.module.css';

/** 词节点使用绝对刻度；轨道序号用于连回当前呈现顺序中的目标。 */
export interface TimelinePoint {
  owner: string;
  trackIndex: number;
  tick: number;
  cue: string;
  label: string;
}
interface StripProps {
  audioAsset?: AssetRecord | undefined;
  clip: ClipView;
  timing: Timing;
  duration: number;
  points: readonly TimelinePoint[];
  trackIndex: number;
  anchorLost: boolean;
  selected: boolean;
  hasIncomingTransition?: boolean;
  hasOutgoingTransition?: boolean;
  editable: boolean;
  select: (id: string, frame: number, event: React.MouseEvent) => void;
  onContextMenuClip: (clip: ClipView, event: React.MouseEvent) => void;
  toggleLock: (clip: ClipView) => void;
}

/** 片段只负责定位和选择。定稿按钮独立于选中按钮，避免误触跳帧。 */
export function ClipStrip({
  clip,
  audioAsset,
  timing,
  duration,
  points,
  trackIndex,
  anchorLost,
  selected,
  hasIncomingTransition,
  hasOutgoingTransition,
  editable,
  select,
  onContextMenuClip,
  toggleLock,
}: StripProps) {
  const range = timing.range;
  const peaks = useClipWaveform(audioAsset);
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
  const lockLabel = clip.locks.locked ? '取消定稿' : '这段满意，定稿';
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
      <div className={s.slot} style={{ left, width: (100 * durationTicks) / duration + '%' }}>
        <Button
          className={s.strip}
          data-clip-id={clip.id}
          aria-pressed={selected}
          aria-description={anchorLabel}
          data-in-transition={hasIncomingTransition || undefined}
          data-out-transition={hasOutgoingTransition || undefined}
          aria-label={clip.title || clip.id}
          onClick={(e) => select(clip.id, timing.startFrame, e)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onContextMenuClip(clip, e);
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
            <i
              key={i}
              title={m.text}
              style={{
                left: (100 * m.tick) / (timing.range.endTick - timing.range.startTick) + '%',
              }}
            />
          ))}
        </Button>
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
      </div>
    </>
  );
}
