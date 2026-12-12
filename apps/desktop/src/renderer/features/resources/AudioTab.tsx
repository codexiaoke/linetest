import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import {
  BGM_PRESET_CATALOG,
  createMediaClip,
  mediaTrackKind,
  NARRATION_DUCKING,
  SFX_PRESET_CATALOG,
  TICKS_PER_SECOND,
  type WorkAudioMixConfig,
} from '@linetest/contracts';
import {
  Add01Icon,
  AudioWave01Icon,
  PlayIcon,
  PlusSignIcon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import {
  activeTake,
  clearActiveTimelineDrag,
  command,
  insertClipNonOverlapping,
  timecode,
  writeTimelineDrag,
  type ClipView,
  type Send,
} from '../../shared/model';
import { Button, Icon, SegmentedControl, Slider, Switch } from '../../shared/ui';
import { addEffect, EFFECT_NAMES } from './clip-factory';
import { AssetAnalysisBadge, AssetAnalysisDetail } from './AssetAnalysis';
import type { ResourcePanelProps } from './ResourcePanel';
import { useAudioPreview } from './useAudioPreview';
import { ReferenceButton } from './ReferenceButton';
import s from './AudioTab.module.css';

type AudioCategory = 'music' | 'voice';

const AUDIO_SECTIONS = [
  { value: 'assets', label: '素材' },
  { value: 'bgm', label: '底乐' },
  { value: 'sfx', label: '音效' },
  { value: 'mix', label: '混音' },
] as const;
type AudioSection = (typeof AUDIO_SECTIONS)[number]['value'];

type GainEffect = Extract<ClipView['effects'][number], { kind: 'gain' }>;
type Preview = ReturnType<typeof useAudioPreview>;

const DEFAULT_AUDIO_MIX: WorkAudioMixConfig = {
  duckingEnabled: true,
  duckingGainDb: NARRATION_DUCKING.gainDb,
};

function dbLabel(gainDb: number) {
  return (gainDb > 0 ? '+' : '') + gainDb + ' dB';
}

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
      draggable={false}
      aria-label={label + '：' + title}
      aria-pressed={isPlaying}
      aria-busy={isLoading}
      title={available ? label : '当前宿主未接通试听'}
      disabled={!available}
      onClick={(e) => {
        e.stopPropagation();
        void toggle();
      }}
    >
      <Icon icon={isPlaying || isLoading ? StopIcon : PlayIcon} size={13} />
    </Button>
  );
}

function PresetSection({
  kind,
  editable,
  preview,
  tick,
  trackId,
  send,
}: {
  kind: 'bgm' | 'sfx';
  editable: boolean;
  preview: Preview;
  tick: number;
  trackId: string | undefined;
  send: Send;
}) {
  const presets =
    kind === 'bgm'
      ? BGM_PRESET_CATALOG.map((preset) => ({
          ...preset,
          request: {
            type: 'insert_bgm_preset',
            presetId: preset.id,
            loopToEnd: true,
          } as const,
        }))
      : SFX_PRESET_CATALOG.map((preset) => ({
          ...preset,
          request: { type: 'insert_sfx', sfxId: preset.id, startTick: tick } as const,
        }));

  return (
    <>
      <h3>{kind === 'bgm' ? '内置氛围底乐' : '内置微音效'}</h3>
      <div className={kind === 'bgm' ? s.bgmList : s.sfxGrid}>
        {presets.map((preset) => {
          const insert = () => void send({ ...preset.request, ...(trackId ? { trackId } : {}) });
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
            <article className={s.bgmCard} key={preset.id}>
              <div className={s.bgmTitle}>
                <strong>{preset.label}</strong>
                {audition}
              </div>
              <p>{preset.description}</p>
              <div className={s.bgmFooter}>
                <span className={s.durationBadge}>{seconds}s 循环</span>
                <Button
                  size="xs"
                  variant="subtle"
                  aria-label={'插入底乐：' + preset.label}
                  data-kind="bgm"
                  data-bgm-id={preset.id}
                  disabled={!editable}
                  onClick={insert}
                >
                  铺满全片
                </Button>
              </div>
            </article>
          ) : (
            <div className={s.sfxCard} key={preset.id}>
              <Button
                className={s.sfxInsert}
                data-kind="sfx"
                data-sfx-id={preset.id}
                aria-label={preset.label}
                disabled={!editable}
                title={preset.description + '（点击插入）'}
                onClick={insert}
              >
                <strong>{preset.label}</strong>
                <small>{seconds.toFixed(2)}s</small>
              </Button>
              {audition}
            </div>
          );
        })}
      </div>
    </>
  );
}

