import { useEffect, useEffectEvent, useRef } from 'react';
import { isShortcutReserved } from '../../../shared/ui';

/** 播放起播锚点，可选闭区间循环范围。 */
export interface PlaybackOrigin {
  frame: number;
  at: number;
  loop?: { start: number; end: number };
}

/** 预览走带全局键盘快捷键：空格切换播放，左右方向键逐帧步进。 */
export function useTransportShortcuts({
  frame,
  toggle,
  seek,
}: {
  frame: number;
  toggle: () => void;
  seek: (value: number) => void;
}) {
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
}

/** 按起播单调时钟与作品有理帧率推进播放头，掉帧不会累积漂移。 */
export function useTransportClock({
  origin,
  end,
  last,
  fps,
  setPosition,
  onStop,
}: {
  origin: PlaybackOrigin | null;
  end: number;
  last: number;
  fps: { numerator: number; denominator: number };
  setPosition: (frame: number) => void;
  onStop: () => void;
}) {
  const { numerator, denominator } = fps;
  const handle = useRef(0);

  useEffect(() => {
    if (origin === null) return;
    const start = origin.at;
    let displayed = origin.frame;
    const animate = (now: number) => {
      const elapsedFrames = Math.floor(
        (Math.max(0, now - start) * numerator) / (1000 * denominator),
      );
      const loop = origin.loop;
      if (loop) {
        const span = Math.max(1, loop.end - loop.start + 1);
        const looped = loop.start + (elapsedFrames % span);
        if (looped !== displayed) {
          displayed = looped;
          setPosition(looped);
        }
        handle.current = requestAnimationFrame(animate);
        return;
      }
      const next = origin.frame + elapsedFrames;
      const bounded = Math.min(next, last);
      // 显示器刷新可能快于作品帧率，只在真正换帧时更新跨页会话。
      if (bounded !== displayed) {
        displayed = bounded;
        setPosition(bounded);
      }
      // 末帧仍有一帧的播放时长，声音到作品的右开边界再停止。
      if (next >= end) {
        onStop();
        return;
      }
      handle.current = requestAnimationFrame(animate);
    };
    handle.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(handle.current);
  }, [origin, end, last, numerator, denominator, setPosition, onStop]);
}
