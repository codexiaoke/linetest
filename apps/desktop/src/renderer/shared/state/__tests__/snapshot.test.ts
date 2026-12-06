import { expect, it, vi } from 'vitest';
import type { WorkbenchSnapshot, DesktopBridgeApi } from '@linetest/contracts';
import { subscribeWorkbench } from '../useWorkSnapshot';
import { fixture } from '../../testing/fixture';

it('先到的推送优先于初始请求，切换外观复用作品投影，卸载后忽略迟到响应', async () => {
  let resolveInitial: (value: WorkbenchSnapshot) => void = () => {
    throw Error('尚未初始化');
  };
  const initial = new Promise<WorkbenchSnapshot>((resolve) => {
      resolveInitial = resolve;
    }),
    off = vi.fn(),
    receive = vi.fn<(next: WorkbenchSnapshot) => void>(),
    report = vi.fn();
  let push: (snapshot: WorkbenchSnapshot) => void = () => {
    throw Error('订阅尚未安装');
  };
  const bridge: DesktopBridgeApi = {
    getSnapshot: () => initial,
    dispatch: async () => {},
    subscribeSnapshot(listener) {
      push = listener;
      return off;
    },
  };
  const close = subscribeWorkbench(bridge, receive, report),
    base = fixture('base');
  push(base);
  resolveInitial(fixture('empty'));
  await initial;
  expect(receive).toHaveBeenCalledTimes(1);
  push(fixture('base', 'light'));
  const next = receive.mock.lastCall?.[0];
  expect(next?.view).toBe(base.view);
  expect(next?.uiTheme).toBe('light');
  close();
  push(fixture('preview'));
  expect(off).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledTimes(2);
  expect(report).not.toHaveBeenCalled();
});
