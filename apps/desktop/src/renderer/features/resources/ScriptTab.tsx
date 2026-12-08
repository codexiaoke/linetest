import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { AnchorIcon } from '@hugeicons/core-free-icons';
import {
  NarrationRetimeStrategySchema,
  TICKS_PER_SECOND,
  WorkSubtitleStyleSchema,
  type NarrationWord,
} from '@linetest/contracts';
import {
  activeTake,
  buildElementClip,
  command,
  insertClipNonOverlapping,
  narrationLines,
  timecode,
  type WorkView,
} from '../../shared/model';
import {
  Badge,
  Button,
  Checkbox,
  Disclosure,
  Icon,
  Select,
  Slider,
  Switch,
  isShortcutReserved,
} from '../../shared/ui';
import { primitives as ui } from '../../shared/styles';
import { CLIP_NAMES, insertionTrack } from './clip-factory';
import type { ResourcePanelProps } from './ResourcePanel';
import { NarrationEditor } from './NarrationEditor';
import { PronunciationDialog } from './PronunciationDialog';
import { VoiceRecorderButton } from './VoiceRecorderButton';
import type { NarrationOptions, useNarrationTasks } from './useNarrationTasks';
import s from './ScriptTab.module.css';

const SUBTITLE_STYLES = [
  { value: 'bar', label: '经典底条' },
  { value: 'pill', label: '紧凑胶囊' },
  { value: 'cinema', label: '影院高亮' },
];

const RETIME_OPTIONS = [
  { value: 'ripple', label: '顺延后续' },
  { value: 'compress_gaps', label: '压缩句间空白' },
];

function scriptLines(view: WorkView) {
  const timings = new Map(view.timeline.clips.map((t) => [t.clipId, t]));
  const unresolved = new Set(view.timeline.unresolved.map((u) => u.clipId));
  const visuals = view.work.tracks
    .flatMap((track) => {
      if (track.kind !== 'main' && track.kind !== 'overlay') return [];
      return track.clips.flatMap((clip) => {
        const timing = timings.get(clip.id);
        const payload = activeTake(clip)?.payload;
        const object =
          payload?.kind === 'primitive_scene' && payload.objects.length === 1 && payload.objects[0];
        const label =
          object && object.kind !== 'pack_widget' ? CLIP_NAMES[object.kind] : clip.title || clip.id;
        return timing ? [{ kind: track.kind, clip, label, timing }] : [];
      });
    })
    .sort((a, b) => a.timing.range.startTick - b.timing.range.startTick);
  return narrationLines(view).map((line) => {
    const { startTick, endTick } = line.timing.range;
    const links = visuals.flatMap(({ kind, clip, label, timing }) => {
      if (kind === 'main' && timing.range.startTick < endTick && timing.range.endTick > startTick)
        return [{ clip, label, timing, word: '' }];
      const anchor = clip.anchor;
      if (kind !== 'overlay' || anchor?.targetClipId !== line.clip.id || unresolved.has(clip.id))
        return [];
      // 宿主先解析具名节点；同 ID 的词不能被误认为该叠加层的挂靠目标。
      if (line.clip.cues.some((cue) => cue.id === anchor.cueId)) return [];
      const word = line.payload.words.find((w) => w.id === anchor.cueId);
      return word ? [{ clip, label, timing, word: word.text }] : [];
    });
    return { ...line, links };
  });
}

/** 保留未标时的字词和标点；重复词依次匹配。对齐稿与原文不同时，另示当前口播词。 */
function SpokenText({
  text,
  words,
  localTick,
}: {
  text: string;
  words: readonly NarrationWord[];
  localTick: number;
}) {
  if (localTick < 0) return text;
  const current = words.findIndex(
    (word) => word.startTick <= localTick && localTick < word.endTick,
  );
  const word = words[current];
  if (!word) return text;
  let cursor = 0;
  for (const previous of words.slice(0, current)) {
    const offset = text.indexOf(previous.text, cursor);
    if (offset !== -1) cursor = offset + previous.text.length;
  }
  const offset = text.indexOf(word.text, cursor);
  if (offset === -1)
    return (
      <>
        {text}
        <small className={s.alternateWord}>
          当前词 <mark>{word.text}</mark>
        </small>
      </>
    );
  return (
    <>
      {text.slice(0, offset)}
      <mark>{word.text}</mark>
      {text.slice(offset + word.text.length)}
    </>
  );
}

