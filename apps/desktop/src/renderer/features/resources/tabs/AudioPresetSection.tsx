import { useRef, useState } from 'react';
import {
  BGM_PRESET_CATALOG,
  searchSfx,
  SFX_CATEGORIES,
  type SfxPreset,
  TICKS_PER_SECOND,
} from '@linetest/contracts';
import { PlayIcon, StopIcon } from '@hugeicons/core-free-icons';
import { clearActiveTimelineDrag, writeTimelineDrag } from '../../../shared/model';
import { Button, Icon, TextField } from '../../../shared/ui';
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
  preset: SfxPreset;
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
      <div
        className={s.sfxInfo}
        data-sfx-id={preset.id}
        title={[
          preset.label,
          preset.description,
          preset.mood,
          '强度' + preset.intensity,
          '峰值 ' + (preset.peakTick / TICKS_PER_SECOND).toFixed(3) + ' 秒',
        ].join(' · ')}
      >
        <strong>{preset.label}</strong>
        <small>
          {preset.source} · {Number(seconds.toFixed(2))} 秒
        </small>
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

/** 内置底乐与音效试听图库，支持直接拖入时间轴音轨。 */
export function AudioPresetSection({
  kind,
  preview,
  editable,
}: {
  kind: 'bgm' | 'sfx';
  preview: AudioPreviewHandle;
  editable: boolean;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const resultHeading = useRef<HTMLHeadingElement>(null);
  function resetResults() {
    preview.stop();
    resultHeading.current?.scrollIntoView({ block: 'nearest' });
  }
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
  const matches = searchSfx(query).filter(
    (sfx) => category === '全部' || sfx.category === category,
  );
  return (
    <>
      <div className={s.sfxSearch}>
        <TextField
          type="search"
          aria-label="搜索音效"
          placeholder="搜音效、场景或情绪"
          value={query}
          onChange={(event) => {
            resetResults();
            setQuery(event.target.value);
          }}
        />
        <div className={s.sfxFilters} role="group" aria-label="音效分类">
          {['全部', ...SFX_CATEGORIES].map((name) => (
            <Button
              key={name}
              size="xs"
              aria-pressed={name === category}
              onClick={() => {
                if (name === category) return;
                resetResults();
                setCategory(name);
              }}
            >
              {name}
            </Button>
          ))}
        </div>
      </div>
      <h3 ref={resultHeading} aria-live="polite">
        内置音效 · {matches.length}
      </h3>
      {!matches.length && (
        <div className={s.emptyBox}>
          <p>没找到匹配的音效</p>
          <Button
            size="xs"
            variant="subtle"
            onClick={() => {
              setCategory('全部');
              setQuery('');
            }}
          >
            清除筛选
          </Button>
        </div>
      )}
      <div className={s.sfxGrid}>
        {matches.map((preset) => (
          <SfxPresetCard key={preset.id} preset={preset} preview={preview} editable={editable} />
        ))}
      </div>
    </>
  );
}
