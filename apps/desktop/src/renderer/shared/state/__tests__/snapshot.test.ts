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

it('跨 IPC 复制的快照只更新流式正文，复用作品、历史和同条消息内的工具，不序列化', () => {
  const base = fixture('base');
  const tool = {
    kind: 'tool_call',
    title: '检查',
    toolCallId: 'call',
    status: 'completed',
  } as const;
  const stream = (text: string): WorkbenchSnapshot =>
    structuredClone({
      ...base,
      session: {
        ...base.session,
        messages: [
          ...base.session.messages,
          { id: 'tail', role: 'agent', items: [tool, { kind: 'text', text }] },
        ],
      },
    });
  const first = stream('正');
  const second = stream('正在');
  const receive = vi.fn<(snapshot: WorkbenchSnapshot) => void>();
  const bridge: DesktopBridgeApi = {
    getSnapshot: async () => base,
    dispatch: vi.fn(),
    subscribeSnapshot(push) {
      push(first);
      push(second);
      return vi.fn();
    },
  };
  const stringify = vi.spyOn(JSON, 'stringify');
  const close = subscribeWorkbench(bridge, receive, vi.fn());
  close();
  const count = stringify.mock.calls.length;
  stringify.mockRestore();
  expect(count).toBe(0);
  const next = receive.mock.lastCall?.[0];
  expect(next?.view).toBe(first.view);
  expect(next?.session.messages[0]).toBe(first.session.messages[0]);
  expect(next?.session.messages[1]?.items[0]).toBe(first.session.messages[1]?.items[0]);
  expect(next?.session.messages[1]).toEqual(second.session.messages[1]);
});
