import { useEffect, useState } from 'react';
import type { Send } from '../../../shared/model';
import { Button, Dialog } from '../../../shared/ui';
import g from '../GeneralSettings.module.css';
import f from '../SettingsForms.module.css';

function sizeLabel(bytes: number) {
  if (bytes < 1000) return bytes + ' B';
  const power = Math.min(3, Math.floor(Math.log10(bytes) / 3));
  return Number((bytes / 1000 ** power).toFixed(1)) + ' ' + ['B', 'KB', 'MB', 'GB'][power];
}

/** 只管理跨作品复用的本机副本。占用以宿主实际统计为准，清理失败时保留确认框。 */
export function AnalysisCacheRow({ bytes, send }: { bytes: number | undefined; send: Send }) {
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<'confirm' | 'busy' | 'error'>();
  const busy = dialog === 'busy';
  useEffect(() => {
    let active = true;
    // 先显示宿主已知用量，首屏绘制后再核对磁盘。快速离开时不启动无用扫描或整片快照推送。
    const idle = window.requestIdleCallback(
      () => {
        void send({ type: 'refresh_analysis_cache' }).then((ok) => {
          if (active) setFailed(!ok);
        });
      },
      { timeout: 500 },
    );
    return () => {
      active = false;
      window.cancelIdleCallback(idle);
    };
  }, [send]);

  async function clear() {
    if (busy) return;
    setDialog('busy');
    const ok = await send({ type: 'clear_analysis_cache' });
    setDialog(ok ? undefined : 'error');
    if (ok) setFailed(false);
  }

  return (
    <div className={g.preferenceRow}>
      <div className={g.preferenceMeta}>
        <span>分析缓存</span>
        <span className={g.preferencePath}>
          {failed
            ? '无法读取占用空间'
            : bytes === undefined
              ? '正在统计…'
              : '已用 ' + sizeLabel(bytes) + ' / 5 GB'}
        </span>
        <small className={g.preferenceHint}>
          仅缓存画面与语音分析结果，清空不影响你的原片和作品
        </small>
      </div>
      <Button
        size="sm"
        variant="subtle"
        disabled={bytes === 0 && !failed}
        onClick={() => setDialog('confirm')}
      >
        清空
      </Button>
      {dialog && (
        <Dialog title="清空分析缓存？" close={() => !busy && setDialog(undefined)}>
          <p>将删除本机跨作品复用的关键帧、转写和分析结果。原片和各作品内的分析结果都会保留。</p>
          {dialog === 'error' && (
            <p role="alert" className={g.fieldError}>
              清空失败，请检查目录权限后重试。
            </p>
          )}
          <div className={f.formActions}>
            <Button disabled={busy} onClick={() => setDialog(undefined)}>
              取消
            </Button>
            <Button variant="danger" disabled={busy} onClick={clear}>
              {busy ? '清空中…' : '确认清空'}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
