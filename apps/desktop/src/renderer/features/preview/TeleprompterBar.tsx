import { Button } from '../../shared/ui';
import { useEffect, useRef } from 'react';
import { activeTake, type WorkView } from '../../shared/model';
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
  const lines = view.work.tracks
    .filter((t) => t.kind === 'voice')
    .flatMap((t) =>
      t.clips.flatMap((c) => {
        const p = activeTake(c)?.payload;
        const timing = view.timeline.clips.find((v) => v.clipId === c.id);
        return p?.kind === 'narration' && timing
          ? [{ id: c.id, text: p.text, range: timing.range }]
          : [];
      }),
    )
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const current = lines.find((l) => l.range.startTick <= tick && tick < l.range.endTick)?.id;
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
        {lines.map((l) => (
          <p ref={l.id === current ? ref : undefined} data-current={l.id === current} key={l.id}>
            {l.text}
          </p>
        ))}
      </div>
      <small>原生单窗口录制（ScreenCaptureKit）将在第 2 阶段接通</small>
    </aside>
  );
}
