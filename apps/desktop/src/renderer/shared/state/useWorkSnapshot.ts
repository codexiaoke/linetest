import { useCallback, useEffect, useState } from 'react';
import type { DesktopBridgeApi, DesktopRequest, WorkbenchSnapshot } from '@linetest/contracts';
import { attachVideoProxyStore } from './video-proxies';

declare global {
  interface Window {
    /** 沙箱预加载层提供的固定作品接口。 */ linetest: DesktopBridgeApi;
  }
}

/** 先订阅再读取；同一作品投影在纯会话、任务或主题推送时可复用已经准备好的画面。 */
export function subscribeWorkbench(
  bridge: DesktopBridgeApi,
  receive: (next: WorkbenchSnapshot) => void,
  report: (error: unknown) => void,
) {
  let active = true,
    received = false,
    unsubscribe: (() => void) | undefined;
  let previous: WorkbenchSnapshot['view'] | undefined, viewKey: string | undefined;
  function accept(next: WorkbenchSnapshot) {
    if (!active) return;
    const key = JSON.stringify(next.view);
    if (previous && key === viewKey) {
      receive({ ...next, view: previous });
      return;
    }
    previous = next.view;
    viewKey = key;
    receive(next);
  }
  try {
    unsubscribe = bridge.subscribeSnapshot((next) => {
      received = true;
      accept(next);
    });
    void bridge
      .getSnapshot()
      .then((next) => {
        if (!received) accept(next);
      })
      .catch((e) => {
        if (active) report(e);
      });
  } catch (e) {
    report(e);
  }
  // 每次挂载只注销自己的监听，并使已经在途的初始读取失效。
  return () => {
    active = false;
    unsubscribe?.();
  };
}
/** 每次挂载只订阅一次；先订阅再读取，避免慢到的初始响应覆盖推送，卸载时注销。 */
export function useWorkSnapshot(bridge: DesktopBridgeApi) {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot>();
  const [error, setError] = useState('');
  const report = useCallback(
    (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    [],
  );
  useEffect(() => {
    let lastFailure: string | undefined;
    const proxyStore = attachVideoProxyStore(bridge.readVideoProxyIndex);
    const unsubscribe = subscribeWorkbench(
      bridge,
      (next) => {
        if (next.captureError && next.captureError !== lastFailure) report(next.captureError);
        lastFailure = next.captureError;
        proxyStore.update(next.videoProxies);
        setSnapshot(next);
      },
      report,
    );
    return () => {
      unsubscribe();
      proxyStore.dispose();
    };
  }, [bridge, report]);
  const send = useCallback(
    async (request: DesktopRequest) => {
      try {
        await bridge.dispatch(request);
        return true;
      } catch (e) {
        report(e);
        return false;
      }
    },
    [bridge, report],
  );
  return { snapshot, send, error, setError, report };
}
