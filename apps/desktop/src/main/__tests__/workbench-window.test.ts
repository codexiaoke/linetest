import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopBridgeApi } from '@linetest/contracts';
import { pcm16ToWav } from '../speech-gateway.js';

async function start(primary: boolean) {
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => primary,
    quit: vi.fn(),
    whenReady: vi.fn(async () => {}),
    setActivationPolicy: vi.fn(),
    focus: vi.fn(),
    dock: { show: vi.fn(async () => {}) },
  });
  const makeContents = () =>
    Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>(),
      mainFrame: { url: '' },
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    });
  const contents = makeContents();
  const focus = vi.fn();
  const restore = vi.fn();
  const subscribe = vi.fn<(broadcast: (snapshot: object) => void) => void>();
  const windows = new Map<unknown, BrowserWindow>();
  class BrowserWindow extends EventEmitter {
    constructor(readonly options: object) {
      super();
      windows.set(this.webContents, this);
    }
    static fromWebContents(sender: unknown) {
      return windows.get(sender);
    }
    webContents = windows.size ? makeContents() : contents;
    hide = vi.fn();
    showInactive = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setContentProtection = vi.fn();
    destroy = vi.fn(() => this.emit('closed'));
    async loadURL(url: string) {
      this.webContents.mainFrame.url = url;
    }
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
  const audio = { mimeType: 'audio/wav', bytes: pcm16ToWav(new Uint8Array(4), 8000) };
  const previewSpeechProfile = vi.fn(() => audio);
  const previewAudioPreset = vi.fn(() => audio);
  const handle =
    vi.fn<(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void>();
  const removeHandler = vi.fn();
  const exposeInMainWorld = vi.fn<(name: string, bridge: DesktopBridgeApi) => void>();
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    const fn = handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!fn) throw Error('缺少 IPC 处理器');
    return fn({ sender: contents, senderFrame: contents.mainFrame }, ...args);
  });
  const register = vi.fn<(key: string, run: () => void) => boolean>(() => true);
  const unregister = vi.fn();
  const dispatch = vi.fn(async () => {});
  const getSnapshot = vi.fn();
  vi.doMock('electron', () => ({
    app,
    BrowserWindow,
    nativeTheme: new EventEmitter(),
    dialog: {},
    globalShortcut: { register, unregister },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 10, y: 20, width: 1000, height: 800 } }) },
    ipcMain: { handle, removeHandler },
    ipcRenderer: { invoke },
    contextBridge: { exposeInMainWorld },
  }));
  vi.doMock('../workbench-controller.js', () => ({
    WorkbenchHostController: class {
      subscribe = subscribe;
      dispatch = dispatch;
      getSnapshot = getSnapshot;
      readAsset = readAsset;
      listCaptureWindows = listCaptureWindows;
      readCaptureEvents = readCaptureEvents;
      previewSpeechProfile = previewSpeechProfile;
      previewAudioPreset = previewAudioPreset;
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
    previewSpeechProfile,
    previewAudioPreset,
    exposeInMainWorld,
    invoke,
    audio,
    handle,
    removeHandler,
    windows,
    register,
    unregister,
    dispatch,
    getSnapshot,
  };
}
afterEach(() => {
  vi.doUnmock('electron');
  vi.doUnmock('../workbench-controller.js');
  vi.resetModules();
});

it('试听经过工作台主帧鉴权，预加载校验入参与 WAV 响应，退出时注销通道', async () => {
  const {
    app,
    contents,
    handle,
    removeHandler,
    exposeInMainWorld,
    invoke,
    audio,
    previewSpeechProfile,
    previewAudioPreset,
  } = await start(true);
  await import('../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  if (!bridge?.previewSpeechProfile || !bridge.previewAudioPreset) throw Error('缺少试听桥');
  const channels = ['workbench:preview-speech-profile', 'workbench:preview-audio-preset'];
  for (const channel of channels) {
    const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!handler) throw Error('缺少试听处理器');
    expect(() => handler({ sender: contents, senderFrame: { ...contents.mainFrame } })).toThrow(
      '拒绝',
    );
  }
  expect(previewSpeechProfile).not.toHaveBeenCalled();
  expect(previewAudioPreset).not.toHaveBeenCalled();
  await expect(bridge.previewSpeechProfile('', '示例')).rejects.toThrow();
  await expect(bridge.previewAudioPreset('sfx', 'cosmic_pad')).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  await expect(bridge.previewSpeechProfile('speech-test', '示例')).resolves.toEqual(audio);
  await expect(bridge.previewAudioPreset('bgm', 'cosmic_pad')).resolves.toEqual(audio);
  expect(previewSpeechProfile).toHaveBeenCalledExactlyOnceWith('speech-test', '示例');
  expect(previewAudioPreset).toHaveBeenCalledExactlyOnceWith('bgm', 'cosmic_pad');
  previewAudioPreset.mockReturnValueOnce({ ...audio, mimeType: 'audio/mpeg' });
  await expect(bridge.previewAudioPreset('sfx', 'pop')).rejects.toThrow('试听音频响应无效');
  app.emit('before-quit', { preventDefault() {} });
  for (const channel of channels) expect(removeHandler).toHaveBeenCalledWith(channel);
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
  const snapshot = { capture: { status: 'idle' } };
  broadcast(snapshot);
  expect(contents.send).toHaveBeenCalledWith('workbench:changed', snapshot);
  contents.isDestroyed.mockReturnValue(true);
  broadcast(snapshot);
  contents.isDestroyed.mockReturnValue(false);
  contents.mainFrame.url = 'about:blank';
  broadcast(snapshot);
  expect(contents.send).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
  if (process.platform === 'darwin') {
    expect(app.setActivationPolicy).toHaveBeenCalledWith('regular');
    expect(app.dock.show).toHaveBeenCalledOnce();
    expect(app.focus).toHaveBeenCalledWith({ steal: true });
  }
  focus.mockClear();
  app.emit('second-instance');
  expect(restore).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
  app.emit('activate');
  expect(restore).toHaveBeenCalledTimes(2);
  expect(focus).toHaveBeenCalledTimes(2);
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

it.each(['idle', 'before-quit'])(
  '拍摄中仅授权独立悬浮窗及其精确入口，%s 时回收窗口、快捷键并聚焦主窗',
  async (exit) => {
    const { app, subscribe, windows, handle, register, unregister, dispatch, getSnapshot } =
      await start(true);
    const main = [...windows.values()][0];
    const broadcast = subscribe.mock.calls[0]?.[0];
    const snapshot = handle.mock.calls.find(([name]) => name === 'workbench:snapshot')?.[1];
    if (!main || !broadcast || !snapshot) throw Error('缺少工作台入口');
    broadcast({ capture: { status: 'countdown' } });
    await Promise.resolve();
    const hud = [...windows.values()][1];
    if (!hud) throw Error('缺少悬浮窗');
    expect(hud.options).toMatchObject({
      x: 230,
      y: 686,
      width: 560,
      height: 112,
      show: false,
      transparent: true,
      frame: false,
    });
    expect(hud.setContentProtection).toHaveBeenCalledWith(true);
    expect(hud.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    expect(hud.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    expect(hud.showInactive).toHaveBeenCalledOnce();
    expect(main.hide).toHaveBeenCalledOnce();
    app.emit('window-all-closed');
    expect(app.quit).not.toHaveBeenCalled();
    const contents = hud.webContents,
      url = contents.mainFrame.url;
    expect(url).toBe(main.webContents.mainFrame.url + '?mode=capture-hud');
    const event = { sender: contents, senderFrame: contents.mainFrame };
    snapshot(event);
    expect(getSnapshot).toHaveBeenCalledOnce();
    expect(() => snapshot({ sender: contents, senderFrame: { ...contents.mainFrame } })).toThrow(
      '拒绝',
    );
    contents.mainFrame.url = main.webContents.mainFrame.url;
    expect(() => snapshot(event)).toThrow('拒绝');
    contents.send.mockClear();
    broadcast({ capture: { status: 'recording' } });
    expect(contents.send).not.toHaveBeenCalled();
    contents.mainFrame.url = url;
    broadcast({ capture: { status: 'recording' } });
    expect(contents.send).toHaveBeenCalledOnce();
    expect(windows.size).toBe(2);
    const keys = [
      'CommandOrControl+Shift+.',
      'CommandOrControl+Shift+R',
      'CommandOrControl+Shift+Escape',
    ];
    expect(register.mock.calls.map(([key]) => key)).toEqual(keys);
    for (const [, action] of register.mock.calls) action();
    expect(dispatch.mock.calls).toEqual([
      [{ type: 'stop_capture' }],
      [{ type: 'retake_capture' }],
      [{ type: 'cancel_capture' }],
    ]);
    main.show.mockClear();
    main.focus.mockClear();
    if (exit === 'idle') broadcast({ capture: { status: 'idle' } });
    else app.emit('before-quit', { preventDefault() {} });
    expect(unregister.mock.calls.flat()).toEqual(keys);
    expect(hud.destroy).toHaveBeenCalledOnce();
    expect(main.restore).toHaveBeenCalledOnce();
    expect(main.show).toHaveBeenCalledOnce();
    expect(main.focus).toHaveBeenCalledOnce();
    expect(() => snapshot(event)).toThrow('拒绝');
  },
);

it('已有应用占用部分按键时仍可开拍，结束时只注销已注册的快捷键', async () => {
  const { subscribe, register, unregister, windows } = await start(true);
  register.mockReturnValueOnce(false).mockImplementationOnce(() => {
    throw Error('无法注册');
  });
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const broadcast = subscribe.mock.calls[0]?.[0];
    if (!broadcast) throw Error('缺少快照订阅');
    broadcast({ capture: { status: 'recording' } });
    await Promise.resolve();
    expect([...windows.values()][1]?.showInactive).toHaveBeenCalledOnce();
    broadcast({ capture: { status: 'idle' } });
    expect(unregister).toHaveBeenCalledExactlyOnceWith('CommandOrControl+Shift+Escape');
  } finally {
    warning.mockRestore();
  }
});
