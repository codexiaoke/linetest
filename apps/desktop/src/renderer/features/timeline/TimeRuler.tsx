import { useRef, type PointerEvent } from 'react';
import { TICKS_PER_SECOND, type TickRange } from '@linetest/contracts';
import { timecode } from '../../shared/model';
import s from './TimelinePanel.module.css';

/** 标尺刻度按整数秒分档，拖动和播放头使用同一张轨道表面的坐标。 */
export function TimeRuler({
  span,
  zoom,
  end,
  select,
  seek,
}: {
  span: number;
  zoom: number;
  end: number;
  select: (range: TickRange | undefined) => void;
  seek: (tick: number) => void;
}) {
  const origin = useRef<number | undefined>(undefined);
  const steps = Math.ceil(8 * zoom),
    step = Math.max(1, Math.ceil(span / steps / TICKS_PER_SECOND)) * TICKS_PER_SECOND;
  function update(e: PointerEvent<HTMLDivElement>, finish: boolean) {
    if (origin.current === undefined || !e.isPrimary) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const tick = (x: number) =>
      Math.min(end, Math.max(0, Math.round(((x - box.left) * span) / box.width)));
    const a = tick(origin.current),
      b = tick(e.clientX);
    if (Math.abs(e.clientX - origin.current) < 4 || a === b) {
      if (finish) {
        select(undefined);
        seek(b);
      }
    } else {
      select({ startTick: Math.min(a, b), endTick: Math.max(a, b) });
    }
    if (finish) origin.current = undefined;
  }
  return (
    <div
      className={s.ruler}
      aria-label="时间标尺"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        origin.current = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => update(e, false)}
      onPointerUp={(e) => update(e, true)}
      onLostPointerCapture={() => {
        origin.current = undefined;
      }}
    >
      {Array.from({ length: Math.ceil(span / step) }, (_, i) => (
        <small key={i} style={{ left: ((i * step) / span) * 100 + '%' }}>
          {timecode(i * step).slice(0, 5)}
        </small>
      ))}
    </div>
  );
}
