import { useRef, useState, type PointerEvent } from 'react';
import type { NormalizedRect } from '@linetest/contracts';
import { normalizedPoint, regionBetween } from '../scene-document';
import { boxStyle } from './canvas-layout';
import s from '../PreviewMonitor.module.css';

export function RegionBoxSelector({
  finish,
  pause,
}: {
  finish: (r: NormalizedRect) => void;
  pause: () => void;
}) {
  const origin = useRef<{ x: number; y: number } | null>(null);
  const [region, setRegion] = useState<NormalizedRect>();
  const point = (e: PointerEvent<HTMLDivElement>) =>
    normalizedPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  const clear = () => {
    origin.current = null;
    setRegion(undefined);
  };
  return (
    <div
      className={s.selector}
      aria-label="拖动画面框选提问"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        pause();
        origin.current = point(e);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (origin.current) setRegion(regionBetween(origin.current, point(e)));
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onPointerUp={(e) => {
        const area = origin.current && regionBetween(origin.current, point(e));
        clear();
        if (area) finish(area);
      }}
    >
      {region && <i style={boxStyle(region)} />}
    </div>
  );
}
