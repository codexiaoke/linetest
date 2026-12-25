import {
  FPS_PRESETS,
  type AspectRatio,
  type ExportPreflight,
  type RationalFps,
} from '@linetest/contracts';
import { viewport, type Send, type WorkView } from '../../../shared/model';
import { Button, Checkbox, FieldLabel, Select, Switch, TextField } from '../../../shared/ui';
import styles from '../ExportDialog.module.css';
import { ExportPreflightSummary } from './ExportPreflightSummary';

async function enqueueExports({
  data,
  fps,
  defaultFps,
  targetRatios,
  dualAspect,
  send,
}: {
  data: FormData;
  fps: readonly RationalFps[];
  defaultFps: RationalFps;
  targetRatios: readonly AspectRatio[];
  dualAspect: boolean;
  send: Send;
}): Promise<boolean> {
  const scale = Number(data.get('scale'));
  const rate = fps[Number(data.get('fps'))] ?? defaultFps;
  const outputPath = String(data.get('output') ?? '').trim();
  const normalizeLoudness = data.has('normalizeLoudness');
  for (const ratio of targetRatios) {
    const target = viewport(ratio);
    const accepted = await send({
      type: 'start_export',
      preset: {
        aspectRatio: target.aspectRatio,
        widthPx: target.widthPx * scale,
        heightPx: target.heightPx * scale,
        fps: rate,
        format: 'mp4',
        ...(data.has('compact') && { compact: true }),
        normalizeLoudness,
        ...(normalizeLoudness && { targetLufs: -16 }),
      },
      ...(!dualAspect && outputPath ? { outputPath } : {}),
    });
    if (!accepted) return false;
  }
  return true;
}

interface ExportSettingsProps {
  view: WorkView;
  targetRatios: readonly AspectRatio[];
  dualAspect: boolean;
  defaultNormalizeLoudness: boolean;
  preflight?: ExportPreflight | undefined;
  checking: boolean;
  checkError: string;
  fallbackIssues: ExportPreflight['issues'];
  submitting: boolean;
  blocked: boolean;
  hasFinishedExports: boolean;
  onDualAspectChange: (next: boolean) => void;
  onSubmittingChange: (next: boolean) => void;
  onSubmitted: () => void;
  send: Send;
  close: () => void;
}

/** 新建导出参数配置表单（分辨率、帧率、响度统一、横竖双版与自定义路径）。 */
export function ExportSettingsForm({
  view,
  targetRatios,
  dualAspect,
  defaultNormalizeLoudness,
  preflight,
  checking,
  checkError,
  fallbackIssues,
  submitting,
  blocked,
  hasFinishedExports,
  onDualAspectChange,
  onSubmittingChange,
  onSubmitted,
  send,
  close,
}: ExportSettingsProps) {
  const fps = [
    view.work.fps,
    ...FPS_PRESETS.filter(
      (f) => f.numerator !== view.work.fps.numerator || f.denominator !== view.work.fps.denominator,
    ),
  ];
  const v = viewport(view.work.aspectRatio);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting || blocked) return;
    onSubmittingChange(true);
    try {
      const ok = await enqueueExports({
        data: new FormData(e.currentTarget),
        fps,
        defaultFps: view.work.fps,
        targetRatios,
        dualAspect,
        send,
      });
      if (ok) onSubmitted();
    } finally {
      onSubmittingChange(false);
    }
  }

  return (
    <form aria-label="导出设置" className={styles.form} onSubmit={handleSubmit}>
      <ExportPreflightSummary
        preflight={preflight}
        checking={checking}
        checkError={checkError}
        fallbackIssues={fallbackIssues}
      />

      <div className={styles.paramGrid}>
        <FieldLabel>
          分辨率
          <Select
            aria-label="分辨率"
            name="scale"
            defaultValue="1"
            options={[1, 2].map((k) => ({
              value: String(k),
              label: dualAspect
                ? k === 1
                  ? '1080p（横竖双版）'
                  : '4K（横竖双版）'
                : v.widthPx * k + ' × ' + v.heightPx * k,
            }))}
          />
        </FieldLabel>
        <FieldLabel>
          帧率
          <Select
            aria-label="帧率"
            name="fps"
            defaultValue="0"
            options={fps.map((f, i) => ({
              value: String(i),
              label: f.numerator + (f.denominator !== 1 ? '/' + f.denominator : '') + ' fps',
            }))}
          />
        </FieldLabel>
      </div>

      <div className={styles.optionsCard}>
        <div className={styles.optionRow}>
          <div className={styles.optionCopy}>
            <Checkbox name="compact" value="yes" label="小体积" />
            <span className={styles.checkboxHint}>保留分辨率和帧率，压缩后画面细节可能减少。</span>
          </div>
        </div>
        <div className={styles.optionRow}>
          <div className={styles.optionCopy}>
            <Checkbox
              name="normalizeLoudness"
              value="yes"
              defaultChecked={defaultNormalizeLoudness}
              onChange={(enabled) => void send({ type: 'set_export_loudness', enabled })}
              label="音量统一到适合发布的响度（推荐）"
            />
            <span className={styles.checkboxHint}>让人声和音乐的整体音量接近各平台的常见水平</span>
          </div>
        </div>
        <div className={styles.optionRow}>
          <div className={styles.optionCopy}>
            <span className={styles.optionTitle}>同时加入 16:9 横屏与 9:16 竖屏导出队列</span>
            <span className={styles.optionHint}>一次渲染输出横竖屏双版本，适合多平台发布</span>
          </div>
          <Switch
            aria-label="同时导出横竖双版"
            checked={dualAspect}
            onChange={onDualAspectChange}
          />
        </div>
      </div>

      {!dualAspect && (
        <FieldLabel>
          输出路径（可选）
          <TextField name="output" placeholder="留空将自动保存到当前作品的导出文件夹" />
        </FieldLabel>
      )}

      <div className={styles.actions}>
        <Button
          type="button"
          size="sm"
          variant="subtle"
          onClick={() => void send({ type: 'export_subtitles', format: 'srt' })}
        >
          导出字幕 (.srt)
        </Button>
        <Button type="button" onClick={close}>
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={submitting || checking || blocked}>
          {dualAspect ? '加入双版队列' : hasFinishedExports ? '再次导出' : '开始导出'}
        </Button>
      </div>
    </form>
  );
}