/** 滑动时合并等待中的值，以上一次成功写入为基准发命令，避免重复创建首个增益或覆盖另一项设置。 */
function useMixEdits<Value>(
  current: Value,
  enabled: boolean,
  save: (next: Value, prior: Value) => Promise<boolean>,
) {
  const [draft, setDraft] = useState<{ value: Value }>();
  const pending = useRef<{ next: { value: Value } } | null>(null);
  useLayoutEffect(
    () => () => {
      // 片段切换、锁定或进入试看时丢弃尚未派发的输入。
      pending.current = null;
    },
    [enabled],
  );

  async function edit(update: (value: Value) => Value) {
    if (!enabled) return;
    const next = { value: update(pending.current ? pending.current.next.value : current) };
    setDraft(next);
    if (pending.current) {
      pending.current.next = next;
      return;
    }

    const request = { next };
    pending.current = request;
    let prior = current;
    try {
      while (pending.current === request) {
        const entry = request.next;
        if (await save(entry.value, prior)) prior = entry.value;
        if (entry === request.next) break;
      }
    } finally {
      if (pending.current === request) pending.current = null;
      setDraft((value) => (value === request.next ? undefined : value));
    }
  }

  return [enabled && draft ? draft.value : current, edit] as const;
}

function MixSlider({
  label,
  display,
  ...slider
}: Omit<ComponentProps<typeof Slider>, 'aria-label'> & { label: string; display: string }) {
  return (
    <div className={s.mixSlider}>
      <span>{label}</span>
      <Slider aria-label={label} {...slider} />
      <span className={s.mixValue}>{display}</span>
    </div>
  );
}

function ClipMixControls({
  clip,
  editable,
  send,
}: {
  clip: ClipView;
  editable: boolean;
  send: Send;
}) {
  const [gain, editGain] = useMixEdits(
    clip.effects.find((effect) => effect.kind === 'gain'),
    editable,
    (effect, prior) =>
      effect
        ? send(command({ type: prior ? 'update_effect' : 'add_effect', clipId: clip.id, effect }))
        : Promise.resolve(false),
  );
  const durationTicks = clip.range.endTick - clip.range.startTick;
  const maxFadeSeconds = Math.min(5, durationTicks / TICKS_PER_SECOND);
  const take = activeTake(clip);
  const media =
    take?.payload.kind === 'media' && take.payload.stream === 'audio' ? take.payload : undefined;
  const playback = media?.playback;

  function changeGain(
    changes: Partial<Pick<GainEffect, 'gainDb' | 'fadeInTicks' | 'fadeOutTicks'>>,
  ) {
    void editGain((effect) => ({
      ...(effect ?? {
        id: crypto.randomUUID(),
        range: { startTick: 0, endTick: durationTicks },
        kind: 'gain',
        gainDb: 0,
      }),
      ...changes,
    }));
  }

  return (
    <>
      <MixSlider
        label="片段音量"
        min={-24}
        max={12}
        step={0.5}
        value={Math.max(-24, Math.min(12, gain?.gainDb ?? 0))}
        display={dbLabel(gain?.gainDb ?? 0)}
        disabled={!editable}
        onChange={(gainDb) => changeGain({ gainDb })}
      />
      {(
        [
          ['fadeInTicks', '淡入时长'],
          ['fadeOutTicks', '淡出时长'],
        ] as const
      ).map(([field, label]) => {
        const seconds = Math.min(maxFadeSeconds, (gain?.[field] ?? 0) / TICKS_PER_SECOND);
        return (
          <MixSlider
            key={field}
            label={label}
            min={0}
            max={maxFadeSeconds}
            step={0.1}
            value={seconds}
            display={Number(seconds.toFixed(3)) + ' 秒'}
            disabled={!editable}
            onChange={(value) =>
              changeGain({ [field]: Math.min(durationTicks, Math.round(value * TICKS_PER_SECOND)) })
            }
          />
        );
      })}
      {media && take && (
        <div className={s.mixToggle}>
          <span>循环铺满</span>
          <Switch
            aria-label="循环铺满"
            checked={playback?.mode === 'play' && playback.loop}
            disabled={!editable || playback?.mode === 'freeze'}
            onChange={(loop) => {
              if (playback?.mode === 'freeze') return;
              void send(
                command({
                  type: 'set_media_playback',
                  clipId: clip.id,
                  takeId: take.id,
                  playback: {
                    mode: 'play',
                    speed: playback?.speed ?? 1,
                    reverse: playback?.reverse ?? false,
                    loop,
                  },
                }),
              );
            }}
          />
        </div>
      )}
    </>
  );
}

