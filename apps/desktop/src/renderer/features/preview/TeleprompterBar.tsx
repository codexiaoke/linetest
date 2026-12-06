import { Button } from '../../shared/ui';
import { useEffect, useMemo, useRef } from 'react';
import { narrationLines, type WorkView } from '../../shared/model';
import s from './PreviewMonitor.module.css';
/** 按实际人声轨的解析时间定位台词，播放跨句时自动滚动。 */
export function TeleprompterBar({
  view,
  tick,
  close,
}: {
  view: WorkView;
  tick: number;
  close: () => void;
}) {
  const lines = useMemo(() => narrationLines(view), [view]);
  const current = lines.find(
    ({ timing: { range } }) => range.startTick <= tick && tick < range.endTick,
  )?.clip.id;
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <aside className={s.prompter}>
      <header>
        <h3>旁白提词器</h3>
        <Button onClick={close} aria-label="关闭提词器">
          ×
        </Button>
      </header>
      <div>
        {!lines.length && <p>人声轨暂无旁白</p>}
        {lines.map(({ clip, payload }) => (
          <p
            ref={clip.id === current ? ref : undefined}
            data-current={clip.id === current}
            key={clip.id}
          >
            {payload.text}
          </p>
        ))}
      </div>
      <small>原生单窗口录制（ScreenCaptureKit）将在第 2 阶段接通</small>
    </aside>
  );
}
