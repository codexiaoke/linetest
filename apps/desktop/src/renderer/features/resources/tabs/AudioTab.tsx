import { useState } from 'react';
import { TICKS_PER_SECOND, type AssetAnalysisStatus, type AssetRecord } from '@linetest/contracts';
import { AudioWave01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import {
  assetDuration,
  clearActiveTimelineDrag,
  writeTimelineDrag,
  type ClipView,
  type WorkView,
} from '../../../shared/model';
import { Button, Icon, SegmentedControl } from '../../../shared/ui';
import { AssetAnalysisBadge, AssetAnalysisDetail } from '../components/AssetAnalysis';
import { ReferenceButton } from '../components/ReferenceButton';
import type { ResourcePanelProps } from '../model/types';
import { useAudioPreview } from '../model/useAudioPreview';
import {
  AudioPresetSection,
  AudioPreviewButton,
  type AudioPreviewHandle,
} from './AudioPresetSection';
import s from './AudioTab.module.css';

type AudioCategory = 'music' | 'voice';

const AUDIO_SECTIONS = [
  { value: 'assets', label: '素材' },
  { value: 'bgm', label: '底乐' },
  { value: 'sfx', label: '音效' },
] as const;
type AudioSection = (typeof AUDIO_SECTIONS)[number]['value'];

/** 反查每份配音资产对应的台词正文，避免在列表中直接裸露哈希文件名。 */
function registerVoiceLabels(labels: Map<string, string>, clip: ClipView) {
  for (const take of clip.takes) {
    if (
      take.payload.kind === 'narration' &&
      take.payload.assetId &&
      !labels.has(take.payload.assetId)
    ) {
      labels.set(take.payload.assetId, take.payload.text.trim() || clip.title || clip.id);
    }
  }
}

function collectVoiceLabels(view: WorkView): Map<string, string> {
  const labels = new Map<string, string>();
  for (const track of view.work.tracks) {
    for (const item of track.clips) registerVoiceLabels(labels, item);
  }
  return labels;
}

function isVoiceAsset(asset: AssetRecord, voiceLabels: ReadonlyMap<string, string>): boolean {
  return voiceLabels.has(asset.id) || /(?:^|\/)tts-[^/]+\.wav$/i.test(asset.location.path);
}

function AudioAssetRow({
  asset,
  category,
  voiceLabel,
  view,
  preview,
  analysis,
  expanded,
  onToggle,
  send,
  openRecognitionSettings,
}: Pick<ResourcePanelProps, 'view' | 'send' | 'openRecognitionSettings'> & {
  asset: AssetRecord;
  category: AudioCategory;
  voiceLabel: string | undefined;
  preview: AudioPreviewHandle;
  analysis: AssetAnalysisStatus | undefined;
  expanded: boolean;
  onToggle: () => void;
}) {
  const editable = view.status === 'base';
  const fileName = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
  const title = category === 'voice' ? (voiceLabel ?? fileName) : fileName;
  return (
    <div
      className={s.trackRow}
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
            {asset.durationTicks !== undefined ? assetDuration(asset.durationTicks) : '音频'}
          </span>
        </div>
      </div>
      <ReferenceButton
        target={{ kind: 'asset', assetId: asset.id }}
        text={fileName}
        name={'素材 ' + title}
      />
      <AudioPreviewButton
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
        expanded={expanded}
        toggle={onToggle}
      />
      {expanded && analysis?.status === 'done' && (
        <AssetAnalysisDetail
          key={asset.sha256}
          {...{ asset, view, send, analysis, openRecognitionSettings }}
        />
      )}
    </div>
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

  const voiceLabels = collectVoiceLabels(view);
  const audioAssets = view.work.assets.filter((asset) => asset.kind === 'audio');
  const musicAssets = audioAssets.filter((asset) => !isVoiceAsset(asset, voiceLabels));
  const voiceAssets = audioAssets.filter((asset) => isVoiceAsset(asset, voiceLabels));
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
            {visible.map((asset) => (
              <AudioAssetRow
                key={asset.id}
                asset={asset}
                category={category}
                voiceLabel={voiceLabels.get(asset.id)}
                view={view}
                preview={preview}
                analysis={assetAnalysis?.[asset.id]}
                expanded={expanded === asset.id}
                onToggle={() => setExpanded(expanded === asset.id ? undefined : asset.id)}
                send={send}
                openRecognitionSettings={openRecognitionSettings}
              />
            ))}
          </div>
        )}
      </section>
      <section aria-label="氛围底乐" hidden={section !== 'bgm'}>
        <AudioPresetSection kind="bgm" preview={preview} editable={editable} />
      </section>
      <section aria-label="内置音效" hidden={section !== 'sfx'}>
        {section === 'sfx' && (
          <AudioPresetSection kind="sfx" preview={preview} editable={editable} />
        )}
      </section>
    </>
  );
}
