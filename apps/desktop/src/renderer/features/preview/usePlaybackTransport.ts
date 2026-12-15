import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { WorkView } from '../../shared/model';
import { isShortcutReserved } from '../../shared/ui';

/** 播放头为视图状态。每次回调都按起播时间和有理帧率换算，掉帧不会产生累计漂移。 */
export function usePlaybackTransport(
  view: WorkView,
  frame: number,
  end: number,
  setPosition: (frame: number) => void,
) {
  const last = Math.max(0, end - 1);
  const [origin, setOrigin] = useState<{
    frame: number;
    at: number;
    loop?: { start: number; end: number };
  } | null>(null);
  const seek = useCallback(
    (value: number) => {
      setOrigin(null);
      setPosition(Math.min(last, Math.max(0, Math.round(value))));
    },
    [last, setPosition],
  );
  /** 跳转到指定帧并立刻开始播放（供试看修改卡等自动起播场景复用）。 */
  const playFrom = useCallback(
    (value: number) => {
      if (!end) return;
      const start = Math.min(last, Math.max(0, Math.round(value)));
      setPosition(start);
      setOrigin({ frame: start, at: performance.now() });
    },
    [end, last, setPosition],
  );
  /** 循环播放指定闭区间（如点击转场徽章时 1.2 秒切点循环试看）。 */
  const playLoop = useCallback(
    (startFrame: number, endFrame: number) => {
      if (!end) return;
      const start = Math.min(last, Math.max(0, Math.round(startFrame)));
      const stop = Math.min(last, Math.max(start + 1, Math.round(endFrame)));
      setPosition(start);
      setOrigin({ frame: start, at: performance.now(), loop: { start, end: stop } });
    },
    [end, last, setPosition],
  );
  const pause = useCallback(() => {
    setOrigin(null);
  }, []);
  const toggle = () => {
    if (origin !== null) setOrigin(null);
    else if (end) {
      const start = frame === last ? 0 : frame;
      setPosition(start);
      setOrigin({ frame: start, at: performance.now() });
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
        setOrigin(null);
        return;
      }
      handle.current = requestAnimationFrame(animate);
    };
    handle.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(handle.current);
  }, [origin, end, last, numerator, denominator, setPosition]);
  return {
    frame,
    last,
    end,
    origin,
    playing: origin !== null,
    seek,
    playFrom,
    playLoop,
    pause,
    toggle,
  };
}
