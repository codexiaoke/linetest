import { userError } from '../model';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopBridgeApi, DesktopRequest, WorkbenchSnapshot } from '@linetest/contracts';
import { workKey } from './editor-session';
import { shareSnapshot } from './snapshot-sharing';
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
  let previous: WorkbenchSnapshot | undefined;
  function accept(next: WorkbenchSnapshot) {
    if (!active) return;
    previous = previous ? shareSnapshot(previous, next) : next;
    receive(previous);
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
    previous = undefined;
    unsubscribe?.();
  };
}
const OPENING = new Set<DesktopRequest['type']>([
  'open_work',
  'create_work',
  'open_course',
  'create_course',
]);

/** 取消目录或中断确认也会正常返回，须对照快照确认真的切换，否则不能清错或把首句发给旧作品。 */
function switched(
  request: DesktopRequest,
  before: WorkbenchSnapshot | undefined,
  { view, course }: WorkbenchSnapshot,
) {
  const directory = 'directory' in request ? request.directory : undefined;
  if (request.type === 'open_course' || request.type === 'create_course') {
    const opened = course?.courseDirectory;
    return Boolean(opened) && (opened === directory || opened !== before?.course?.courseDirectory);
  }
  if (request.type === 'open_work' && view.status !== 'empty' && view.workDirectory === directory)
    return true;
  return view.status === 'base' && workKey(view) !== workKey(before?.view);
}

/** 每次挂载只订阅一次；先订阅再读取，避免慢到的初始响应覆盖推送，卸载时注销。 */
export function useWorkSnapshot(bridge: DesktopBridgeApi) {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot>();
  const [error, showError] = useState('');
  const opening = useRef({ issued: 0, settled: 0, ownsError: false });
  // 请求发出时的画面作为对照，用引用读取，避免每次推送都更换 send。
  const latest = useRef<WorkbenchSnapshot>(undefined);
  latest.current = snapshot;
  const setError = useCallback((message: string) => {
    opening.current.ownsError = false;
    showError(message);
  }, []);
  const report = useCallback((e: unknown) => setError(userError(e)), [setError]);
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
      const progress = opening.current;
      const before = latest.current;
      const id = OPENING.has(request.type) ? ++progress.issued : 0;
      try {
        await bridge.dispatch(request);
        if (!id) return true;
        if (!switched(request, before, await bridge.getSnapshot()) || id < progress.settled)
          return false;
        progress.settled = id;
        if (progress.ownsError) setError('');
        return true;
      } catch (e) {
        // 只比较打开请求的完成顺序。其他来源即使报错文案相同，也不能被成功打开清除。
        if (!id) report(e);
        else if (id > progress.settled) {
          progress.settled = id;
          progress.ownsError = true;
          showError(userError(e));
        }
        return false;
      }
    },
    [bridge, report, setError],
  );
  return { snapshot, send, error, setError, report };
}
