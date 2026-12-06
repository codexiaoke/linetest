import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

async function start(primary: boolean) {
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => primary,
    quit: vi.fn(),
    whenReady: vi.fn(async () => {}),
  });
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>(),
    mainFrame: { url: '' },
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  });
  const focus = vi.fn();
  const restore = vi.fn();
  const subscribe = vi.fn<(broadcast: (snapshot: object) => void) => void>();
  const windows = new Map<unknown, BrowserWindow>();
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      windows.set(contents, this);
    }
    static fromWebContents(sender: unknown) {
      return windows.get(sender);
    }
    webContents = contents;
    loadFile(path: string) {
      contents.mainFrame.url = pathToFileURL(path).href;
    }
    isDestroyed() {
      return false;
    }
    isMinimized() {
      return true;
    }
    focus = focus;
    restore = restore;
    show = vi.fn();
  }
  const readAsset = vi.fn(),
    listCaptureWindows = vi.fn(),
    readCaptureEvents = vi.fn();
  const handle =
    vi.fn<(channel: string, fn: (event: unknown, value?: unknown) => unknown) => void>();
  const removeHandler = vi.fn();
  vi.doMock('electron', () => ({
    app,
    BrowserWindow,
    nativeTheme: new EventEmitter(),
    dialog: {},
    ipcMain: { handle, removeHandler },
  }));
  vi.doMock('../workbench-controller.js', () => ({
    WorkbenchHostController: class {
      subscribe = subscribe;
      readAsset = readAsset;
      listCaptureWindows = listCaptureWindows;
      readCaptureEvents = readCaptureEvents;
      close = async () => {};
      broadcast = vi.fn();
    },
  }));
  await import('../index.js');
  return {
    app,
    contents,
    focus,
    restore,
    subscribe,
    readAsset,
    listCaptureWindows,
    readCaptureEvents,
    handle,
    removeHandler,
  };
}
afterEach(() => {
  vi.doUnmock('electron');
  vi.doUnmock('../workbench-controller.js');
  vi.resetModules();
});

it('工作台入口拒绝页面导航与新窗口，只向存活的工作台主帧广播，重复启动聚焦现有窗口', async () => {
  const { app, contents, focus, restore, subscribe } = await start(true);
  expect(contents.mainFrame.url).toContain('/renderer/renderer/index.html');
  const navigation = { preventDefault: vi.fn() };
  contents.emit('will-navigate', navigation);
  expect(navigation.preventDefault).toHaveBeenCalledOnce();
  expect(contents.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({ action: 'deny' });
  const broadcast = subscribe.mock.calls[0]?.[0];
  if (!broadcast) throw new Error('工作台尚未订阅快照');
  const snapshot = {};
  broadcast(snapshot);
  expect(contents.send).toHaveBeenCalledWith('workbench:changed', snapshot);
  contents.isDestroyed.mockReturnValue(true);
  broadcast(snapshot);
  contents.isDestroyed.mockReturnValue(false);
  contents.mainFrame.url = 'about:blank';
  broadcast(snapshot);
  expect(contents.send).toHaveBeenCalledOnce();
  app.emit('second-instance');
  expect(restore).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
});

it('第二个实例直接退出，工作台不会开始初始化', async () => {
  const { app, subscribe } = await start(false);
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.whenReady).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

it.each(['workbench:capture-windows', 'workbench:capture-events'])(
  '%s 只接收工作台主帧，退出时同步注销',
  async (channel) => {
    const { app, contents, handle, listCaptureWindows, readCaptureEvents, removeHandler } =
      await start(true);
    const invoke = handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!invoke) throw Error('缺少采集桥');
    expect(() => invoke({ sender: {}, senderFrame: contents.mainFrame }, 'id')).toThrow('拒绝');
    expect(() =>
      invoke({ sender: contents, senderFrame: { ...contents.mainFrame } }, 'id'),
    ).toThrow('拒绝');
    invoke({ sender: contents, senderFrame: contents.mainFrame }, 'id');
    if (channel === 'workbench:capture-windows')
      expect(listCaptureWindows).toHaveBeenCalledExactlyOnceWith();
    else expect(readCaptureEvents).toHaveBeenCalledExactlyOnceWith('id');
    contents.mainFrame.url = 'about:blank';
    expect(() => invoke({ sender: contents, senderFrame: contents.mainFrame }, 'id')).toThrow(
      '拒绝',
    );
    app.emit('before-quit', { preventDefault() {} });
    expect(removeHandler).toHaveBeenCalledWith(channel);
  },
);

it('媒体窄桥在调用宿主前核对发送窗口与主帧，退出时注销处理器', async () => {
  const { app, contents, handle, readAsset, removeHandler } = await start(true);
  const bridge = handle.mock.calls.find(([name]) => name === 'workbench:asset')?.[1];
  if (!bridge) throw Error('缺少媒体桥');
  for (const event of [
    { sender: {}, senderFrame: contents.mainFrame },
    { sender: contents, senderFrame: { ...contents.mainFrame } },
  ])
    expect(() => bridge(event, 'asset')).toThrow('拒绝');
  expect(readAsset).not.toHaveBeenCalled();
  bridge({ sender: contents, senderFrame: contents.mainFrame }, 'asset');
  expect(readAsset).toHaveBeenCalledExactlyOnceWith('asset');
  contents.mainFrame.url = 'about:blank';
  expect(() => bridge({ sender: contents, senderFrame: contents.mainFrame }, 'asset')).toThrow(
    '拒绝',
  );
  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith('workbench:asset');
});
