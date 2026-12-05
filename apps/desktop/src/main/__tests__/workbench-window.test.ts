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
  class BrowserWindow extends EventEmitter {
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
  vi.doMock('electron', () => ({
    app,
    BrowserWindow,
    nativeTheme: new EventEmitter(),
    dialog: {},
    ipcMain: { handle: vi.fn() },
  }));
  vi.doMock('../workbench-controller.js', () => ({
    WorkbenchHostController: class {
      subscribe = subscribe;
      broadcast = vi.fn();
    },
  }));
  await import('../index.js');
  return { app, contents, focus, restore, subscribe };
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
