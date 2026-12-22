import { userError } from '../model/user-error.js';
import type { CreationDraft, Send } from '../model/workbench-view.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isOpenRequest, type DesktopBridgeApi, type WorkbenchSnapshot } from '@linetest/contracts';
import { shareSnapshot } from './snapshot-sharing.js';
import { attachVideoProxyStore } from './video-proxies.js';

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

/** 取消时表单通常仍在；另一次切换的快照可能在取消前或取消后才卸载它。 */
function recoverOnDetach(draft: CreationDraft | undefined, recover: (text: string) => void) {
  if (!draft) return;
  const { formDetached, initialPrompt } = draft;
  if (formDetached.aborted) recover(initialPrompt);
  else formDetached.addEventListener('abort', () => recover(initialPrompt), { once: true });
}

/** 每次挂载只订阅一次；先订阅再读取，避免慢到的初始响应覆盖推送，卸载时注销。 */
export function useWorkSnapshot(bridge: DesktopBridgeApi) {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot>();
  const [error, showError] = useState('');
  const [unsentPrompt, setUnsentPrompt] = useState<string>();
  const order = useRef({ issued: 0, settled: 0, openingError: false });
  // 所有错误和主动关闭共用顺序，不能让迟到的失败覆盖更新的提示。
  const display = useCallback((id: number, message: string, openingError = false) => {
    if (id < order.current.settled) return;
    order.current.settled = id;
    order.current.openingError = openingError;
    showError(message);
  }, []);
  const setError = useCallback(
    (message: string) => {
      display(++order.current.issued, message);
    },
    [display],
  );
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
  const send = useCallback<Send>(
    async (request, creation) => {
      const progress = order.current;
      const id = ++progress.issued;
      try {
        const result = await bridge.dispatch(request);
        if (!isOpenRequest(request)) return true;
        // 次序只约束错误条；本次是否打开由主进程决定，取消保留原提示。
        if (id >= progress.settled) {
          progress.settled = id;
          if (result?.opened && progress.openingError) display(id, '');
        }
        if (!result?.opened) {
          recoverOnDetach(creation, setUnsentPrompt);
          return false;
        }
        const text = creation?.initialPrompt;
        if (request.type === 'create_work' && text?.trim() && 'workId' in result.target) {
          // 新建表单会随路由卸载。首句独立派发，失败时在窗口内保留原文供复制。
          void bridge
            .dispatch({ type: 'send_prompt', text, expectedWork: result.target })
            .catch((error) => {
              setUnsentPrompt(text);
              display(id, userError(error));
            });
        }
        return true;
      } catch (e) {
        recoverOnDetach(creation, setUnsentPrompt);
        display(id, userError(e), isOpenRequest(request));
        return false;
      }
    },
    [bridge, display],
  );
  return { snapshot, send, error, setError, report, unsentPrompt, setUnsentPrompt };
}
