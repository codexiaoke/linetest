import { useState } from 'react';
import { BGM_PRESET_CATALOG, SFX_PRESET_CATALOG, TICKS_PER_SECOND } from '@linetest/contracts';
import { AudioWave01Icon, PlayIcon, PlusSignIcon, StopIcon } from '@hugeicons/core-free-icons';
import { assetDuration, clearActiveTimelineDrag, writeTimelineDrag } from '../../shared/model';
import { Button, Icon, SegmentedControl } from '../../shared/ui';
import { AssetAnalysisBadge, AssetAnalysisDetail } from './AssetAnalysis';
import type { ResourcePanelProps } from './ResourcePanel';
import { useAudioPreview } from './useAudioPreview';
import { SuggestButton } from './GalleryCard';
import { ReferenceButton } from './ReferenceButton';
import s from './AudioTab.module.css';

type AudioCategory = 'music' | 'voice';

const AUDIO_SECTIONS = [
  { value: 'assets', label: '素材' },
  { value: 'bgm', label: '底乐' },
  { value: 'sfx', label: '音效' },
] as const;
type AudioSection = (typeof AUDIO_SECTIONS)[number]['value'];

type Preview = ReturnType<typeof useAudioPreview>;

function PreviewButton({
  preview,
  itemKey,
  title,
  available,
  toggle,
}: {
  preview: Preview;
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

function PresetSection({
  kind,
  preview,
  editable,
}: {
  kind: 'bgm' | 'sfx';
  preview: Preview;
  editable: boolean;
}) {
  const presets = kind === 'bgm' ? BGM_PRESET_CATALOG : SFX_PRESET_CATALOG;
  return (
    <>
      <h3>{kind === 'bgm' ? '内置氛围底乐' : '内置微音效'}</h3>
      <div className={kind === 'bgm' ? s.bgmList : s.sfxGrid}>
        {presets.map((preset) => {
          const audition = (
            <PreviewButton
              preview={preview}
              itemKey={kind + ':' + preset.id}
              title={preset.label}
              available={preview.canPreviewPreset}
              toggle={() => preview.togglePreset(kind, preset.id)}
            />
          );
          const seconds = preset.durationTicks / TICKS_PER_SECOND;
          return kind === 'bgm' ? (
            <article
              className={s.bgmCard}
              key={preset.id}
              draggable={editable}
              onDragStart={(e) => {
                if (!editable) return;
                writeTimelineDrag(e.dataTransfer, {
                  kind: 'bgm_preset',
                  presetId: preset.id as (typeof BGM_PRESET_CATALOG)[number]['id'],
                  preferredTrackKind: 'audio',
                  durationTicks: preset.durationTicks,
                });
              }}
              onDragEnd={() => clearActiveTimelineDrag()}
            >
              <div className={s.bgmTitle}>
                <strong>{preset.label}</strong>
                {audition}
              </div>
              <p>{preset.description}</p>
              <div className={s.bgmFooter}>
                <span className={s.durationBadge}>{seconds}s 循环</span>
                <SuggestButton text={'底乐用「' + preset.label + '」'} />
              </div>
            </article>
          ) : (
            <div
              className={s.sfxCard}
              key={preset.id}
              draggable={editable}
              onDragStart={(e) => {
                if (!editable) return;
                writeTimelineDrag(e.dataTransfer, {
                  kind: 'sfx_preset',
                  sfxId: preset.id as (typeof SFX_PRESET_CATALOG)[number]['id'],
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
              {audition}
              <SuggestButton text={'加「' + preset.label + '」音效'} />
            </div>
          );
        })}
      </div>
    </>
  );
}

/** 音频抽屉提供音乐音效和人声素材的试听与引用。 */
export function AudioTab({
  view,
  send,
  assetAnalysis,
  openRecognitionSettings,
}: ResourcePanelProps) {
  const [section, setSection] = useState<AudioSection>(() =>
    view.work.assets.some((asset) => asset.kind === 'audio') ? 'assets' : 'bgm',
  );
  const [category, setCategory] = useState<AudioCategory>('music');
  const [expanded, setExpanded] = useState<string>();
  const preview = useAudioPreview();
  const editable = view.status === 'base';

  // 反查每份配音资产对应的台词正文，避免在列表中直接裸露哈希文件名。
  const voiceLabels = new Map<string, string>();
  for (const track of view.work.tracks) {
    for (const item of track.clips) {
      for (const take of item.takes) {
        if (
          take.payload.kind === 'narration' &&
          take.payload.assetId &&
          !voiceLabels.has(take.payload.assetId)
        ) {
          voiceLabels.set(take.payload.assetId, take.payload.text.trim() || item.title || item.id);
        }
      }
    }
  }

  const audioAssets = view.work.assets.filter((asset) => asset.kind === 'audio');
  const isVoiceAsset = (id: string, path: string) =>
    voiceLabels.has(id) || /(?:^|\/)tts-[^/]+\.wav$/i.test(path);
  const musicAssets = audioAssets.filter((a) => !isVoiceAsset(a.id, a.location.path));
  const voiceAssets = audioAssets.filter((a) => isVoiceAsset(a.id, a.location.path));
  const visible = category === 'music' ? musicAssets : voiceAssets;

  return (
    <>
      <nav className={s.sectionNav} aria-label="音频抽屉">
        <SegmentedControl
          label="音频分段"
          value={section}
          options={AUDIO_SECTIONS}
          onChange={(next) => {
            if (next === section) return;
            preview.stop();
            setSection(next);
          }}
        />
      </nav>
      {preview.error && (
        <p role="alert" className={s.previewError}>
          {preview.error}
        </p>
      )}
      <section aria-label="音频素材" hidden={section !== 'assets'}>
        <div className={s.assetToolbar}>
          <Button
            size="xs"
            variant="subtle"
            disabled={!editable}
            title="导入音频"
            onClick={() => void send({ type: 'import_asset' })}
          >
            <Icon icon={PlusSignIcon} size={12} />
            导入音频
          </Button>
          <SegmentedControl
            label="筛选音频类别"
            value={category}
            onChange={(next) => {
              preview.stop();
              setCategory(next);
            }}
            options={[
              {
                value: 'music',
                label: musicAssets.length ? '音乐 (' + musicAssets.length + ')' : '音乐',
              },
              {
                value: 'voice',
                label: voiceAssets.length ? '人声 (' + voiceAssets.length + ')' : '人声',
              },
            ]}
          />
        </div>
        {!visible.length ? (
          <div className={s.emptyBox}>
            <span className={s.emptyIcon}>
              <Icon icon={AudioWave01Icon} size={18} />
            </span>
            <p>{category === 'music' ? '还没有导入音乐或音效。' : '还没有人声素材。'}</p>
          </div>
        ) : (
          <div className={s.trackList}>
            {visible.map((asset) => {
              const fileName = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
              const title =
                category === 'voice' ? (voiceLabels.get(asset.id) ?? fileName) : fileName;
              const analysis = assetAnalysis?.[asset.id];
              return (
                <div
                  className={s.trackRow}
                  key={asset.id}
                  data-category={category}
                  draggable={editable}
                  onDragStart={(e) => {
                    if (!editable) return;
                    writeTimelineDrag(e.dataTransfer, {
                      kind: 'asset',
                      assetId: asset.id,
                      title,
                      preferredTrackKind: category === 'voice' ? 'voice' : 'audio',
                      durationTicks: asset.durationTicks ?? 4 * TICKS_PER_SECOND,
                    });
                  }}
                  onDragEnd={() => clearActiveTimelineDrag()}
                >
                  <div className={s.trackBody}>
                    <span className={s.trackGlyph} aria-hidden="true">
                      <Icon icon={AudioWave01Icon} size={15} />
                    </span>
                    <div className={s.trackInfo}>
                      <strong title={title}>{title}</strong>
                      <span className={s.trackMeta}>
                        {asset.durationTicks !== undefined
                          ? assetDuration(asset.durationTicks)
                          : '音频'}
                      </span>
                    </div>
                  </div>
                  <ReferenceButton
                    target={{ kind: 'asset', assetId: asset.id }}
                    text={fileName}
                    name={'素材 ' + title}
                  />
                  <PreviewButton
                    preview={preview}
                    itemKey={'asset:' + asset.id}
                    title={title}
                    available={preview.canPreviewAsset}
                    toggle={() => preview.toggleAsset(asset)}
                  />
                  <AssetAnalysisBadge
                    asset={asset}
                    analysis={analysis}
                    send={send}
                    expanded={expanded === asset.id}
                    toggle={() => setExpanded(expanded === asset.id ? undefined : asset.id)}
                  />
                  {expanded === asset.id && analysis?.status === 'done' && (
                    <AssetAnalysisDetail
                      key={asset.sha256}
                      {...{ asset, send, analysis, openRecognitionSettings }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section aria-label="氛围底乐" hidden={section !== 'bgm'}>
        <PresetSection kind="bgm" preview={preview} editable={editable} />
      </section>
      <section aria-label="微音效" hidden={section !== 'sfx'}>
        <PresetSection kind="sfx" preview={preview} editable={editable} />
      </section>
    </>
  );
}
