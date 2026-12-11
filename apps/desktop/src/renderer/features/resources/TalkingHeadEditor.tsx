import { useContext, useEffect, useState } from 'react';
import {
  TICKS_PER_SECOND,
  type TalkingHeadPreview,
  type AssetUnderstandingDetail,
} from '@linetest/contracts';
import { timecode } from '../../shared/model';
import { TalkingHeadPreviewContext } from '../../shared/state';
import { Button, Switch } from '../../shared/ui';
import type { AssetEditProps } from './AssetTranscript';
import s from './AssetAnalysis.module.css';

const labels = { pause: '停顿', filler: '语气词', repeat: '重复', unselected: '已排除' };
type Lines = Extract<AssetUnderstandingDetail['transcript'], { status: 'done' }>['segments'];

/** 选择始终按原片顺序入轨。只用对应当前选句和开关的预览启用提交，迟到响应作废。 */
export function TalkingHeadEditor({
  asset,
  view,
  send,
  lines,
}: Omit<AssetEditProps, 'tick'> & { lines: Lines }) {
  const read = useContext(TalkingHeadPreviewContext);
  const [options, setOptions] = useState(() => ({
    selectedSegmentIndices: lines.map((_, i) => i),
    trimLongPauses: true,
    removeFillers: true,
    jumpCutPunchIn: true,
  }));
  const selected = options.selectedSegmentIndices;
  const [cinemaSubtitle, cinema] = useState(true);
  const [applying, setApplying] = useState(false);
  function select(indices: number[]) {
    setOptions((prev) => ({ ...prev, selectedSegmentIndices: indices }));
  }
  const [result, setResult] = useState<{
    options: typeof options;
    preview?: TalkingHeadPreview;
    error?: string;
  }>();
  useEffect(() => {
    if (!read) return;
    let active = true;
    void read(asset.id, options).then(
      (preview) => {
        if (active) setResult({ options, preview });
      },
      (error: unknown) => {
        if (active)
          setResult({ options, error: error instanceof Error ? error.message : '精剪预览失败' });
      },
    );
    return () => {
      active = false;
    };
  }, [read, asset.id, options]);
  const current = result?.options === options ? result : undefined;
  const preview = current?.preview;
  const disabled = view.status !== 'base' || !preview?.keptSegmentCount || applying;
  async function apply() {
    if (disabled) return;
    setApplying(true);
    try {
      await send({
        type: 'apply_talking_head_cut',
        assetId: asset.id,
        ...options,
        ...(cinemaSubtitle && { subtitleStyle: 'cinema' }),
      });
    } finally {
      setApplying(false);
    }
  }
  return (
    <section className={s.editor} aria-label="文字精剪">
      <div className={s.options}>
        {(
          [
            ['trimLongPauses', '去长气口'],
            ['removeFillers', '去语气词与重复'],
            ['jumpCutPunchIn', '跳剪轻推近'],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <Switch
              aria-label={label}
              checked={options[key]}
              onChange={(checked) => setOptions((prev) => ({ ...prev, [key]: checked }))}
            />
          </label>
        ))}
        <label>
          影院字幕
          <Switch aria-label="影院字幕" checked={cinemaSubtitle} onChange={cinema} />
        </label>
      </div>
      <div aria-live="polite" className={s.summary}>
        {preview ? (
          <>
            <strong>
              {timecode(preview.originalDurationTicks).slice(0, -2)} →{' '}
              {timecode(preview.editedDurationTicks).slice(0, -2)}
            </strong>
            <span>省去 {(preview.savedDurationTicks / TICKS_PER_SECOND).toFixed(1)} 秒</span>
            <p className={s.counts}>
              <span>停顿 {preview.removedPauseCount}</span>
              <span>语气词 {preview.removedFillerCount}</span>
              <span>重复 {preview.removedRepeatCount}</span>
              <span>推近 {preview.punchInCount}</span>
            </p>
            {!preview.wordLevelAvailable && selected.length > 0 && (
              <p>当前为句级转写，仅支持按句删减与句间气口裁剪</p>
            )}
          </>
        ) : (
          (current?.error ?? (read ? '正在计算精剪预览…' : '当前宿主未接通精剪预览'))
        )}
      </div>
      <Button variant="primary" disabled={disabled} onClick={() => void apply()}>
        {applying ? '正在生成粗剪…' : '生成口播粗剪'}
      </Button>
      <div className={s.selection}>
        <span>
          已选 {selected.length} / {lines.length} 句
        </span>
        <Button size="xs" onClick={() => select(lines.map((_, i) => i))}>
          全选
        </Button>
        <Button size="xs" onClick={() => select([])}>
          清空
        </Button>
      </div>
      <ul className={s.cutLines}>
        {lines.map((line, i) => {
          const checked = selected.includes(i);
          const tags = checked
            ? new Set(preview?.sentences[i]?.removedRanges.map((r) => labels[r.reason]))
            : ['已排除'];
          return (
            <li key={i} data-selected={checked}>
              <Button
                role="checkbox"
                aria-label={line.text}
                aria-checked={checked}
                onClick={() =>
                  select(
                    checked
                      ? selected.filter((n) => n !== i)
                      : [...selected, i].sort((a, b) => a - b),
                  )
                }
              >
                <span aria-hidden="true" className={s.checkmark}>
                  {checked ? '✓' : ''}
                </span>
                <span>
                  <time>{timecode(line.startTick)}</time>
                  {Array.from(tags, (tag) => (
                    <small key={tag}>{tag}</small>
                  ))}
                  <span className={s.lineText}>{line.text}</span>
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
