import { useContext, useEffect, useMemo, useState } from 'react';
import {
  BGM_PRESET_CATALOG,
  COLOR_GRADE_PRESETS,
  TICKS_PER_SECOND,
  type AssetRecord,
  type DesktopBridgeApi,
  type VlogMontagePreview,
} from '@linetest/contracts';
import { timecode } from '../../shared/model';
import { VlogMontagePreviewContext } from '../../shared/state';
import { Button, FieldLabel, Select, Switch, TextField } from '../../shared/ui';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './VlogMontageEditor.module.css';

type Options = Parameters<NonNullable<DesktopBridgeApi['previewVlogMontage']>>[0];
const paces = [
  { value: 'coastal_vlog', label: '海风踩点' },
  { value: 'relaxed', label: '舒缓治愈' },
  { value: 'highlight_fast', label: '高燃快剪' },
] as const;
const transitions = [
  { value: 'smooth', label: '海岸电影感' },
  { value: 'cinema', label: '文艺胶片' },
  { value: 'clean', label: '干脆硬切' },
] as const;
const grades = [
  ...COLOR_GRADE_PRESETS.map(({ id, label }) => ({ value: id, label })),
  { value: 'none', label: '不调色' },
];
const presets = BGM_PRESET_CATALOG.filter((preset) => !preset.ambience);
const maxClips = 40;
const fileName = (asset: AssetRecord) => asset.location.path.split(/[\\/]/).at(-1) || asset.id;
const decorations = [
  { value: 'none', label: '无装饰' },
  { value: 'locationStamp', label: '地点标' },
  { value: 'polaroidNote', label: '拍立得便签' },
  { value: 'chapterCard', label: '章节卡' },
  { value: 'cameraRec', label: '取景框' },
] as const;
type Decoration = (typeof decorations)[number]['value'];
type Shot = { id: string; selected: boolean; decoration: Decoration; text: string };
type ShotPatch = Partial<Omit<Shot, 'id'>>;
const shot = (id: string, selected: boolean): Shot => ({
  id,
  selected,
  decoration: 'none',
  text: '',
});

function clipOptions(row: Shot, index: number): Options['clips'][number] {
  const assetId = row.id;
  const title = row.text.trim();
  if (row.decoration === 'cameraRec') return { assetId, cameraRec: {} };
  if (title) {
    if (row.decoration === 'locationStamp') return { assetId, locationStamp: { location: title } };
    if (row.decoration === 'polaroidNote') return { assetId, polaroidNote: { title } };
    if (row.decoration === 'chapterCard')
      return {
        assetId,
        chapterCard: { chapter: 'PART ' + String(index + 1).padStart(2, '0'), title },
      };
  }
  return { assetId };
}

const defaultStyle = {
  pace: 'coastal_vlog',
  grade: 'coastal_film',
  transition: 'smooth',
  music: 'coastal_breeze',
  ocean: true,
  motion: true,
  bars: true,
  title: '盛夏海岸线',
  subtitle: 'SUMMER BY THE SEA',
  caption: '',
  filmStock: 'KODAK 5207 · 24FPS',
  transitionSfx: true,
  date: '2026.07.18',
};

