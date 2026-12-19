import { useCallback, useState } from 'react';
import type { WorkView } from '../../shared/model';
import {
  useTransportClock,
  useTransportShortcuts,
  type PlaybackOrigin,
} from './hooks/useTransportLoop';

/** 播放头为视图状态。每次回调都按起播时间和有理帧率换算，掉帧不会产生累计漂移。 */
export function usePlaybackTransport(
  view: WorkView,
  frame: number,
  end: number,
  setPosition: (frame: number) => void,
) {
  const last = Math.max(0, end - 1);
  const [origin, setOrigin] = useState<PlaybackOrigin | null>(null);
  const pause = useCallback(() => {
    setOrigin(null);
  }, []);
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
  /** 时间轴按实际转场窗口传入闭区间，播放头只需将它限制在作品的有效帧内。 */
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
  const toggle = () => {
    if (origin !== null) setOrigin(null);
    else if (end) {
      const start = frame === last ? 0 : frame;
      setPosition(start);
      setOrigin({ frame: start, at: performance.now() });
    }
  };

  useTransportShortcuts({ frame, toggle, seek });
  useTransportClock({
    origin,
    end,
    last,
    fps: view.work.fps,
    setPosition,
    onStop: pause,
  });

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
