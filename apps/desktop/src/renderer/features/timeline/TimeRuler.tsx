import { useEffect, useRef, type PointerEvent } from 'react';
import { TICKS_PER_SECOND, type TickRange } from '@linetest/contracts';
import { timecode } from '../../shared/model';
import s from './ui/TimelineSurface.module.css';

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
  const origin = useRef<{ x: number; pointerId: number } | undefined>(undefined);
  function reset() {
    origin.current = undefined;
  }
  // 窗口切换或指针离开时可能收不到释放事件，不能把下次悬停当成上一次拖选。
  useEffect(() => {
    window.addEventListener('blur', reset);
    document.addEventListener('pointerleave', reset);
    return () => {
      window.removeEventListener('blur', reset);
      document.removeEventListener('pointerleave', reset);
    };
  }, []);
  const steps = Math.ceil(8 * zoom),
    step = Math.max(1, Math.ceil(span / steps / TICKS_PER_SECOND)) * TICKS_PER_SECOND;
  function update(e: PointerEvent<HTMLDivElement>, finish: boolean) {
    const start = origin.current;
    if (!start || start.pointerId !== e.pointerId || !e.isPrimary) return;
    // 捕获指针后越出窗口仍可能收到移动事件，此时浏览器未必派发 pointerleave。
    if (
      e.clientX < 0 ||
      e.clientY < 0 ||
      e.clientX >= window.innerWidth ||
      e.clientY >= window.innerHeight
    )
      return reset();
    if (finish) reset();
    else if (!(e.buttons & 1)) return reset();
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const tick = (x: number) =>
      Math.min(end, Math.max(0, Math.round(((x - box.left) * span) / box.width)));
    const a = tick(start.x),
      b = tick(e.clientX);
    if (Math.abs(e.clientX - start.x) < 4 || a === b) {
      if (finish) {
        select(undefined);
        seek(b);
      }
    } else {
      select({ startTick: Math.min(a, b), endTick: Math.max(a, b) });
    }
  }
  return (
    <div
      className={s.ruler}
      data-timeline-ruler=""
      aria-label="时间标尺"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        origin.current = { x: e.clientX, pointerId: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => update(e, false)}
      onPointerUp={(e) => update(e, true)}
      onPointerCancel={reset}
      onLostPointerCapture={reset}
    >
      {Array.from({ length: Math.ceil(span / step) }, (_, i) => (
        <small key={i} style={{ left: ((i * step) / span) * 100 + '%' }}>
          {timecode(i * step).slice(0, 5)}
        </small>
      ))}
    </div>
  );
}