/** 只保留创作者的镜头顺序与选项，时长、节拍与转场统计由宿主计算。 */
export function VlogMontageEditor({
  view,
  send,
  assetAnalysis,
  onApplied,
}: Pick<ResourcePanelProps, 'view' | 'send' | 'assetAnalysis'> & { onApplied: () => void }) {
  const videos = new Map(view.work.assets.filter((a) => a.kind === 'video').map((a) => [a.id, a]));
  const [shots, setShots] = useState(() => Array.from(videos.keys(), (id, i) => shot(id, i < 12)));
  const known = new Set(shots.map((row) => row.id));
  const added = Array.from(videos.keys()).filter((id) => !known.has(id));
  if (added.length || shots.some((row) => !videos.has(row.id))) {
    setShots([...shots.filter((row) => videos.has(row.id)), ...added.map((id) => shot(id, false))]);
  }
  const [style, setStyle] = useState(defaultStyle);
  function change<K extends keyof typeof style>(key: K, value: (typeof style)[K]) {
    setStyle((old) => ({ ...old, [key]: value }));
  }
  const audio = view.work.assets.filter(
    (a) =>
      a.kind === 'audio' &&
      (a.location.kind === 'external' ||
        !/^assets\/(?:tts-|bgm-|sfx-|generated\/audio-package-)/u.test(a.location.path)),
  );
  if (style.music.startsWith('asset:') && !audio.some((a) => 'asset:' + a.id === style.music))
    change('music', 'none');
  const options = useMemo<Options>(
    () => ({
      clips: shots.filter((r) => r.selected).map(clipOptions),
      pace: paces.find((p) => p.value === style.pace)?.value ?? 'coastal_vlog',
      colorGrade: COLOR_GRADE_PRESETS.find((p) => p.id === style.grade)?.id ?? null,
      transitionStyle: transitions.find((t) => t.value === style.transition)?.value ?? 'smooth',
      ...(style.music.startsWith('asset:')
        ? { bgmAssetId: style.music.slice(6) }
        : { bgmPresetId: presets.find((p) => p.id === style.music)?.id ?? null }),
      gentleMotion: style.motion,
      includeOceanAmbience: style.ocean,
      includeTransitionSfx: style.transitionSfx,
      ...(style.title.trim() && {
        openingTitle: {
          title: style.title.trim(),
          ...(style.subtitle.trim() && { subtitle: style.subtitle.trim() }),
        },
      }),
      ...(style.bars && {
        letterbox: {
          ...(style.filmStock.trim() && { filmStock: style.filmStock.trim() }),
          ...(style.caption.trim() && { caption: style.caption.trim() }),
          ...(style.date.trim() && { dateStamp: style.date.trim() }),
        },
      }),
    }),
    [shots, style],
  );
  // 相同作品投影会跨广播复用；素材分析单独推送，就绪时也需重算取景和拍点。
  const analysisStates = [...options.clips.map((clip) => clip.assetId), options.bgmAssetId ?? '']
    .map((id) => assetAnalysis?.[id]?.status ?? '')
    .join(',');
  const current = useMontagePreview(options, view.work, analysisStates);
  const [applying, setApplying] = useState(false);
  const preview = current?.preview;
  const count = options.clips.length;
  const disabled = applying || view.status !== 'base' || !count || !preview;
  async function apply() {
    if (disabled) return;
    setApplying(true);
    try {
      if (await send({ type: 'apply_vlog_montage', ...options })) onApplied();
    } finally {
      setApplying(false);
    }
  }
  function move(index: number, offset: number) {
    const next = shots.slice();
    const other = next[index + offset],
      row = next[index];
    if (!other || !row) return;
    next[index] = other;
    next[index + offset] = row;
    setShots(next);
  }
  function updateShot(id: string, patch: ShotPatch) {
    setShots((old) => old.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }
  const music = [
    ...presets.map((p) => ({ value: p.id, label: p.label })),
    ...audio.map((a) => ({ value: 'asset:' + a.id, label: fileName(a) })),
    { value: 'none', label: '关闭底乐' },
  ];
  return (
    <section className={s.editor} aria-label="Vlog 快剪">
      <StyleControls style={style} change={change} music={music} />
      <div className={s.summary} aria-live="polite">
        {preview ? (
          <>
            <strong>
              已选 {preview.clipCount} 镜 · 预计{' '}
              {(preview.totalDurationTicks / TICKS_PER_SECOND).toFixed(1)}s
            </strong>
            <span>
              {preview.beatSynced && preview.bpm ? preview.bpm + ' BPM 踩点' : '无拍速信息'} · 转场{' '}
              {preview.transitionCount} · 包装 {preview.overlayCount}
            </span>
          </>
        ) : (
          (current?.error ?? (!count ? '请选择镜头' : '正在计算踩点预览…'))
        )}
      </div>
      <Button variant="primary" disabled={disabled} onClick={() => void apply()}>
        {applying ? '正在生成粗剪…' : '生成 Vlog 粗剪'}
      </Button>
      <div className={s.actions}>
        <strong>
          已选 {count} / {shots.length} 镜
        </strong>
        <Button
          size="xs"
          onClick={() => setShots(shots.map((r, i) => ({ ...r, selected: i < maxClips })))}
        >
          {shots.length > maxClips ? '选前 40 镜' : '全选'}
        </Button>
        <Button size="xs" onClick={() => setShots(shots.map((r) => ({ ...r, selected: false })))}>
          清空
        </Button>
      </div>
      <ShotList {...{ shots, videos, count, move, updateShot }} />
    </section>
  );
}

function StyleControls({
  style,
  change,
  music,
}: {
  style: typeof defaultStyle;
  change: <K extends keyof typeof defaultStyle>(key: K, value: (typeof defaultStyle)[K]) => void;
  music: { value: string; label: string }[];
}) {
  return (
    <>
      <div className={s.fields}>
        {(
          [
            ['pace', '节奏', paces],
            ['grade', '电影调色', grades],
            ['transition', '转场风格', transitions],
            ['music', '底乐', music],
          ] as const
        ).map(([key, label, choices]) => (
          <FieldLabel key={key}>
            {label}
            <Select
              aria-label={label}
              options={choices}
              value={style[key]}
              onChange={(v) => change(key, v)}
            />
          </FieldLabel>
        ))}
      </div>
      <div className={s.switches}>
        {(
          [
            ['ocean', '海浪潮汐氛围'],
            ['transitionSfx', '转场微音效'],
            ['motion', '空镜柔和慢推'],
            ['bars', '宽银幕电影黑边'],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <Switch aria-label={label} checked={style[key]} onChange={(v) => change(key, v)} />
          </label>
        ))}
      </div>
      <div className={s.fields}>
        {(
          [
            ['title', '开场片名', 18],
            ['subtitle', '副标', 36],
            ['caption', '底部心情短句', 32],
            ['filmStock', '胶片角标', 24],
            ['date', '日期码', 18],
          ] as const
        ).map(([key, label, max]) =>
          (key === 'caption' || key === 'date' || key === 'filmStock') && !style.bars ? null : (
            <FieldLabel key={key}>
              {label}
              <TextField
                maxLength={max}
                value={style[key]}
                disabled={key === 'subtitle' && !style.title.trim()}
                onChange={(e) => change(key, e.target.value)}
              />
            </FieldLabel>
          ),
        )}
      </div>
    </>
  );
}

function ShotList({
  shots,
  videos,
  count,
  move,
  updateShot,
}: {
  shots: Shot[];
  videos: ReadonlyMap<string, AssetRecord>;
  count: number;
  move: (index: number, offset: number) => void;
  updateShot: (id: string, patch: ShotPatch) => void;
}) {
  return (
    <ol className={s.shots}>
      {shots.map((row, i) => {
        const asset = videos.get(row.id);
        if (!asset) return null;
        const name = fileName(asset);
        return (
          <li key={row.id}>
            <div className={s.actions}>
              <Button
                className={s.shot}
                size="xs"
                role="checkbox"
                aria-label={name}
                aria-checked={row.selected}
                disabled={!row.selected && count >= maxClips}
                onClick={() => updateShot(row.id, { selected: !row.selected })}
              >
                <span aria-hidden="true">{row.selected ? '☑' : '☐'}</span>
                <span title={name}>{name}</span>
              </Button>
              <Button
                size="xs"
                aria-label={'上移 ' + name}
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                ↑
              </Button>
              <Button
                size="xs"
                aria-label={'下移 ' + name}
                disabled={i === shots.length - 1}
                onClick={() => move(i, 1)}
              >
                ↓
              </Button>
            </div>
            <div className={s.stamp}>
              <time>{asset.durationTicks ? timecode(asset.durationTicks) : '时长待分析'}</time>
              <Select
                aria-label={name + ' 装饰'}
                options={decorations}
                value={row.decoration}
                onChange={(value) => {
                  const decoration = decorations.find((d) => d.value === value)?.value ?? 'none';
                  const limit = decoration === 'locationStamp' ? 20 : 16;
                  const title =
                    decoration === 'polaroidNote' || decoration === 'chapterCard'
                      ? name.replace(/\.[^.]+$/u, '')
                      : '';
                  updateShot(row.id, { decoration, text: (row.text || title).slice(0, limit) });
                }}
              />
            </div>
            {['locationStamp', 'polaroidNote', 'chapterCard'].includes(row.decoration) && (
              <TextField
                aria-label={name + ' 装饰文字'}
                placeholder={row.decoration === 'locationStamp' ? '地点名称' : '标题'}
                maxLength={row.decoration === 'locationStamp' ? 20 : 16}
                value={row.text}
                onChange={(e) => updateShot(row.id, { text: e.target.value })}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** 响应只属于发起请求时的选项和素材分析状态，作废的结果不能重新启用生成按钮。 */
function useMontagePreview(
  options: Options,
  work: ResourcePanelProps['view']['work'],
  analysisStates: string,
): { preview?: VlogMontagePreview; error?: string } | undefined {
  const read = useContext(VlogMontagePreviewContext);
  const [result, setResult] = useState<{
    options: Options;
    work: typeof work;
    analysisStates: string;
    preview?: VlogMontagePreview;
    error?: string;
  }>();
  useEffect(() => {
    if (!read || !options.clips.length) return;
    let active = true;
    void read(options).then(
      (preview) => {
        if (active) setResult({ options, work, analysisStates, preview });
      },
      (error: unknown) => {
        if (active)
          setResult({
            options,
            work,
            analysisStates,
            error: error instanceof Error ? error.message : '快剪预览失败',
          });
      },
    );
    return () => {
      active = false;
    };
  }, [options, work, analysisStates, read]);
  if (!read) return { error: '当前宿主未接通快剪预览' };
  return result?.options === options &&
    result.work === work &&
    result.analysisStates === analysisStates
    ? result
    : undefined;
}