function DuckingControls({ view, send }: Pick<ResourcePanelProps, 'view' | 'send'>) {
  const editable = view.status === 'base';
  const [mix, editMix] = useMixEdits(
    view.work.audioMix ?? DEFAULT_AUDIO_MIX,
    editable,
    (audioMix) => send(command({ type: 'set_audio_mix', audioMix })),
  );
  return (
    <section className={s.mixCard} aria-label="背景乐自动闪避">
      <h3>背景乐自动闪避</h3>
      <div className={s.mixToggle}>
        <span>人声自动压低背景乐</span>
        <Switch
          aria-label="人声自动压低背景乐"
          checked={mix.duckingEnabled}
          disabled={!editable}
          onChange={(duckingEnabled) => void editMix((value) => ({ ...value, duckingEnabled }))}
        />
      </div>
      <MixSlider
        label="压低深度"
        min={-24}
        max={0}
        step={1}
        value={mix.duckingGainDb}
        display={dbLabel(mix.duckingGainDb)}
        disabled={!editable}
        onChange={(duckingGainDb) => void editMix((value) => ({ ...value, duckingGainDb }))}
      />
    </section>
  );
}

/** 音频抽屉管理音乐音效和人声素材的试听、入轨及混音。 */
export function AudioTab({
  view,
  clip,
  tick,
  send,
  assetAnalysis,
  openRecognitionSettings,
}: ResourcePanelProps) {
  const [section, setSection] = useState<AudioSection>('assets');
  const [category, setCategory] = useState<AudioCategory>('music');
  const [expanded, setExpanded] = useState<string>();
  const preview = useAudioPreview();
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
            variant="primary"
            disabled={!editable}
            title="导入音频"
            onClick={() => void send({ type: 'import_asset', insertAtTick: tick })}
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
            <p>
              {category === 'music'
                ? '还没有导入音乐或音效。'
                : '还没有人声素材，可在「字幕」中生成配音。'}
            </p>
          </div>
        ) : (
          <div className={s.trackList}>
            {visible.map((asset) => {
              const fileName = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
              const title =
                category === 'voice' ? (voiceLabels.get(asset.id) ?? fileName) : fileName;
              const durationTicks = asset.durationTicks ?? 4 * TICKS_PER_SECOND;
              const analysis = assetAnalysis?.[asset.id];
              return (
                <div className={s.trackRow} key={asset.id} data-category={category}>
                  <div
                    className={s.trackDragBody}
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
                  <Button
                    iconOnly
                    draggable={false}
                    className={s.audioAction}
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
                      {...{ asset, view, tick, send, analysis, openRecognitionSettings }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section aria-label="氛围底乐" hidden={section !== 'bgm'}>
        <PresetSection
          kind="bgm"
          editable={editable}
          preview={preview}
          tick={tick}
          trackId={audioTrack?.id}
          send={send}
        />
      </section>
      <section aria-label="微音效" hidden={section !== 'sfx'}>
        <PresetSection
          kind="sfx"
          editable={editable}
          preview={preview}
          tick={tick}
          trackId={audioTrack?.id}
          send={send}
        />
      </section>
      {/* 分段切换保留混音控件的写入队列，避免丢弃滑动中尚未发出的最后一个值。 */}
      <section aria-label="混音" hidden={section !== 'mix'}>
        <section className={s.mixCard} aria-label="当前片段混音">
          <h3>当前片段混音</h3>
          {clip ? (
            <ClipMixControls key={clip.id} clip={clip} editable={clipEditable} send={send} />
          ) : (
            <p>选中时间轴片段后调节音量、淡入和淡出。</p>
          )}
          <div
            className={s.gainDrag}
            draggable={editable}
            title={
              clipEditable
                ? '点击或拖到时间轴片段上叠加增益'
                : clip?.locks.locked
                  ? '当前片段已锁定，可拖到其他片段'
                  : '请先选中片段，或直接拖到时间轴片段上'
            }
            onDragStart={(e) => {
              if (!editable) return;
              writeTimelineDrag(e.dataTransfer, { kind: 'effect', effectKind: 'gain' });
            }}
            onDragEnd={() => clearActiveTimelineDrag()}
          >
            <Button
              size="xs"
              variant="subtle"
              data-kind="gain"
              disabled={!clipEditable}
              onClick={() =>
                clip && void send(command(addEffect('gain', clip, crypto.randomUUID())))
              }
            >
              <Icon icon={AudioWave01Icon} size={13} />
              {EFFECT_NAMES.gain}（−3 dB）
            </Button>
          </div>
        </section>
        <DuckingControls view={view} send={send} />
      </section>
    </>
  );
}
