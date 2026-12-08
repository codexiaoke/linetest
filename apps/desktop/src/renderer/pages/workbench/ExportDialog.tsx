import { useContext, useEffect, useMemo, useState } from 'react';
import { FPS_PRESETS, type AspectRatio, type ExportPreflight } from '@linetest/contracts';
import { Button, Checkbox, Dialog, FieldLabel, Select, Switch, TextField } from '../../shared/ui';
import { type WorkView, type Send, viewport } from '../../shared/model';
import { SceneBridgeContext } from '../../shared/state';
import { primitives as s } from '../../shared/styles';
import styles from './ExportDialog.module.css';

/** 导出 MP4 弹窗：展示导出前预检（素材完整性、授权状态、自定义画面与排版）并支持一键双画幅入队。 */
export function ExportDialog({
  view,
  send,
  done,
  close,
}: {
  view: WorkView;
  send: Send;
  done: () => void;
  close: () => void;
}) {
  const sceneBridge = useContext(SceneBridgeContext);
  const [dualAspect, setDualAspect] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [preflight, setPreflight] = useState<ExportPreflight | undefined>();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');

  const targetRatios = useMemo<AspectRatio[]>(
    () => (dualAspect ? ['16:9', '9:16'] : [view.work.aspectRatio]),
    [dualAspect, view.work.aspectRatio],
  );

  // 无桥接（如静态渲染单测）时基于当前快照做最小未确认授权提醒。
  const fallbackUnconfirmed = useMemo(
    () =>
      view.work.assets.filter(
        (asset) => asset.licenseStatus === 'unconfirmed' || asset.licenseStatus === 'restricted',
      ),
    [view.work.assets],
  );

  useEffect(() => {
    const request = sceneBridge?.preflightExport(targetRatios);
    if (!request) return;
    let active = true;
    setChecking(true);
    setCheckError('');
    void request
      .then((result) => {
        if (active) setPreflight(result);
      })
      .catch((error) => {
        if (active) setCheckError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [sceneBridge, targetRatios]);

  const fps = [
    view.work.fps,
    ...FPS_PRESETS.filter(
      (f) => f.numerator !== view.work.fps.numerator || f.denominator !== view.work.fps.denominator,
    ),
  ];
  const v = viewport(view.work.aspectRatio);
  const errorCount = preflight?.issues.filter((i) => i.severity === 'error').length ?? 0;
  const warningCount =
    preflight?.issues.filter((i) => i.severity === 'warning').length ?? fallbackUnconfirmed.length;
  const blocked = Boolean(preflight && !preflight.ok) || Boolean(checkError);

  return (
    <Dialog title="导出 MP4" close={close}>
      <form
        aria-label="导出设置"
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          if (submitting || blocked) return;
          const data = new FormData(e.currentTarget),
            scale = Number(data.get('scale'));
          const rate = fps[Number(data.get('fps'))] ?? view.work.fps,
            outputPath = String(data.get('output') ?? '').trim();
          const normalizeLoudness = data.has('normalizeLoudness');
          setSubmitting(true);
          try {
            let ok = true;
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
                  ...(normalizeLoudness && { normalizeLoudness: true, targetLufs: -16 }),
                },
                ...(!dualAspect && outputPath ? { outputPath } : {}),
              });
              if (!accepted) {
                ok = false;
                break;
              }
            }
            if (ok) done();
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <section className={styles.preflight} aria-label="导出前检查">
          <div className={styles.preflightHead}>
            <span>导出前检查</span>
            {checking ? (
              <span>检查中…</span>
            ) : checkError ? (
              <span className={styles.statusError}>检查失败</span>
            ) : errorCount > 0 ? (
              <span className={styles.statusError}>{errorCount} 项阻塞错误</span>
            ) : warningCount > 0 ? (
              <span className={styles.statusWarn}>{warningCount} 项提醒（仍可导出）</span>
            ) : (
              <span className={styles.statusOk}>全部通过</span>
            )}
          </div>
          {checkError && <p className={styles.statusError}>{checkError}</p>}
          {preflight && preflight.issues.length > 0 && (
            <ul className={styles.issueList}>
              {preflight.issues.map((issue, idx) => (
                <li key={idx} data-severity={issue.severity}>
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
          {!preflight && !checking && fallbackUnconfirmed.length > 0 && (
            <ul className={styles.issueList}>
              {fallbackUnconfirmed.map((asset) => (
                <li key={asset.id} data-severity="warning">
                  素材尚未确认授权：{asset.location.path}
                </li>
              ))}
            </ul>
          )}
        </section>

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
        <Checkbox name="normalizeLoudness" value="yes" label="全片响度统一（-16 LUFS）" />
        <div className={styles.dualOption}>
          <Switch
            aria-label="同时导出横竖双版"
            checked={dualAspect}
            onChange={(checked) => setDualAspect(checked)}
          />
          <span>同时加入 16:9 横屏与 9:16 竖屏导出队列</span>
        </div>
        {!dualAspect && (
          <FieldLabel>
            输出路径（可选）
            <TextField name="output" placeholder="使用默认导出位置" />
          </FieldLabel>
        )}
        <div className={styles.actions}>
          <Button type="button" onClick={close}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={submitting || checking || blocked}>
            {dualAspect ? '加入双版队列' : '开始导出'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
