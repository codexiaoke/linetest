import { useId } from 'react';
import { HeadphonesIcon, VolumeHighIcon, VolumeMute02Icon } from '@hugeicons/core-free-icons';
import { command, type Audition, type Send, type TrackView } from '../../../shared/model';
import { Button, Icon, Slider } from '../../../shared/ui';
import s from './TrackSidebar.module.css';

/** 单条参与混音轨道的试听静音/独奏开关与成片增益调节控件。 */
export function TrackAudioControls({
  track,
  audition,
  toggleAudition,
  editable,
  send,
}: {
  track: TrackView;
  audition: Audition;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  editable: boolean;
  send: Send;
}) {
  const gainId = useId();
  const local = audition.get(track.id);
  const gainDb = track.gainDb ?? 0;
  const gainTitle = '轨道增益：' + track.title;
  const gainLabel = (gainDb > 0 ? '+' : '') + gainDb + 'dB';
  const muted = Boolean(local?.muted);
  const solo = Boolean(local?.solo);

  function setGain(nextGainDb: number) {
    void send(command({ type: 'set_track_audio', trackId: track.id, gainDb: nextGainDb }));
  }

  return (
    <div className={s.trackMixer}>
      <Button
        size="xs"
        iconOnly
        aria-label={'静音轨道：' + track.title}
        aria-pressed={muted}
        title={muted ? '取消静音（仅试听，不影响成片）' : '静音此轨（仅试听，不影响成片）'}
        onClick={() => toggleAudition(track.id, 'muted')}
      >
        <Icon icon={muted ? VolumeMute02Icon : VolumeHighIcon} size={12} />
      </Button>
      <Button
        size="xs"
        iconOnly
        aria-label={'独奏轨道：' + track.title}
        aria-pressed={solo}
        title={solo ? '取消只听此轨（仅试听，不影响成片）' : '只听这一轨（仅试听，不影响成片）'}
        onClick={() => toggleAudition(track.id, 'solo')}
      >
        <Icon icon={HeadphonesIcon} size={12} />
      </Button>
      <Button
        size="xs"
        className={s.trackGain}
        data-adjusted={gainDb !== 0}
        aria-label={gainTitle + '（' + gainLabel + '）'}
        title="调节轨道音量，双击归零"
        disabled={!editable}
        popoverTarget={editable ? gainId : undefined}
        onDoubleClick={() => {
          if (editable && gainDb !== 0) setGain(0);
        }}
      >
        {gainLabel}
      </Button>
      {editable && (
        <div
          className={s.trackGainPopover}
          id={gainId}
          popover="auto"
          role="group"
          aria-label={gainTitle}
        >
          <div className={s.trackGainReadout}>
            <span>轨道增益</span>
            <span>{gainLabel}</span>
          </div>
          <Slider
            aria-label={gainTitle}
            min={-24}
            max={12}
            step={0.5}
            value={Math.max(-24, Math.min(12, gainDb))}
            onChange={setGain}
          />
        </div>
      )}
      {track.muted && <small title="成片中该轨道已静音">成片静音</small>}
      {track.solo && <small title="成片中该轨道已独奏">成片独奏</small>}
    </div>
  );
}
