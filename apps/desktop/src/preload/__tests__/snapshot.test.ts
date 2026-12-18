import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkbenchSnapshotSchema, type DesktopBridgeApi } from '@linetest/contracts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('electron');
  vi.resetModules();
});

async function subscribe() {
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: vi.fn().mockResolvedValue(undefined),
  });
  const exposeInMainWorld = vi.fn<(key: string, api: DesktopBridgeApi) => void>();
  vi.doMock('electron', () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }));
  await import('../index.js');
  const bridge = exposeInMainWorld.mock.calls.find(([key]) => key === 'linetest')?.[1];
  if (!bridge) throw Error('未安装预加载桥');
  vi.useFakeTimers();
  const listener = vi.fn();
  const off = bridge.subscribeSnapshot(listener);
  const send = (undoCount: number) =>
    ipcRenderer.emit(
      'workbench:changed',
      {},
      {
        view: { status: 'empty' },
        undoCount,
        redoCount: 0,
        jobs: [],
        uiTheme: 'dark',
        session: { connection: { status: 'disconnected' }, configOptions: [], messages: [] },
      },
    );
  return { listener, send, off, bridge };
}

it('跨任务连续推送只校验和交付最后一份，持续推送不会推迟原定交付', async () => {
  const { listener, send, off } = await subscribe();
  const parse = vi.spyOn(WorkbenchSnapshotSchema, 'parse');
  for (let i = 0; i < 100; i++) send(i);
  vi.advanceTimersByTime(15);
  send(100);
  expect(parse).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(parse).toHaveBeenCalledOnce();
  expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ undoCount: 100 }));
  send(101);
  vi.advanceTimersByTime(16);
  expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ undoCount: 101 }));
  off();
});

it('注销时清空待校验快照，后续推送也不再接收', async () => {
  const { listener, send, off } = await subscribe();
  const parse = vi.spyOn(WorkbenchSnapshotSchema, 'parse');
  send(1);
  off();
  expect(send(2)).toBe(false);
  vi.runAllTimers();
  expect(parse).not.toHaveBeenCalled();
  expect(listener).not.toHaveBeenCalled();
});

it('个人模板目录变化在选择器继续前交付最新快照，原有帧计时器不会重复交付', async () => {
  const { listener, send, off, bridge } = await subscribe();
  send(1);
  send(2);
  await bridge.dispatch({ type: 'refresh_template_catalog', guidesOnly: true });
  expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ undoCount: 2 }));
  vi.advanceTimersByTime(16);
  expect(listener).toHaveBeenCalledOnce();
  send(3);
  off();
  await bridge.dispatch({ type: 'refresh_template_catalog', guidesOnly: true });
  expect(listener).toHaveBeenCalledOnce();
});
