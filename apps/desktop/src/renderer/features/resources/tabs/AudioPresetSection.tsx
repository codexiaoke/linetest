import { BGM_PRESET_CATALOG, SFX_PRESET_CATALOG, TICKS_PER_SECOND } from '@linetest/contracts';
import { PlayIcon, StopIcon } from '@hugeicons/core-free-icons';
import { clearActiveTimelineDrag, writeTimelineDrag } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { SuggestButton } from '../components/GalleryCard';
import type { useAudioPreview } from '../model/useAudioPreview';
import s from './AudioTab.module.css';

export type AudioPreviewHandle = ReturnType<typeof useAudioPreview>;

export function AudioPreviewButton({
  preview,
  itemKey,
  title,
  available,
  toggle,
}: {
  preview: AudioPreviewHandle;
  itemKey: string;
  title: string;
  available: boolean;
  toggle: () => Promise<void>;
}) {
  const isLoading = preview.loadingKey === itemKey;
  const isPlaying = preview.playingKey === itemKey;
  const label = isLoading ? '取消试听' : isPlaying ? '停止试听' : '试听';
  return (
    <Button
      iconOnly
      className={s.audioAction}
      aria-label={label + '：' + title}
      aria-pressed={isPlaying}
      aria-busy={isLoading}
      title={available ? label : '当前宿主未接通试听'}
      disabled={!available}
      onClick={() => void toggle()}
    >
      <Icon icon={isPlaying || isLoading ? StopIcon : PlayIcon} size={13} />
    </Button>
  );
}

function BgmPresetCard({
  preset,
  preview,
  editable,
}: {
  preset: (typeof BGM_PRESET_CATALOG)[number];
  preview: AudioPreviewHandle;
  editable: boolean;
}) {
  const seconds = preset.durationTicks / TICKS_PER_SECOND;
  return (
    <article
      className={s.bgmCard}
      draggable={editable}
      onDragStart={(e) => {
        if (!editable) return;
        writeTimelineDrag(e.dataTransfer, {
          kind: 'bgm_preset',
          presetId: preset.id,
          preferredTrackKind: 'audio',
          durationTicks: preset.durationTicks,
        });
      }}
      onDragEnd={() => clearActiveTimelineDrag()}
    >
      <div className={s.bgmTitle}>
        <strong>{preset.label}</strong>
        <AudioPreviewButton
          preview={preview}
          itemKey={'bgm:' + preset.id}
          title={preset.label}
          available={preview.canPreviewPreset}
          toggle={() => preview.togglePreset('bgm', preset.id)}
        />
      </div>
      <p>{preset.description}</p>
      <div className={s.bgmFooter}>
        <span className={s.durationBadge}>{seconds}s 循环</span>
        <SuggestButton text={'底乐用「' + preset.label + '」'} />
      </div>
    </article>
  );
}

function SfxPresetCard({
  preset,
  preview,
  editable,
}: {
  preset: (typeof SFX_PRESET_CATALOG)[number];
  preview: AudioPreviewHandle;
  editable: boolean;
}) {
  const seconds = preset.durationTicks / TICKS_PER_SECOND;
  return (
    <div
      className={s.sfxCard}
      draggable={editable}
      onDragStart={(e) => {
        if (!editable) return;
        writeTimelineDrag(e.dataTransfer, {
          kind: 'sfx_preset',
          sfxId: preset.id,
          preferredTrackKind: 'audio',
          durationTicks: preset.durationTicks,
        });
      }}
      onDragEnd={() => clearActiveTimelineDrag()}
    >
      <div className={s.sfxInfo} data-sfx-id={preset.id} title={preset.description}>
        <strong>{preset.label}</strong>
        <small>{seconds.toFixed(2)}s</small>
      </div>
      <AudioPreviewButton
        preview={preview}
        itemKey={'sfx:' + preset.id}
        title={preset.label}
        available={preview.canPreviewPreset}
        toggle={() => preview.togglePreset('sfx', preset.id)}
      />
      <SuggestButton text={'加「' + preset.label + '」音效'} />
    </div>
  );
}

/** 内置底乐与微音效试听图库，支持直接拖入时间轴音轨。 */
export function AudioPresetSection({
  kind,
  preview,
  editable,
}: {
  kind: 'bgm' | 'sfx';
  preview: AudioPreviewHandle;
  editable: boolean;
}) {
  if (kind === 'bgm') {
    return (
      <>
        <h3>内置氛围底乐</h3>
        <div className={s.bgmList}>
          {BGM_PRESET_CATALOG.map((preset) => (
            <BgmPresetCard key={preset.id} preset={preset} preview={preview} editable={editable} />
          ))}
        </div>
      </>
    );
  }
  return (
    <>
      <h3>内置微音效</h3>
      <div className={s.sfxGrid}>
        {SFX_PRESET_CATALOG.map((preset) => (
          <SfxPresetCard key={preset.id} preset={preset} preview={preview} editable={editable} />
        ))}
      </div>
    </>
  );
}
