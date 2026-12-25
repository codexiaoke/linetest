import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  SmartPhone01Icon,
  VolumeHighIcon,
  VolumeMute01Icon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import type { usePlaybackTransport } from '../usePlaybackTransport';
import s from '../PreviewMonitor.module.css';

export function TransportButtons({
  transport,
  muted,
  toggleMute,
  smallSpeaker = false,
  toggleSmallSpeaker,
}: {
  transport: ReturnType<typeof usePlaybackTransport>;
  muted: boolean;
  toggleMute: () => void;
  smallSpeaker?: boolean;
  toggleSmallSpeaker?: () => void;
}) {
  const muteLabel = muted ? '取消静音' : '静音';
  return (
    <div className={s.transportButtons}>
      {[
        {
          label: '跳至片头',
          icon: PreviousIcon,
          act: () => transport.seek(0),
          disabled: transport.frame === 0,
        },
        {
          label: '上一帧',
          icon: ArrowLeft01Icon,
          act: () => transport.seek(transport.frame - 1),
          disabled: transport.frame === 0,
        },
        {
          label: transport.playing ? '暂停' : '播放',
          icon: transport.playing ? PauseIcon : PlayIcon,
          act: transport.toggle,
          disabled: !transport.end,
        },
        {
          label: '下一帧',
          icon: ArrowRight01Icon,
          act: () => transport.seek(transport.frame + 1),
          disabled: transport.frame === transport.last,
        },
        {
          label: '跳至片尾',
          icon: NextIcon,
          act: () => transport.seek(transport.last),
          disabled: transport.frame === transport.last,
        },
      ].map((b) => (
        <Button
          iconOnly
          aria-pressed={b.act === transport.toggle ? transport.playing : undefined}
          data-transport={b.act === transport.toggle ? 'play' : undefined}
          key={b.label}
          aria-label={b.label}
          title={b.label}
          disabled={b.disabled}
          onClick={b.act}
        >
          <Icon icon={b.icon} />
        </Button>
      ))}
      <Button
        iconOnly
        aria-label={muteLabel}
        title={muteLabel}
        aria-pressed={muted}
        onClick={toggleMute}
      >
        <Icon icon={muted ? VolumeMute01Icon : VolumeHighIcon} />
      </Button>
      {toggleSmallSpeaker && (
        <Button
          iconOnly
          aria-label="手机外放监听"
          title="手机小喇叭单声道监听（280Hz–6.4kHz），检查配音清晰度与相位抵消"
          aria-pressed={smallSpeaker}
          onClick={toggleSmallSpeaker}
        >
          <Icon icon={SmartPhone01Icon} />
        </Button>
      )}
    </div>
  );
}