/** 字幕面板统一管理纯文字字幕与可选配音，关联画面均跳到宿主解析的实际入帧。 */
export function ScriptTab({
  view,
  clip: selectedClip,
  tick,
  select,
  send,
  speechProfiles = [],
  activeSpeechProfileId,
  drawerVisible = true,
  tasks: { progress, generate },
}: ResourcePanelProps & { tasks: ReturnType<typeof useNarrationTasks>; drawerVisible?: boolean }) {
  const lines = useMemo(() => scriptLines(view), [view]);
  const mediaAudio = useMemo(() => {
    const timing = new Map(view.timeline.clips.map((item) => [item.clipId, item]));
    return view.work.tracks.flatMap(({ clips }) =>
      clips.flatMap((clip) => {
        const take = activeTake(clip)?.payload;
        const time = timing.get(clip.id);
        return take?.kind === 'media' && take.stream === 'audio' && time ? [{ clip, time }] : [];
      }),
    );
  }, [view.timeline, view.work.tracks]);
  const voice = insertionTrack('narration', view.work.tracks);
  const editable = view.status === 'base';
  const [options, setOptions] = useState<NarrationOptions>({ retimeStrategy: 'ripple' });
  const [dictionaryOpen, setDictionaryOpen] = useState(false);
  const selectedVoice = lines.find(({ clip }) => clip.id === selectedClip?.id)?.clip;
  const selectableProfiles = speechProfiles.filter(
    (profile) => profile.enabled && profile.configured,
  );
  const explicitProfile = selectableProfiles.find((profile) => profile.id === options.profileId);
  const defaultProfile = selectableProfiles.find((profile) => profile.id === activeSpeechProfileId);
  const activeProfile = explicitProfile ?? defaultProfile;
  const mcpSpeed = activeProfile?.driver === 'mcp_speech';
  const speed = options.speed ?? activeProfile?.speed ?? 1;
  const speedLabel = speed.toFixed(2).replace(/0$/, '') + '×';
  const subtitleStyle = view.work.visualTheme.subtitleStyle ?? 'bar';
  const styleLabel = SUBTITLE_STYLES.find(({ value }) => value === subtitleStyle)?.label;
  const profileLabel = activeProfile?.name ?? '默认配置';
  const dictionaryRules = view.work.pronunciationDict ?? [];
  const generateFor = (ids: string[]) => {
    const { profileId, speed, ...parameters } = options;
    return generate(ids, {
      ...parameters,
      ...(explicitProfile && { profileId }),
      ...(!mcpSpeed && speed !== undefined && { speed }),
    });
  };

  const onDictionaryShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !editable ||
      !drawerVisible ||
      progress ||
      dictionaryOpen ||
      event.key.toLowerCase() !== 'n' ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      isShortcutReserved(event)
    )
      return;
    event.preventDefault();
    setDictionaryOpen(true);
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onDictionaryShortcut(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const [editing, setEditing] = useState<{ clipId: string; takeId: string }>();
  const pending = lines.filter(
    ({ clip, payload }) => !clip.locks.locked && payload.text.trim() && !payload.assetId,
  );
  const busy = Boolean(progress);
  const canExport = editable && !busy && lines.some((line) => line.payload.text.trim());
  const canPace = editable && !busy && pending.length > 0;
  const align = (clipId: string) =>
    void send({ type: 'align_voice_asr', clipId, detectSilences: true });
  const insertSubtitle = () =>
    voice &&
    void insertClipNonOverlapping(
      view,
      send,
      'voice',
      tick,
      4 * TICKS_PER_SECOND,
      (resolvedStart) => buildElementClip('narration', resolvedStart, crypto.randomUUID()),
      voice.id,
    );
  return (
    <>
      <div className={s.toolbar} role="group" aria-label="字幕快捷操作">
        <Button
          size="xs"
          variant="primary"
          title="在播放头插入纯文字字幕（可不配音）"
          disabled={!editable || !voice}
          onClick={insertSubtitle}
        >
          新建字幕
        </Button>
        <Button
          size="xs"
          variant="subtle"
          title="为尚未配音的字幕逐句生成语音"
          disabled={!editable || busy || !pending.length}
          onClick={() => void generateFor(pending.map((line) => line.clip.id))}
        >
          {progress && progress.total > 1
            ? '配音中 ' + progress.index + '/' + progress.total
            : '全部配音'}
        </Button>
        <VoiceRecorderButton
          send={send}
          tick={tick}
          selectedVoiceClipId={selectedVoice?.id}
          disabled={!editable || !drawerVisible}
          startBlocked={
            busy || Boolean(selectedVoice?.locks.locked || selectedVoice?.locks.elementIds.length)
          }
        />
      </div>
      <div className={s.settings}>
        <Disclosure
          title={
            <span className={s.settingsHeader}>
              <span className={s.settingsTitle}>配音与字幕设置</span>
              <span className={s.settingsSummary}>
                <span title={profileLabel}>{profileLabel}</span>
                <span>{mcpSpeed ? 'MCP 语速' : speedLabel}</span>
                <span>{styleLabel}</span>
                <span>词典 {dictionaryRules.length} 条</span>
              </span>
            </span>
          }
        >
          <div className={s.settingsBody}>
            <section aria-label="配音参数" className={s.settingsGroup}>
              <h4>配音参数</h4>
              <div className={s.audioSelects}>
                <Select
                  aria-label="语音配置档"
                  value={explicitProfile?.id ?? ''}
                  disabled={!editable || busy}
                  options={[
                    {
                      value: '',
                      label: defaultProfile ? '默认配置 · ' + defaultProfile.name : '默认配置',
                    },
                    ...selectableProfiles.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                  onChange={(value) =>
                    setOptions((previous) => ({ ...previous, profileId: value || undefined }))
                  }
                />
                <Select
                  aria-label="旁白变长排时策略"
                  options={RETIME_OPTIONS}
                  value={options.retimeStrategy ?? 'ripple'}
                  disabled={!editable || busy}
                  onChange={(value) => {
                    const strategy = NarrationRetimeStrategySchema.safeParse(value);
                    if (strategy.success)
                      setOptions((previous) => ({ ...previous, retimeStrategy: strategy.data }));
                  }}
                />
              </div>
              {mcpSpeed ? (
                <span>语速由本地 MCP 服务决定</span>
              ) : (
                <div className={s.speedField}>
                  <span>语速</span>
                  <Slider
                    aria-label="配音语速"
                    min={0.5}
                    max={2}
                    step={0.05}
                    value={speed}
                    disabled={!editable || busy}
                    onChange={(speed) => setOptions((previous) => ({ ...previous, speed }))}
                  />
                  <span>{speedLabel}</span>
                </div>
              )}
              <div className={s.actions}>
                <Switch
                  aria-label="保留上一版候选"
                  checked={options.keepPreviousTake ?? false}
                  disabled={!editable || busy}
                  onChange={(keepPreviousTake) =>
                    setOptions((previous) => ({ ...previous, keepPreviousTake }))
                  }
                />
                <span>保留上一版候选</span>
              </div>
              <Button
                className={s.settingsButton}
                size="xs"
                variant="subtle"
                aria-keyshortcuts="N"
                disabled={!editable || busy}
                onClick={() => setDictionaryOpen(true)}
              >
                读音词典 (N)
              </Button>
            </section>
            <section aria-label="字幕样式与工具" className={s.settingsGroup}>
              <h4>字幕样式与工具</h4>
              <Select
                aria-label="成片字幕风格"
                options={SUBTITLE_STYLES}
                value={subtitleStyle}
                disabled={!editable}
                onChange={(value) => {
                  const style = WorkSubtitleStyleSchema.safeParse(value);
                  if (!style.success || !editable) return;
                  void send(
                    command({
                      type: 'set_visual_theme',
                      visualTheme: { ...view.work.visualTheme, subtitleStyle: style.data },
                    }),
                  );
                }}
              />
              <Button
                className={s.settingsButton}
                size="xs"
                variant="subtle"
                disabled={!canPace}
                onClick={() => void send({ type: 'apply_silent_pacing' })}
              >
                静音自动排时
              </Button>
              <form
                aria-label="字幕导出"
                className={s.actions}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!canExport) return;
                  const bilingual = new FormData(event.currentTarget).has('bilingual');
                  void send({ type: 'export_subtitles', format: 'srt', bilingual });
                }}
              >
                <Checkbox name="bilingual" value="yes" label="双语导出" disabled={!canExport} />
                <Button
                  size="xs"
                  variant="subtle"
                  type="submit"
                  disabled={!canExport}
                  title="导出到作品目录 (.srt)"
                >
                  导出字幕
                </Button>
              </form>
            </section>
          </div>
        </Disclosure>
      </div>
      {dictionaryOpen && editable && (
        <PronunciationDialog
          rules={dictionaryRules}
          send={send}
          close={() => setDictionaryOpen(false)}
        />
      )}
      {mediaAudio.map(({ clip, time }) => (
        <article key={clip.id} className={s.line}>
          <Button className={s.sentence} onClick={() => select(clip.id, time.startFrame)}>
            <span className={s.stamp}>{timecode(time.range.startTick)}</span>
            <span>{clip.title || '导入音频'}</span>
          </Button>
          <div className={s.actions}>
            <Button
              size="xs"
              disabled={!editable || busy || clip.locks.locked || clip.locks.elementIds.length > 0}
              onClick={() => align(clip.id)}
            >
              识别对齐
            </Button>
          </div>
        </article>
      ))}
      {!lines.length && <p className={s.empty}>暂无字幕，可在播放头新建字幕。</p>}
      {lines.map(({ clip, payload, timing, links }) => {
        const current = timing.range.startTick <= tick && tick < timing.range.endTick;
        return (
          <article key={clip.id} className={s.line} aria-current={current ? 'time' : undefined}>
            <Button
              className={s.sentence}
              title={clip.title || clip.id}
              onClick={() => select(clip.id, timing.startFrame)}
            >
              <span className={s.stamp}>{timecode(timing.range.startTick)}</span>
              <span>
                <SpokenText
                  text={payload.text}
                  words={payload.words}
                  localTick={current ? tick - timing.range.startTick : -1}
                />
              </span>
              {payload.secondaryText && (
                <span className={s.secondary}>{payload.secondaryText}</span>
              )}
            </Button>
            <div className={s.actions}>
              {payload.assetId ? <Badge tone="success">已配音</Badge> : <Badge>纯字幕</Badge>}
              <Button
                size="xs"
                disabled={!editable || clip.locks.locked || busy || !payload.text.trim()}
                onClick={() => void generateFor([clip.id])}
              >
                {progress?.id === clip.id ? '配音中…' : payload.assetId ? '重配' : '生成配音'}
              </Button>
              {payload.assetId && (
                <>
                  <Button
                    size="xs"
                    disabled={
                      !editable || busy || clip.locks.locked || clip.locks.elementIds.length > 0
                    }
                    onClick={() => align(clip.id)}
                  >
                    识别对齐
                  </Button>
                  <Button
                    size="xs"
                    title="移除当前句音频，保留文字字幕与词锚"
                    disabled={!editable || clip.locks.locked || busy}
                    onClick={() =>
                      void send(
                        command({
                          type: 'edit_take',
                          clipId: clip.id,
                          takeId: clip.activeTakeId,
                          text: payload.text,
                          clearAudio: true,
                        }),
                      )
                    }
                  >
                    仅留字幕
                  </Button>
                </>
              )}
              <Button
                size="xs"
                disabled={!editable || clip.locks.locked || busy}
                onClick={() => setEditing({ clipId: clip.id, takeId: clip.activeTakeId })}
              >
                改词
              </Button>
            </div>
            {editable && editing?.clipId === clip.id && editing.takeId === clip.activeTakeId && (
              <NarrationEditor
                key={clip.activeTakeId}
                clip={clip}
                payload={payload}
                send={send}
                close={() => setEditing(undefined)}
                disabled={busy || clip.locks.locked}
              />
            )}
            {links.length > 0 && (
              <div className={s.links}>
                {links.map(({ clip: visual, label, timing: visualTime, word }) => (
                  <Button
                    key={visual.id}
                    title={visual.title || visual.id}
                    onClick={() => select(visual.id, visualTime.startFrame)}
                  >
                    <Badge tone={word ? 'accent' : 'default'}>
                      {word && (
                        <>
                          <Icon icon={AnchorIcon} size={11} />
                          {word} ·{' '}
                        </>
                      )}
                      {label}
                    </Badge>
                  </Button>
                ))}
              </div>
            )}
          </article>
        );
      })}
      {view.timeline.unresolved.length > 0 && (
        <div className={ui.warning + ' ' + s.unresolved}>
          <strong>语义锚点失联</strong>
          {view.timeline.unresolved.map((u) => (
            <p key={u.clipId}>
              {u.clipId} → {u.targetClipId} / {u.cueId}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

export { ScriptTab as SubtitlesTab };
