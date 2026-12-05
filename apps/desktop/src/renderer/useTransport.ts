import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkView } from './workbench-model';

/** 播放头为视图状态。每次回调都按起播时间和有理帧率换算，掉帧不会产生累计漂移。 */
export function useTransport(view: WorkView) {
  const end = view.timeline.clips.reduce((end, c) => Math.max(end, c.endFrame), 0);
  const last = Math.max(0, end - 1);
  const [position, setPosition] = useState(0);
  const frame = Math.min(position, last);
  const [origin, setOrigin] = useState<number | null>(null);
  const seek = useCallback(
    (value: number) => {
      setOrigin(null);
      setPosition(Math.min(last, Math.max(0, Math.round(value))));
    },
    [last],
  );
  const toggle = () => {
    if (origin !== null) setOrigin(null);
    else if (end) {
      const start = frame === last ? 0 : frame;
      setPosition(start);
      setOrigin(start);
    }
  };
  const { numerator, denominator } = view.work.fps;
  const handle = useRef(0);
  useEffect(() => {
    if (origin === null) return;
    const start = performance.now();
    const animate = (now: number) => {
      const next =
        origin + Math.floor((Math.max(0, now - start) * numerator) / (1000 * denominator));
      setPosition(Math.min(next, last));
      if (next >= last) {
        setOrigin(null);
        return;
      }
      handle.current = requestAnimationFrame(animate);
    };
    handle.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(handle.current);
  }, [origin, last, numerator, denominator]);
  return { frame, last, end, playing: origin !== null, seek, toggle };
}
