import { useMemo, useState } from 'react';
import { TICKS_PER_SECOND, type MediaPayload, type Transform } from '@linetest/contracts';
import {
  PRIMITIVE_KIND_LABELS,
  PrimitiveObjectForm,
  currentTransform,
} from '../../features/preview';
import {
  activeTake,
  command,
  setTransform,
  timecode,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model';
import {
  Badge,
  Button,
  Dialog,
  Disclosure,
  FieldLabel,
  Select,
  Slider,
  Switch,
  TextArea,
  TextField,
} from '../../shared/ui';
import s from './ClipConfigDialog.module.css';

interface ClipConfigDialogProps {
  clip: ClipView;
  view: WorkView;
  editable: boolean;
  send: Send;
  report: (error: unknown) => void;
  close: () => void;
}

const SPEED_OPTIONS = [
  { value: '0.5', label: '0.5×（慢放）' },
  { value: '0.75', label: '0.75×' },
  { value: '1', label: '1×（正常）' },
  { value: '1.25', label: '1.25×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×（快放）' },
];

const FIT_OPTIONS = [
  { value: 'contain', label: '完整居中（contain）' },
  { value: 'cover', label: '铺满裁切（cover）' },
  { value: 'blur_background', label: '模糊填边（blur）' },
];

const BLEND_OPTIONS = [
  { value: 'normal', label: '正常（normal）' },
  { value: 'screen', label: '滤色（screen）' },
  { value: 'multiply', label: '正片叠底（multiply）' },
  { value: 'overlay', label: '叠加（overlay）' },
];

function formatDuration(ticks: number): string {
  return (Math.max(0, ticks) / TICKS_PER_SECOND).toFixed(2) + 's';
}

function NarrationConfigSection({
  clip,
  payload,
  assetPath,
  disabled,
  send,
  onSaved,
}: {
  clip: ClipView;
  payload: Extract<ClipView['takes'][number]['payload'], { kind: 'narration' }>;
  assetPath: string | undefined;
  disabled: boolean;
  send: Send;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState(payload.text);
  const [secondaryDraft, setSecondaryDraft] = useState(payload.secondaryText ?? '');
  const [saving, setSaving] = useState(false);

  const text = draft.trim();
  const secondaryText = secondaryDraft.trim();
  const changedText = text !== payload.text.trim();
  const changedSecondary = secondaryText !== (payload.secondaryText ?? '').trim();
  const canSave = !disabled && !saving && Boolean(text) && (changedText || changedSecondary);

  async function handleSave() {
    if (!canSave) return;
    setSaving(true);
    try {
      const ok = await send(
        command({
          type: 'edit_take',
          clipId: clip.id,
          takeId: clip.activeTakeId,
          text,
          ...(changedSecondary && { secondaryText }),
        }),
      );
      if (ok) onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className={s.section}
      aria-label="旁白与字幕配置"
      onSubmit={(e) => {
        e.preventDefault();
        void handleSave();
      }}
    >
      <div className={s.sectionHead}>
        <h3>旁白与字幕</h3>
        {payload.assetId ? (
          <span className={s.hint}>
            已关联配音{assetPath ? ` · ${assetPath}` : ''} · {payload.words.length} 词
          </span>
        ) : (
          <span className={s.hint}>纯文字字幕（未配音）</span>
        )}
      </div>
      <FieldLabel>
        主字幕
        <TextArea
          aria-label="主字幕文本"
          rows={3}
          disabled={disabled || saving}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <small>支持使用 **关键词** 标记影院字幕高亮；修改主字幕后会清除旧配音等待重配。</small>
      </FieldLabel>
      <FieldLabel>
        双语副文（可选）
        <TextArea
          aria-label="双语副文"
          rows={2}
          placeholder="留空不显示副字幕"
          disabled={disabled || saving}
          value={secondaryDraft}
          onChange={(e) => setSecondaryDraft(e.target.value)}
        />
      </FieldLabel>
      <div className={s.footerActions}>
        <Button type="submit" variant="primary" disabled={!canSave}>
          {saving ? '保存中…' : '保存字幕配置'}
        </Button>
      </div>
    </form>
  );
}

function TransformConfigSection({
  clip,
  aspectRatio,
  disabled,
  send,
  onSaved,
}: {
  clip: ClipView;
  aspectRatio: WorkView['work']['aspectRatio'];
  disabled: boolean;
  send: Send;
  onSaved: (message: string) => void;
}) {
  const initial = useMemo(() => currentTransform(clip, aspectRatio), [clip, aspectRatio]);
  const [fit, setFit] = useState<Transform['fit']>(initial.fit);
  const [blendMode, setBlendMode] = useState<Transform['blendMode']>(initial.blendMode);
  const [opacityPct, setOpacityPct] = useState<number>(Math.round(initial.opacity * 100));
  const [rotation, setRotation] = useState<number>(Math.round(initial.rotationDegrees));
  const [saving, setSaving] = useState(false);

  async function apply(next: Transform, message: string) {
    setSaving(true);
    try {
      const ok = await send(setTransform(clip.id, aspectRatio, next));
      if (ok) onSaved(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={s.section}>
      <div className={s.sectionHead}>
        <h3>画面构图（{aspectRatio}）</h3>
        <Button
          size="xs"
          variant="subtle"
          disabled={disabled || saving}
          onClick={() => {
            setFit('contain');
            setBlendMode('normal');
            setOpacityPct(100);
            setRotation(0);
            void apply(
              {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
                rotationDegrees: 0,
                opacity: 1,
                blendMode: 'normal',
                fit: 'contain',
              },
              '已重置当前画幅构图',
            );
          }}
        >
          重置构图
        </Button>
      </div>
      <div className={s.twoCol}>
        <FieldLabel>
          填充方式
          <Select
            aria-label="填充方式"
            disabled={disabled || saving}
            value={fit}
            options={FIT_OPTIONS}
            onChange={(value) => setFit(value as Transform['fit'])}
          />
        </FieldLabel>
        <FieldLabel>
          混合模式
          <Select
            aria-label="混合模式"
            disabled={disabled || saving}
            value={blendMode}
            options={BLEND_OPTIONS}
            onChange={(value) => setBlendMode(value as Transform['blendMode'])}
          />
        </FieldLabel>
      </div>
      <div className={s.sliderRow}>
        <div className={s.sliderLabel}>
          <span>不透明度</span>
          <span className={s.mono}>{opacityPct}%</span>
        </div>
        <Slider
          aria-label="不透明度"
          min={0}
          max={100}
          step={1}
          disabled={disabled || saving}
          value={opacityPct}
          onChange={setOpacityPct}
        />
      </div>
      <div className={s.sliderRow}>
        <div className={s.sliderLabel}>
          <span>旋转角度</span>
          <span className={s.mono}>{rotation}°</span>
        </div>
        <Slider
          aria-label="旋转角度"
          min={-180}
          max={180}
          step={1}
          disabled={disabled || saving}
          value={rotation}
          onChange={setRotation}
        />
      </div>
      <div className={s.footerActions}>
        <Button
          variant="primary"
          disabled={disabled || saving}
          onClick={() =>
            void apply(
              {
                ...initial,
                fit,
                blendMode,
                opacity: Math.max(0, Math.min(1, opacityPct / 100)),
                rotationDegrees: rotation,
              },
              '已应用画面构图设置',
            )
          }
        >
          {saving ? '应用中…' : '应用画面参数'}
        </Button>
      </div>
    </div>
  );
}

function MediaConfigSection({
  clip,
  payload,
  assetInfo,
  aspectRatio,
  disabled,
  send,
  onSaved,
}: {
  clip: ClipView;
  payload: MediaPayload;
  assetInfo: WorkView['work']['assets'][number] | undefined;
  aspectRatio: WorkView['work']['aspectRatio'];
  disabled: boolean;
  send: Send;
  onSaved: (message: string) => void;
}) {
  const initialPlayback = payload.playback;
  const isVisual = payload.stream === 'visual';
  const [mode, setMode] = useState<'play' | 'freeze'>(
    initialPlayback?.mode === 'freeze' && isVisual ? 'freeze' : 'play',
  );
  const initialSpeed = initialPlayback?.mode === 'play' ? String(initialPlayback.speed) : '1';
  const [speed, setSpeed] = useState<string>(initialSpeed);
  const [loop, setLoop] = useState<boolean>(
    initialPlayback?.mode === 'play' ? initialPlayback.loop : false,
  );
  const [reverse, setReverse] = useState<boolean>(
    initialPlayback?.mode === 'play' ? initialPlayback.reverse : false,
  );
  const [freezeFrame, setFreezeFrame] = useState<string>(
    initialPlayback?.mode === 'freeze' ? String(initialPlayback.sourceFrame) : '0',
  );
  const [saving, setSaving] = useState(false);

  const speedOptions = useMemo(() => {
    if (SPEED_OPTIONS.some((o) => o.value === speed)) return SPEED_OPTIONS;
    return [...SPEED_OPTIONS, { value: speed, label: `${speed}×（当前）` }];
  }, [speed]);

  async function savePlayback(nextPlayback: MediaPayload['playback'], message: string) {
    setSaving(true);
    try {
      const ok = await send(
        command({
          type: 'set_media_playback',
          clipId: clip.id,
          takeId: clip.activeTakeId,
          playback: nextPlayback,
        }),
      );
      if (ok) onSaved(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className={s.section}>
        <div className={s.sectionHead}>
          <h3>播放设置</h3>
          {payload.playback && (
            <Button
              size="xs"
              variant="subtle"
              disabled={disabled || saving}
              onClick={() => {
                setMode('play');
                setSpeed('1');
                setLoop(false);
                setReverse(false);
                void savePlayback(undefined, '已恢复默认播放方式');
              }}
            >
              恢复默认
            </Button>
          )}
        </div>
        {assetInfo && (
          <div className={s.assetBar}>
            <span className={s.mono}>{assetInfo.location.path}</span>
            {assetInfo.durationTicks !== undefined && (
              <span>源长 {formatDuration(assetInfo.durationTicks)}</span>
            )}
          </div>
        )}
        <div className={isVisual ? s.twoCol : undefined}>
          {isVisual && (
            <FieldLabel>
              播放模式
              <Select
                aria-label="播放模式"
                disabled={disabled || saving}
                value={mode}
                options={[
                  { value: 'play', label: '正常播放' },
                  { value: 'freeze', label: '帧定格' },
                ]}
                onChange={(value) => setMode(value === 'freeze' ? 'freeze' : 'play')}
              />
            </FieldLabel>
          )}
          {mode === 'play' ? (
            <FieldLabel>
              播放倍速
              <Select
                aria-label="播放倍速"
                disabled={disabled || saving}
                value={speed}
                options={speedOptions}
                onChange={setSpeed}
              />
            </FieldLabel>
          ) : (
            <FieldLabel>
              定格源帧号
              <TextField
                aria-label="定格源帧号"
                disabled={disabled || saving}
                value={freezeFrame}
                onChange={(e) => setFreezeFrame(e.target.value)}
              />
            </FieldLabel>
          )}
        </div>
        {mode === 'play' && (
          <div className={s.switchList}>
            <div className={s.switchRow}>
              <div>
                <strong>循环播放</strong>
                <small>片段时长超过素材本身时自动无缝续播</small>
              </div>
              <Switch
                aria-label="循环播放"
                checked={loop}
                disabled={disabled || saving}
                onChange={setLoop}
              />
            </div>
            <div className={s.switchRow}>
              <div>
                <strong>倒放</strong>
                <small>从末尾反向播放当前媒体片段</small>
              </div>
              <Switch
                aria-label="倒放"
                checked={reverse}
                disabled={disabled || saving}
                onChange={setReverse}
              />
            </div>
          </div>
        )}
        <div className={s.footerActions}>
          <Button
            variant="primary"
            disabled={disabled || saving}
            onClick={() => {
              if (mode === 'freeze' && isVisual) {
                const parsedFrame = Math.max(0, Math.floor(Number(freezeFrame) || 0));
                void savePlayback(
                  { mode: 'freeze', sourceFrame: parsedFrame },
                  `已定格在第 ${parsedFrame} 帧`,
                );
                return;
              }
              const parsedSpeed = Number(speed);
              const validSpeed = Number.isFinite(parsedSpeed) && parsedSpeed > 0 ? parsedSpeed : 1;
              void savePlayback(
                { mode: 'play', speed: validSpeed, reverse, loop },
                '已保存媒体播放设置',
              );
            }}
          >
            {saving ? '保存中…' : '保存播放设置'}
          </Button>
        </div>
      </div>

      {isVisual && (
        <TransformConfigSection
          key={clip.id + '-' + aspectRatio}
          clip={clip}
          aspectRatio={aspectRatio}
          disabled={disabled}
          send={send}
          onSaved={onSaved}
        />
      )}
    </>
  );
}

/**
 * 双击非代码片段（旁白、媒体/音频、内置组件）后弹出的可视化配置窗：
 * 按片段负载类型提供直观的表单控件，并将原始 JSON 折叠在底部高级区域。
 */
export function ClipConfigDialog({
  clip,
  view,
  editable,
  send,
  report,
  close,
}: ClipConfigDialogProps) {
  const take = activeTake(clip);
  const payload = take?.payload;
  const readOnly = !editable || clip.locks.locked;
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const timing = view.timeline.clips.find((item) => item.clipId === clip.id);
  const range = timing?.range ?? clip.range;
  const durationTicks = Math.max(0, range.endTick - range.startTick);

  const assetInfo = useMemo(() => {
    if (!payload) return undefined;
    const assetId =
      payload.kind === 'media'
        ? payload.assetId
        : payload.kind === 'narration'
          ? payload.assetId
          : undefined;
    return assetId ? view.work.assets.find((item) => item.id === assetId) : undefined;
  }, [payload, view.work.assets]);

  const primitiveObjects = payload?.kind === 'primitive_scene' ? payload.objects : [];
  const [selectedObjectId, setSelectedObjectId] = useState<string>(primitiveObjects[0]?.id ?? '');
  const activeObject =
    primitiveObjects.find((item) => item.id === selectedObjectId) ?? primitiveObjects[0];

  const rawJson = useMemo(
    () =>
      JSON.stringify(
        {
          id: clip.id,
          title: clip.title,
          range: clip.range,
          transform: clip.transform,
          activeTake: take,
          effects: clip.effects,
        },
        null,
        2,
      ),
    [clip, take],
  );

  const kindMeta =
    payload?.kind === 'narration'
      ? { titlePrefix: '旁白与字幕配置', badge: '旁白字幕' }
      : payload?.kind === 'media'
        ? payload.stream === 'audio'
          ? { titlePrefix: '音频配置', badge: '音频片段' }
          : { titlePrefix: '媒体配置', badge: '视频与图片' }
        : { titlePrefix: '组件配置', badge: '内置组件' };

  async function handleCopyJson() {
    try {
      await navigator.clipboard?.writeText(rawJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch (err) {
      report(err);
    }
  }

  return (
    <Dialog title={`${kindMeta.titlePrefix} · ${clip.title || clip.id}`} close={close} size="wide">
      <div className={s.summaryBar}>
        <div className={s.summaryMeta}>
          <Badge tone="accent">{kindMeta.badge}</Badge>
          <span className={s.timeRange}>
            {timecode(range.startTick)} – {timecode(range.endTick)} ·{' '}
            {formatDuration(durationTicks)}
          </span>
          {clip.locks.locked && <Badge tone="warning">已锁定</Badge>}
        </div>
        {clip.takes.length > 1 && (
          <div className={s.versionRow}>
            <span>版本</span>
            <Select
              aria-label="切换片段版本"
              value={clip.activeTakeId}
              disabled={readOnly}
              options={clip.takes.map((item, index) => ({
                value: item.id,
                label: `v${index + 1} · ${item.label}`,
              }))}
              onChange={(takeId) => {
                setNotice(null);
                void send(command({ type: 'switch_take', clipId: clip.id, takeId }));
              }}
            />
          </div>
        )}
      </div>

      {clip.locks.locked && (
        <div className={s.lockBanner}>当前片段已开启定稿锁定，解锁后可修改配置。</div>
      )}

      {notice && (
        <div className={s.notice} role="status">
          {notice}
        </div>
      )}

      {payload?.kind === 'narration' && (
        <NarrationConfigSection
          key={clip.id + '-' + clip.activeTakeId}
          clip={clip}
          payload={payload}
          assetPath={assetInfo?.location.path}
          disabled={readOnly}
          send={send}
          onSaved={() => close()}
        />
      )}

      {payload?.kind === 'media' && (
        <MediaConfigSection
          key={clip.id + '-' + clip.activeTakeId}
          clip={clip}
          payload={payload}
          assetInfo={assetInfo}
          aspectRatio={view.work.aspectRatio}
          disabled={readOnly}
          send={send}
          onSaved={(msg) => setNotice(msg)}
        />
      )}

      {payload?.kind === 'primitive_scene' && (
        <>
          <div className={s.section}>
            <div className={s.sectionHead}>
              <h3>组件内容</h3>
              {primitiveObjects.length > 1 && activeObject && (
                <Select
                  aria-label="选择组件对象"
                  value={activeObject.id}
                  options={primitiveObjects.map((obj, index) => ({
                    value: obj.id,
                    label: `${index + 1}. ${PRIMITIVE_KIND_LABELS[obj.kind]} (${obj.label || obj.id})`,
                  }))}
                  onChange={setSelectedObjectId}
                />
              )}
            </div>
            {activeObject ? (
              <PrimitiveObjectForm
                key={clip.id + '-' + clip.activeTakeId + '-' + activeObject.id}
                obj={activeObject}
                clip={clip}
                send={send}
                report={report}
                disabled={readOnly}
                submitLabel="保存组件配置"
                onSaved={() => setNotice('已保存组件配置')}
              />
            ) : (
              <p className={s.hint}>当前候选暂未包含可编辑的内置组件对象。</p>
            )}
          </div>
          <Disclosure title="画面构图与混合参数">
            <div className={s.disclosureBody}>
              <TransformConfigSection
                key={clip.id + '-' + view.work.aspectRatio}
                clip={clip}
                aspectRatio={view.work.aspectRatio}
                disabled={readOnly}
                send={send}
                onSaved={(msg) => setNotice(msg)}
              />
            </div>
          </Disclosure>
        </>
      )}

      <Disclosure title="高级 · 查看原始定义 (JSON)">
        <div className={s.jsonBox}>
          <div className={s.jsonToolbar}>
            <span className={s.hint}>只读结构化数据，供调试核对</span>
            <Button size="xs" variant="subtle" onClick={() => void handleCopyJson()}>
              {copied ? '已复制' : '复制 JSON'}
            </Button>
          </div>
          <pre className={s.jsonPre}>{rawJson}</pre>
        </div>
      </Disclosure>
    </Dialog>
  );
}
