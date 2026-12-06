import { useEffect, useMemo, useState } from 'react';
import { TextAlignLeftIcon } from '@hugeicons/core-free-icons';
import type { CaptureState, DesktopRequest } from '@linetest/contracts';
import { narrationLines, type Send, type WorkView } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import s from './RecordingBar.module.css';

function ElapsedTime({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(clock);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':');
  return <time aria-label="录制时长">{time}</time>;
}

/** 悬浮窗和工作台共享同一组宿主操作。录制计时只影响界面，提词取开拍时播放头所在的句子。 */
export function RecordingBar({
  capture,
  view,
  tick,
  send,
  floating = false,
}: {
  capture: Exclude<CaptureState, { status: 'idle' }>;
  view: WorkView;
  tick: number;
  send: Send;
  floating?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [promptOpen, setPromptOpen] = useState(true);
  const lines = useMemo(() => narrationLines(view), [view]);
  const line = lines.find(
    ({ timing: { range } }) => range.startTick <= tick && tick < range.endTick,
  )?.payload.text;
  async function act(
    type: Extract<DesktopRequest['type'], 'retake_capture' | 'stop_capture' | 'cancel_capture'>,
  ) {
    setPending(true);
    try {
      await send({ type });
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      id="recording-bar"
      aria-label="录制控制"
      tabIndex={-1}
      className={s.wrap}
      data-floating={floating}
    >
      {line && promptOpen && (
        <div className={s.line} title={line}>
          {line}
        </div>
      )}
      <div className={s.bar}>
        {capture.status === 'countdown' ? (
          <strong role="status" className={s.count}>
            {capture.remainingSeconds || '准备中'}
          </strong>
        ) : (
          <>
            <span className={s.rec}>
              <i aria-hidden="true" />
              REC
            </span>
            <ElapsedTime since={capture.startedAtMs} />
          </>
        )}
        <span className={s.target} title={capture.windowTitle}>
          {capture.windowTitle}
        </span>
        {line && (
          <Button
            iconOnly
            aria-label={promptOpen ? '收起提词' : '展开提词'}
            title={promptOpen ? '收起提词' : '展开提词'}
            aria-expanded={promptOpen}
            onClick={() => setPromptOpen(!promptOpen)}
          >
            <Icon icon={TextAlignLeftIcon} size={15} />
          </Button>
        )}
        {capture.status === 'recording' && (
          <>
            <Button
              variant="primary"
              disabled={pending}
              title="完成入轨（⌘⇧.）"
              onClick={() => void act('stop_capture')}
            >
              {floating ? '完成入轨' : '完成并入轨'}
            </Button>
            <Button
              variant="subtle"
              disabled={pending}
              title="重拍（⌘⇧R）"
              onClick={() => void act('retake_capture')}
            >
              重拍
            </Button>
          </>
        )}
        <Button disabled={pending} title="取消（⌘⇧Esc）" onClick={() => void act('cancel_capture')}>
          取消
        </Button>
      </div>
    </section>
  );
}
