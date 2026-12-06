import { useEffect, useMemo, useState } from 'react';
import type { CaptureState } from '@linetest/contracts';
import { narrationLines, type Send, type WorkView } from '../../shared/model';
import { Button } from '../../shared/ui';
import type { CaptureOptions } from './CaptureDialog';
import s from './RecordingBar.module.css';

/** 计时取宿主确认首帧后的墙钟时间，仅用于录制反馈。提词始终由作品播放头定位。 */
export function RecordingBar({
  recording,
  options,
  view,
  tick,
  send,
}: {
  recording: Extract<CaptureState, { status: 'recording' }>;
  options: CaptureOptions;
  view: WorkView;
  tick: number;
  send: Send;
}) {
  const [now, setNow] = useState(Date.now);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);
  const seconds = Math.max(0, Math.floor((now - recording.startedAtMs) / 1000));
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':');
  const lines = useMemo(() => narrationLines(view), [view]);
  const line = lines.find(
    ({ timing: { range } }) => range.startTick <= tick && tick < range.endTick,
  )?.payload.text;
  async function finish(save: boolean) {
    setPending(true);
    try {
      await send(save ? { type: 'stop_capture', ...options } : { type: 'cancel_capture' });
    } finally {
      setPending(false);
    }
  }
  return (
    <section id="recording-bar" aria-label="录制控制" tabIndex={-1} className={s.bar}>
      <span className={s.dot} aria-hidden="true" />
      <strong title={recording.windowTitle}>{recording.windowTitle}</strong>
      <time aria-label="录制时长">{time}</time>
      {line && (
        <span className={s.line} title={line}>
          {line}
        </span>
      )}
      <div className={s.actions}>
        <Button size="xs" variant="subtle" disabled={pending} onClick={() => void finish(true)}>
          完成并入轨
        </Button>
        <Button size="xs" disabled={pending} onClick={() => void finish(false)}>
          取消
        </Button>
      </div>
    </section>
  );
}
