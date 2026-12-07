import { useState } from 'react';
import {
  createMediaClip,
  mediaTrackKind,
  SFX_PRESET_CATALOG,
  TICKS_PER_SECOND,
} from '@linetest/contracts';
import { Add01Icon, AudioWave01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import {
  clearActiveTimelineDrag,
  command,
  insertClipNonOverlapping,
  timecode,
  writeTimelineDrag,
} from '../../shared/model';
import { Button, Icon, SegmentedControl } from '../../shared/ui';
import { addEffect, EFFECT_NAMES } from './clip-factory';
import { EffectPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './AudioTab.module.css';
import cardStyles from './ComponentsTab.module.css';

type AudioCategory = 'music' | 'voice';

/** 音频抽屉区分背景音乐/音效与人声配音，支持一键防重叠入轨、拖拽入轨及音量增益。 */
export function AudioTab({ view, clip, tick, send }: ResourcePanelProps) {
  const [category, setCategory] = useState<AudioCategory>('music');
  const editable = view.status === 'base';
  const audioTrack = view.work.tracks.find((t) => t.kind === mediaTrackKind('audio'));
  const clipEditable = editable && Boolean(clip) && !clip?.locks.locked;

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
      <div className={s.headerBar}>
        <SegmentedControl
          label="筛选音频类别"
          value={category}
          onChange={setCategory}
          options={[
            {
              value: 'music',
              label: musicAssets.length ? '音乐音效 (' + musicAssets.length + ')' : '音乐音效',
            },
            {
              value: 'voice',
              label: voiceAssets.length ? '人声配音 (' + voiceAssets.length + ')' : '人声配音',
            },
          ]}
        />
        <Button
          size="xs"
          variant="primary"
          disabled={!editable}
          title="导入背景音乐或音效"
          onClick={() => void send({ type: 'import_asset', insertAtTick: tick })}
        >
          <Icon icon={PlusSignIcon} size={12} />
          导入音频
        </Button>
      </div>

      <div className={cardStyles.section}>
        {!visible.length ? (
          <div className={s.emptyBox}>
            <span className={s.emptyIcon}>
              <Icon icon={AudioWave01Icon} size={18} />
            </span>
            <p>
              {category === 'music'
                ? '暂无背景音乐或音效，点击上方「导入音频」添加'
                : '暂无已生成的配音音频，可在「字幕」中按需生成'}
            </p>
          </div>
        ) : (
          <div className={s.trackList}>
            {visible.map((asset) => {
              const fileName = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
              const title =
                category === 'voice' ? (voiceLabels.get(asset.id) ?? fileName) : fileName;
              const durationTicks = asset.durationTicks ?? 4 * TICKS_PER_SECOND;
              return (
                <div
                  className={s.trackRow}
                  key={asset.id}
                  data-category={category}
                  draggable={editable && Boolean(audioTrack)}
                  onDragStart={(e) => {
                    if (!editable || !audioTrack) return;
                    writeTimelineDrag(e.dataTransfer, {
                      kind: 'asset',
                      assetId: asset.id,
                      title,
                      preferredTrackKind: 'audio',
                      durationTicks,
                    });
                  }}
                  onDragEnd={() => clearActiveTimelineDrag()}
                >
                  <span className={s.trackGlyph} aria-hidden="true">
                    <Icon icon={AudioWave01Icon} size={15} />
                  </span>
                  <div className={s.trackInfo}>
                    <strong title={title}>{title}</strong>
                    <span className={s.trackMeta}>
                      {asset.durationTicks !== undefined ? timecode(asset.durationTicks) : '音频'}
                    </span>
                  </div>
                  <Button
                    iconOnly
                    className={s.insertBtn}
                    aria-label={'插入时间轴：' + title}
                    title="插入时间轴"
                    disabled={!editable || !audioTrack}
                    onClick={() =>
                      audioTrack &&
                      void insertClipNonOverlapping(
                        view,
                        send,
                        'audio',
                        tick,
                        durationTicks,
                        (resolvedStart) =>
                          createMediaClip(
                            asset,
                            title,
                            resolvedStart,
                            crypto.randomUUID(),
                            crypto.randomUUID(),
                          ),
                        audioTrack.id,
                      )
                    }
                  >
                    <Icon icon={Add01Icon} size={14} />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {category === 'music' && (
        <div className={cardStyles.section}>
          <h3>内置微音效</h3>
          <div className={cardStyles.library}>
            {SFX_PRESET_CATALOG.map((sfx) => (
              <Button
                key={sfx.id}
                className={cardStyles.primitive}
                aria-label={sfx.label}
                data-kind="sfx"
                data-sfx-id={sfx.id}
                disabled={!editable}
                title={sfx.description + '（点击插入当前播放头）'}
                onClick={() =>
                  editable &&
                  void send({
                    type: 'insert_sfx',
                    sfxId: sfx.id,
                    startTick: tick,
                    ...(audioTrack ? { trackId: audioTrack.id } : {}),
                  })
                }
              >
                <span className={cardStyles.sample}>
                  <Icon icon={AudioWave01Icon} size={18} />
                </span>
                <span className={cardStyles.label}>
                  {sfx.label}
                  <small className={cardStyles.runtime}>
                    {(sfx.durationTicks / TICKS_PER_SECOND).toFixed(2)}s
                  </small>
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className={cardStyles.section}>
        <h3>音频处理</h3>
        <div className={cardStyles.library}>
          <Button
            className={cardStyles.primitive}
            data-kind="gain"
            draggable={editable}
            disabled={!clipEditable}
            title={
              clipEditable
                ? '点击或拖到时间轴片段上叠加增益'
                : clip?.locks.locked
                  ? '当前片段已锁定'
                  : '请先选中片段，或直接拖到时间轴片段上'
            }
            onDragStart={(e) => {
              if (!editable) return;
              writeTimelineDrag(e.dataTransfer, { kind: 'effect', effectKind: 'gain' });
            }}
            onDragEnd={() => clearActiveTimelineDrag()}
            onClick={() => clip && void send(command(addEffect('gain', clip, crypto.randomUUID())))}
          >
            <span className={cardStyles.sample}>
              <EffectPreviewIcon kind="gain" />
            </span>
            <span className={cardStyles.label}>{EFFECT_NAMES.gain}（−3 dB）</span>
          </Button>
        </div>
      </div>
    </>
  );
}
