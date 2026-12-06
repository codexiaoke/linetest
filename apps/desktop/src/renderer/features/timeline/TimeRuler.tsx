import type { HTMLAttributes } from 'react';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { timecode } from '../../shared/model/workbench-view';
import s from './TimelinePanel.module.css';

/** 标尺刻度按整数秒分档，拖动和播放头使用同一张轨道表面的坐标。 */
export function TimeRuler({
  span,
  zoom,
  drag,
}: {
  span: number;
  zoom: number;
  drag: HTMLAttributes<HTMLDivElement>;
}) {
  const steps = Math.ceil(8 * zoom),
    step = Math.max(1, Math.ceil(span / steps / TICKS_PER_SECOND)) * TICKS_PER_SECOND;
  return (
    <div {...drag} className={s.ruler} aria-label="时间标尺">
      {Array.from({ length: Math.ceil(span / step) }, (_, i) => (
        <small key={i} style={{ left: ((i * step) / span) * 100 + '%' }}>
          {timecode(i * step).slice(0, 5)}
        </small>
      ))}
    </div>
  );
}
