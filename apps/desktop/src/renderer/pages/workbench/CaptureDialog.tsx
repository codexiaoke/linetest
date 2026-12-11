import { useState } from 'react';
import { ComputerScreenShareIcon, RefreshIcon, RecordIcon } from '@hugeicons/core-free-icons';
import { isMacPlatform, type Send } from '../../shared/model';
import { Badge, Button, Dialog, Icon, Switch, TextField } from '../../shared/ui';
import { useCaptureWindows } from './useCaptureWindows';
import s from './CaptureDialog.module.css';

/** 光标与推近偏好随开拍请求登记，同一镜的重拍沿用。 */
export interface CaptureOptions {
  autoCursor: boolean;
  autoZoom: boolean;
}

/** 仅允许录制列表里当前可见且已选中的窗口；非 macOS 平台展示明确空态说明，不触发报错弹窗。 */
export function CaptureDialog(props: {
  tick: number;
  send: Send;
  close: () => void;
  options: CaptureOptions;
  update: (patch: Partial<CaptureOptions>) => void;
}) {
  if (!isMacPlatform()) {
    return (
      <Dialog title="拍演示" close={props.close}>
        <div className={s.windows} role="status">
          <p>
            单窗口纯净录屏目前仅 macOS 可用（依赖系统 ScreenCaptureKit）。Windows
            请先使用系统或第三方录屏工具录制后，通过「导入素材」加入时间轴。
          </p>
        </div>
        <div className={s.footer}>
          <Button variant="primary" onClick={props.close}>
            知道了
          </Button>
        </div>
      </Dialog>
    );
  }
  return <MacCaptureDialog {...props} />;
}

function MacCaptureDialog({
  tick,
  send,
  close,
  options,
  update,
}: {
  tick: number;
  send: Send;
  close: () => void;
  options: CaptureOptions;
  update: (patch: Partial<CaptureOptions>) => void;
}) {
  const { list, refresh } = useCaptureWindows();
  const [query, setQuery] = useState('');
  const [id, setId] = useState<number>();
  const [countdown, setCountdown] = useState(true);
  const [starting, setStarting] = useState(false);
  const search = query.trim().toLocaleLowerCase();
  const windows =
    list.status === 'ready'
      ? list.windows.filter((w) => (w.appName + ' ' + w.title).toLocaleLowerCase().includes(search))
      : [];
  const selected = windows.find((w) => w.windowId === id);
  async function start() {
    if (!selected || starting) return;
    setStarting(true);
    try {
      if (
        await send({
          type: 'start_capture',
          windowId: selected.windowId,
          windowTitle: selected.title.trim() || selected.appName.trim() || '未命名窗口',
          pid: selected.pid,
          countdownSeconds: countdown ? 3 : 0,
          ...options,
          insertAtTick: tick,
        })
      )
        close();
    } finally {
      setStarting(false);
    }
  }
  return (
    <Dialog
      title="拍演示"
      close={() => {
        if (!starting) close();
      }}
    >
      <div className={s.search}>
        <TextField
          aria-label="搜索窗口"
          placeholder="搜索应用或窗口标题"
          value={query}
          disabled={starting}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button
          variant="subtle"
          disabled={starting || list.status === 'loading'}
          onClick={() => void refresh()}
        >
          <Icon icon={RefreshIcon} size={14} />
          {list.status === 'error' ? '重试' : '刷新窗口'}
        </Button>
      </div>
      <div
        className={s.windows}
        role="group"
        aria-label="可录制窗口"
        aria-busy={list.status === 'loading'}
      >
        {list.status === 'loading' && <p role="status">正在读取窗口…</p>}
        {list.status === 'error' && <p role="alert">{list.message}</p>}
        {list.status === 'ready' && !windows.length && (
          <p>{search ? '没有匹配的窗口' : '暂无可录制窗口'}</p>
        )}
        {windows.map((w) => (
          <Button
            className={s.window}
            key={w.windowId}
            aria-pressed={selected?.windowId === w.windowId}
            disabled={starting}
            onClick={() => setId(w.windowId)}
          >
            <span className={s.icon}>
              <Icon icon={ComputerScreenShareIcon} size={18} />
            </span>
            <span className={s.identity}>
              <strong>{w.title || '未命名窗口'}</strong>
              <small>{w.appName}</small>
            </span>
            <Badge>
              {w.width} × {w.height}
            </Badge>
          </Button>
        ))}
      </div>
      <div className={s.options}>
        <div>
          <span>开录前 3 秒倒计时</span>
          <Switch
            aria-label="开录前 3 秒倒计时"
            checked={countdown}
            disabled={starting}
            onChange={setCountdown}
          />
        </div>
        {(
          [
            ['autoCursor', '自动重绘平滑光标与点击波纹'],
            ['autoZoom', '点击位置自动镜头推近'],
          ] as const
        ).map(([key, label]) => (
          <div key={key}>
            <span>{label}</span>
            <Switch
              aria-label={label}
              checked={options[key]}
              disabled={starting}
              onChange={(value) => update({ [key]: value })}
            />
          </div>
        ))}
      </div>
      <div className={s.footer}>
        <Button variant="primary" disabled={!selected || starting} onClick={() => void start()}>
          <Icon icon={RecordIcon} size={14} />
          {starting ? '正在启动录制…' : '开始录制'}
        </Button>
      </div>
    </Dialog>
  );
}
