import { userError } from '../../shared/model';
import { useContext, useEffect, useState } from 'react';
import type { CaptureWindow } from '@linetest/contracts';
import { CaptureBridgeContext } from '../../shared/state';

type WindowList =
  | { status: 'loading' }
  | { status: 'ready'; windows: CaptureWindow[] }
  | { status: 'error'; message: string };

/** 弹窗每次打开或刷新都重新枚举；关闭后丢弃仍在途的系统窗口列表。 */
export function useCaptureWindows() {
  const bridge = useContext(CaptureBridgeContext);
  const [list, setList] = useState<WindowList>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        if (!bridge) throw new Error('当前桌面端不支持枚举录制窗口');
        const windows = await bridge.listCaptureWindows();
        if (active) setList({ status: 'ready', windows });
      } catch (error) {
        if (active)
          setList({
            status: 'error',
            message: userError(error),
          });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [bridge, attempt]);
  function refresh() {
    setList({ status: 'loading' });
    setAttempt((i) => i + 1);
  }
  return { list, refresh };
}
