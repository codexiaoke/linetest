import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { WorkView } from '../../shared/model/workbench-view';
import { isShortcutReserved } from '../../shared/ui/keyboard';

/** 播放头为视图状态。每次回调都按起播时间和有理帧率换算，掉帧不会产生累计漂移。 */
export function usePlaybackTransport(
  view: WorkView,
  frame: number,
  end: number,
  setPosition: (frame: number) => void,
) {
  const last = Math.max(0, end - 1);
  const [origin, setOrigin] = useState<number | null>(null);
  const seek = useCallback(
    (value: number) => {
      setOrigin(null);
      setPosition(Math.min(last, Math.max(0, Math.round(value))));
    },
    [last, setPosition],
  );
  const toggle = () => {
    if (origin !== null) setOrigin(null);
    else if (end) {
      const start = frame === last ? 0 : frame;
      setPosition(start);
      setOrigin(start);
    }
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      isShortcutReserved(event)
    )
      return;
    if (event.key === ' ') {
      if (
        event.target instanceof Element &&
        event.target.closest('button, a, summary, [role="button"]')
      )
        return;
      event.preventDefault();
      if (!event.repeat) toggle();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      seek(frame + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
  const { numerator, denominator } = view.work.fps;
  const handle = useRef(0);
  useEffect(() => {
    if (origin === null) return;
    const start = performance.now();
    let displayed = origin;
    const animate = (now: number) => {
      const next =
        origin + Math.floor((Math.max(0, now - start) * numerator) / (1000 * denominator));
      const bounded = Math.min(next, last);
      // 显示器刷新可能快于作品帧率，只在真正换帧时更新跨页会话。
      if (bounded !== displayed) {
        displayed = bounded;
        setPosition(bounded);
      }
      if (next >= last) {
        setOrigin(null);
        return;
      }
      handle.current = requestAnimationFrame(animate);
    };
    handle.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(handle.current);
  }, [origin, last, numerator, denominator, setPosition]);
  return { frame, last, end, playing: origin !== null, seek, toggle };
}
