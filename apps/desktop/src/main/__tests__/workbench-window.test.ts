import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import type { CaptureState, DesktopBridgeApi, WorkbenchSnapshot } from '@linetest/contracts';
import type { MenuItemConstructorOptions, NotificationConstructorOptions } from 'electron';
import { fixture } from '../../renderer/shared/testing/fixture.js';
import type { WorkbenchHostController } from '../workbench-controller.js';
import { pcm16ToWav } from '../speech-gateway.js';

const idle = fixture('empty');
const captureTarget = {
  windowId: 1,
  windowTitle: '合成窗口',
  autoCursor: true,
  autoZoom: false,
};
function captureSnapshot(capture: CaptureState): WorkbenchSnapshot {
  return { ...idle, capture };
}

type DesktopOptions = NonNullable<ConstructorParameters<typeof WorkbenchHostController>[0]>;

type SubscribeDesktopAction = (listener: (action: string) => void) => () => void;

async function start(
  primary: boolean,
  { withTray = false, initial = idle, isPackaged = false } = {},
) {
  vi.stubEnv('LINETEST_OPEN_WORK', '');
  const didQuit = vi.fn();
  const windowCloseEvent = { preventDefault: vi.fn() };
  const app = Object.assign(new EventEmitter(), {
    isPackaged,
    requestSingleInstanceLock: () => primary,
    quit: vi.fn(() => {
      const request = { preventDefault: vi.fn() };
      app.emit('before-quit', request);
      if (request.preventDefault.mock.calls.length) return;
      for (const window of windows.values())
        if (!window.isDestroyed()) window.close(windowCloseEvent);
      didQuit();
    }),
    whenReady: vi.fn(async () => {}),
    setActivationPolicy: vi.fn(),
    focus: vi.fn(),
    dock: { show: vi.fn(async () => {}), bounce: vi.fn() },
  });
  const makeContents = () =>
    Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn<(handler: () => { action: string }) => void>(),
      mainFrame: { url: '' },
      getZoomLevel: vi.fn(() => 1.5),
      setZoomLevel: vi.fn(),
      isDestroyed: vi.fn(() => false),
      send: vi.fn(),
    });
  const contents = makeContents();
  const focus = vi.fn();
  const restore = vi.fn();
  const unsubscribe = vi.fn();
  const listeners: ((snapshot: WorkbenchSnapshot) => void)[] = [];
  const subscribe = vi.fn((listener: (snapshot: WorkbenchSnapshot) => void) => {
    listeners.push(listener);
    return unsubscribe;
  });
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
    private visible = true;
    private destroyed = false;
    hide = vi.fn(() => (this.visible = false));
    showInactive = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setContentProtection = vi.fn();
    setBackgroundColor = vi.fn();
    setTitleBarOverlay = vi.fn();
    setMenuBarVisibility = vi.fn();
    isFullScreen = vi.fn(() => false);
    setFullScreen = vi.fn();
    destroy = vi.fn(() => {
      this.destroyed = true;
      this.emit('closed');
    });
    close(event = { preventDefault: vi.fn() }) {
      this.emit('close', event);
      if (!event.preventDefault.mock.calls.length) this.destroy();
      return event;
    }
    async loadURL(url: string) {
      this.webContents.mainFrame.url = url;
    }
    loadFile(path: string) {
      this.webContents.mainFrame.url = pathToFileURL(path).href;
    }
    isDestroyed() {
      return this.destroyed;
    }
    isVisible() {
      return this.visible;
    }
    isFocused = vi.fn(() => this.visible);
    isMinimized() {
      return true;
    }
    focus = focus;
    restore = restore;
    show = vi.fn(() => (this.visible = true));
  }
  const readAsset = vi.fn(),
    readAssetUnderstanding = vi.fn(),
    readVideoProxyIndex = vi.fn(),
    reportProxyDecodeFailure = vi.fn(async () => {}),
    resolveMediaStream = vi.fn(async () => ({ status: 'not_found' as const })),
    listCaptureWindows = vi.fn(),
    readCaptureEvents = vi.fn();
  const registerSchemesAsPrivileged = vi.fn();
  const protocolHandle = vi.fn();
  const protocolUnhandle = vi.fn();
  const fromPartition = vi.fn(() => ({
    protocol: { handle: protocolHandle, unhandle: protocolUnhandle },
  }));
  const audio = { mimeType: 'audio/wav', bytes: pcm16ToWav(new Uint8Array(4), 8000) };
  const recognizeVoice = vi.fn(async () => '慢一点');
  const previewSpeechProfile = vi.fn<() => unknown>(() => audio);
  const previewAudioPreset = vi.fn(() => audio);
  const handle =
    vi.fn<(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void>();
  const removeHandler = vi.fn();
  const exposeInMainWorld =
    vi.fn<(name: string, bridge: DesktopBridgeApi | SubscribeDesktopAction) => void>();
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    const fn = handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!fn) throw Error('缺少 IPC 处理器');
    return fn({ sender: contents, senderFrame: contents.mainFrame }, ...args);
  });
  const register = vi.fn<(key: string, run: () => void) => boolean>(() => true);
  const unregister = vi.fn();
  const dispatch = vi.fn<(request: unknown) => Promise<void>>().mockResolvedValue(undefined);
  const getSnapshot = vi.fn(() => initial);
  const broadcast = (snapshot: WorkbenchSnapshot) => {
    getSnapshot.mockReturnValue(snapshot);
    for (const listener of listeners) listener(snapshot);
  };
  const closeHost = vi.fn(async () => {});
  const ipcRenderer = Object.assign(new EventEmitter(), { invoke });
  const setTemplateImage = vi.fn();
  const createFromPath = vi.fn<(path: string) => object>(() => ({ setTemplateImage }));
  const setContextMenu = vi.fn<(template: MenuItemConstructorOptions[]) => void>();
  const destroyTray = vi.fn();
  const setTitle = vi.fn();
  class Tray {
    setToolTip = vi.fn();
    setTitle = setTitle;
    setContextMenu = setContextMenu;
    destroy = destroyTray;
  }
  const notices: Notification[] = [];
  class Notification extends EventEmitter {
    static isSupported = () => true;
    show = vi.fn();
    close = vi.fn(() => this.emit('close'));
    constructor(readonly options: NotificationConstructorOptions) {
      super();
      notices.push(this);
    }
  }
  const showItemInFolder = vi.fn();
  const openPath = vi.fn<(directory: string) => Promise<string>>().mockResolvedValue('');
  const hostOptions = vi.fn<(options: DesktopOptions) => void>();
  const showMessageBox = vi.fn().mockResolvedValue({ response: 0 });
  const setApplicationMenu = vi.fn();
  vi.doMock('electron', () => ({
    app,
    BrowserWindow,
    nativeTheme: new EventEmitter(),
    protocol: { registerSchemesAsPrivileged },
    session: { fromPartition },
    dialog: { showMessageBox },
    globalShortcut: { register, unregister },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 10, y: 20, width: 1000, height: 800 } }) },
    ipcMain: { handle, removeHandler },
    ipcRenderer,
    contextBridge: { exposeInMainWorld },
    // 启动时总会设置应用菜单（macOS 中文菜单 / 非 macOS 清空菜单）；托盘用例再覆盖同名导出。
    Menu: {
      buildFromTemplate: (template: MenuItemConstructorOptions[]) => template,
      setApplicationMenu,
    },
    ...(withTray && {
      Tray,
      Notification,
      nativeImage: { createFromPath },
      Menu: {
        buildFromTemplate: (template: MenuItemConstructorOptions[]) => template,
        setApplicationMenu,
      },
      shell: { openPath, showItemInFolder },
    }),
  }));
  vi.doMock('../workbench-controller.js', () => ({
    WorkbenchHostController: class {
      constructor(options: DesktopOptions) {
        hostOptions(options);
      }
      subscribe = subscribe;
      dispatch = dispatch;
      getSnapshot = getSnapshot;
      readAsset = readAsset;
      readAssetUnderstanding = readAssetUnderstanding;
      readVideoProxyIndex = readVideoProxyIndex;
      reportProxyDecodeFailure = reportProxyDecodeFailure;
      resolveMediaStream = resolveMediaStream;
      listCaptureWindows = listCaptureWindows;
      readCaptureEvents = readCaptureEvents;
      recognizeVoice = recognizeVoice;
      previewSpeechProfile = previewSpeechProfile;
      previewAudioPreset = previewAudioPreset;
      close = closeHost;
      broadcast = () => broadcast(initial);
    },
  }));
  const cleanVoiceRecordings = vi.fn(async () => {});
  vi.doMock('../voice-input.js', () => ({ cleanVoiceRecordings }));
  await import('../index.js');
  // 首个窗口要等异常退出残留清理完毕后才创建。
  if (primary) await vi.waitFor(() => expect(contents.mainFrame.url).not.toBe(''), { interval: 1 });
  return {
    app,
    didQuit,
    windowCloseEvent,
    contents,
    focus,
    restore,
    subscribe,
    broadcast,
    unsubscribe,
    readAsset,
    readAssetUnderstanding,
    readVideoProxyIndex,
    reportProxyDecodeFailure,
    resolveMediaStream,
    registerSchemesAsPrivileged,
    fromPartition,
    protocolHandle,
    protocolUnhandle,
    listCaptureWindows,
    readCaptureEvents,
    recognizeVoice,
    cleanVoiceRecordings,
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
    closeHost,
    createFromPath,
    setTemplateImage,
    setContextMenu,
    setApplicationMenu,
    setTitle,
    destroyTray,
    notices,
    showItemInFolder,
    openPath,
    hostOptions,
    showMessageBox,
    ipcRenderer,
  };
}
afterEach(() => {
  vi.doUnmock('electron');
  vi.doUnmock('../voice-input.js');
  vi.doUnmock('../workbench-controller.js');
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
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
  if (typeof bridge !== 'object' || !bridge.previewSpeechProfile || !bridge.previewAudioPreset)
    throw Error('缺少试听桥');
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
  previewSpeechProfile.mockReturnValueOnce({ reason: 'auth' });
  await expect(bridge.previewSpeechProfile('speech-test')).resolves.toEqual({ reason: 'auth' });
  for (const malformed of [
    { reason: 'raw-response' },
    { reason: 'auth', message: 'raw-response' },
  ]) {
    previewSpeechProfile.mockReturnValueOnce(malformed);
    await expect(bridge.previewSpeechProfile('speech-test')).rejects.toThrow();
  }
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
  const snapshot = idle;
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
  await Promise.resolve();
  expect(restore).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
  app.emit('activate');
  await Promise.resolve();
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
    broadcast(captureSnapshot({ ...captureTarget, status: 'countdown', remainingSeconds: 3 }));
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
    const recording = captureSnapshot({ ...captureTarget, status: 'recording', startedAtMs: 0 });
    broadcast(recording);
    expect(contents.send).not.toHaveBeenCalled();
    contents.mainFrame.url = url;
    broadcast(recording);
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
    if (exit === 'idle') broadcast(idle);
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
    broadcast(captureSnapshot({ ...captureTarget, status: 'recording', startedAtMs: 0 }));
    await Promise.resolve();
    expect([...windows.values()][1]?.showInactive).toHaveBeenCalledOnce();
    broadcast(idle);
    expect(unregister).toHaveBeenCalledExactlyOnceWith('CommandOrControl+Shift+Escape');
  } finally {
    warning.mockRestore();
  }
});

function clickTrayItem(
  menu: MenuItemConstructorOptions[] | undefined,
  label: string,
  parent?: string,
) {
  const items = parent ? menu?.find((item) => item.label === parent)?.submenu : menu;
  const action = Array.isArray(items) && items.find((item) => item.label === label)?.click;
  if (!action) throw Error('缺少托盘操作 ' + label);
  Reflect.apply(action, undefined, []);
}

it('中断确认先恢复并聚焦工作台，默认和取消均留下，只有第二个按钮允许切换', async () => {
  const { app, windows, hostOptions, showMessageBox } = await start(true);
  const main = [...windows.values()][0];
  const confirm = hostOptions.mock.lastCall?.[0].confirmInterruptWork;
  if (!main || !confirm) throw Error('缺少工作台或中断确认回调');
  main.hide();
  main.focus.mockClear();
  const work = { title: '示例', reasons: ['导演正在工作', '正在导出 63%'] };
  expect(await confirm(work)).toBe('stay');
  expect(main.isVisible()).toBe(true);
  expect(main.restore).toHaveBeenCalledBefore(showMessageBox);
  expect(main.focus).toHaveBeenCalledBefore(showMessageBox);
  expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(main, {
    type: 'warning',
    title: '《示例》还没做完',
    message: process.platform === 'darwin' ? '《示例》还没做完' : '导演正在工作\n正在导出 63%',
    detail:
      process.platform === 'darwin'
        ? '导演正在工作\n正在导出 63%\n\n切换后这些会被中断，导出需要重新开始。'
        : '切换后这些会被中断，导出需要重新开始。',
    buttons: ['留下', '中断并切换'],
    defaultId: 0,
    cancelId: 0,
  });
  showMessageBox.mockResolvedValueOnce({ response: 1 });
  expect(await confirm(work)).toBe('interrupt');
  app.quit();
});

it('关闭时隐藏工作台并保留录屏，应用激活和托盘动作复用现有窗口', async () => {
  const initial = {
    ...fixture('base'),
    recentWorks: [{ title: '合成作品', path: '/synthetic/work' }],
  };
  const {
    app,
    windows,
    broadcast,
    setTitle,
    createFromPath,
    setTemplateImage,
    setContextMenu,
    dispatch,
    closeHost,
    notices,
    didQuit,
  } = await start(true, { withTray: true, initial });
  const main = [...windows.values()][0];
  if (!main) throw Error('缺少主窗口');
  const staleMenu = setContextMenu.mock.lastCall?.[0];
  const click = (label: string, parent?: string) =>
    clickTrayItem(setContextMenu.mock.lastCall?.[0], label, parent);
  expect(createFromPath).toHaveBeenCalledWith(expect.stringMatching(/trayTemplate\.png$/));
  expect(setTemplateImage).toHaveBeenCalledExactlyOnceWith(true);
  expect(setContextMenu).toHaveBeenCalledOnce();
  expect(main.close().preventDefault).toHaveBeenCalledOnce();
  expect(main.hide).toHaveBeenCalledOnce();
  expect(app.quit).not.toHaveBeenCalled();
  expect(closeHost).not.toHaveBeenCalled();

  app.emit('activate');
  await vi.waitFor(() => expect(main.isVisible()).toBe(true));
  expect(main.restore).toHaveBeenCalledOnce();
  const startedAtMs = Date.now() - 5000;
  broadcast({ ...initial, capture: { ...captureTarget, status: 'recording', startedAtMs } });
  const hud = [...windows.values()][1];
  if (!hud) throw Error('缺少录屏悬浮窗');
  expect(main.close().preventDefault).toHaveBeenCalledOnce();
  expect(hud.isDestroyed()).toBe(false);
  expect(setTitle).toHaveBeenLastCalledWith('● 00:05');
  expect(app.quit).not.toHaveBeenCalled();
  await Promise.resolve();
  main.focus.mockClear();
  hud.showInactive.mockClear();
  app.emit('activate');
  app.emit('second-instance');
  await Promise.resolve();
  expect(hud.showInactive).toHaveBeenCalledTimes(2);
  expect(main.focus).not.toHaveBeenCalled();
  expect(main.isVisible()).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  // 已展开的旧菜单也交给宿主按点击时的作品状态确认。
  clickTrayItem(staleMenu, '合成作品', '最近作品');
  await vi.waitFor(() =>
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      type: 'open_work',
      directory: '/synthetic/work',
    }),
  );
  dispatch.mockClear();
  click('打开主窗口');
  click('停止录屏');
  click('取消录屏');
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  expect(main.isVisible()).toBe(true);
  expect(windows.size).toBe(2);
  expect(dispatch.mock.calls).toEqual([[{ type: 'stop_capture' }], [{ type: 'cancel_capture' }]]);
  expect(hud.isDestroyed()).toBe(false);

  broadcast(initial);
  expect(notices).toHaveLength(0);
  click('快速开始录屏');
  click('偏好设置…');
  click('检查更新…');
  click('合成作品', '最近作品');
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(4));
  expect(dispatch.mock.calls.slice(2)).toEqual([
    [{ type: 'check_for_updates' }],
    [{ type: 'open_work', directory: '/synthetic/work' }],
  ]);
  expect(main.webContents.send).toHaveBeenCalledWith('workbench:desktop-action', 'start_capture');
  expect(main.webContents.send).toHaveBeenCalledWith('workbench:desktop-action', 'open_settings');
  expect(main.webContents.mainFrame.url).toMatch(/\/renderer\/renderer\/index\.html$/);
  expect(windows.size).toBe(2);
  app.quit();
  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
});

it.each(['关闭主窗', '系统退出', '托盘退出'])('%s 完整清理托盘、通知对象与宿主', async (source) => {
  const initial = {
    ...idle,
    desktopPrefs: { ...idle.desktopPrefs, closeToTray: source !== '关闭主窗' },
  };
  const {
    app,
    didQuit,
    windows,
    windowCloseEvent,
    closeHost,
    unsubscribe,
    setContextMenu,
    destroyTray,
  } = await start(true, { withTray: true, initial });
  const { NotificationManager } = await import('../notification-manager.js');
  const disposeNotification = vi.spyOn(NotificationManager.prototype, 'dispose');
  const main = [...windows.values()][0];
  if (!main) throw Error('缺少主窗口');
  if (source === '托盘退出') clickTrayItem(setContextMenu.mock.lastCall?.[0], '退出 Linetest');
  else if (source === '系统退出') app.quit();
  else expect(main.close().preventDefault).not.toHaveBeenCalled();

  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
  expect(windowCloseEvent.preventDefault).not.toHaveBeenCalled();
  expect(main.isDestroyed()).toBe(true);
  expect(main.hide).not.toHaveBeenCalled();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(destroyTray).toHaveBeenCalledOnce();
  expect(disposeNotification).toHaveBeenCalledOnce();
  expect(closeHost).toHaveBeenCalledOnce();
});

it('后台通知定位到更新设置和导出文件，文件移走或被替换时仅唤回工作台', async () => {
  const initial = fixture('base');
  const { app, windows, subscribe, notices, showItemInFolder, didQuit } = await start(true, {
    withTray: true,
    initial,
  });
  const main = [...windows.values()][0];
  const broadcast = subscribe.mock.calls[0]?.[0];
  if (!main || !broadcast) throw Error('缺少主窗口或快照订阅');
  const available = {
    ...initial,
    updateState: {
      status: 'available',
      checkedAt: '2026-12-09',
      source: 'github',
      latestVersion: '0.2.0',
      downloadUrl: 'https://example.test/download',
      canAutoInstall: false,
    },
  } satisfies WorkbenchSnapshot;
  broadcast(available);
  expect(notices).toHaveLength(0);
  main.close();
  broadcast(available);
  expect(notices).toHaveLength(0);
  broadcast({ ...available, updateState: { ...available.updateState, latestVersion: '0.3.0' } });
  expect(notices[0]?.options.title).toBe('发现 Linetest 新版本 v0.3.0');
  expect(notices[0]?.show).toHaveBeenCalledOnce();
  if (process.platform === 'darwin') expect(app.dock.bounce).toHaveBeenCalledWith('informational');
  notices[0]?.emit('click');
  await vi.waitFor(() =>
    expect(main.webContents.send).toHaveBeenCalledWith('workbench:desktop-action', 'open_settings'),
  );
  expect(main.isVisible()).toBe(true);

  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'lt-export-notice-'));
  try {
    const outputPath = join(root, 'test.mp4');
    const missing = join(root, 'missing.mp4');
    const directory = join(root, 'directory.mp4');
    const symlink = join(root, 'symlink.mp4');
    writeFileSync(outputPath, 'fixture');
    writeFileSync(missing, 'fixture');
    mkdirSync(directory);
    symlinkSync(outputPath, symlink);
    for (const [index, path] of [outputPath, missing, directory, symlink].entries()) {
      main.close();
      const job = { kind: 'export', id: 'export-' + index, title: '合成导出' } as const;
      broadcast({ ...initial, jobs: [{ ...job, state: { status: 'running', progress: 0.5 } }] });
      broadcast({
        ...initial,
        jobs: [{ ...job, state: { status: 'completed', outputPath: path } }],
      });
      const notice = notices[index + 1];
      expect(notice?.options.title).toBe('成片导出完成');
      if (path === missing) rmSync(missing);
      notice?.emit('click');
      await Promise.resolve();
      expect(main.isVisible()).toBe(true);
      expect(notice?.close).toHaveBeenCalledOnce();
      expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(outputPath);
    }
  } finally {
    app.quit();
    await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
    rmSync(root, { recursive: true, force: true });
  }
});

it('原生通知按容量持有，淘汰、关闭、失败、超时和退出时立即释放', async () => {
  vi.useFakeTimers();
  const initial = fixture('base');
  const { app, windows, broadcast, notices, didQuit } = await start(true, {
    withTray: true,
    initial,
  });
  const main = [...windows.values()][0];
  if (!main) throw Error('缺少主窗口');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  main.close();
  for (let minor = 1; minor <= 17; minor++) {
    broadcast({
      ...initial,
      updateState: {
        status: 'available',
        checkedAt: '2026-12-09',
        source: 'github',
        latestVersion: `0.${minor}.0`,
        downloadUrl: 'https://example.test/download',
        canAutoInstall: false,
      },
    });
  }
  expect(notices).toHaveLength(17);
  expect(notices[0]?.close).toHaveBeenCalledOnce();
  expect(notices[16]?.close).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(16);
  notices[0]?.emit('click');
  await Promise.resolve();
  expect(main.isVisible()).toBe(false);
  notices[1]?.emit('close');
  expect(notices[1]?.close).toHaveBeenCalledOnce();
  notices[2]?.emit('failed', {}, '系统拒绝展示');
  expect(warn).toHaveBeenCalledExactlyOnceWith('显示桌面通知失败', '系统拒绝展示');
  expect(notices[2]?.close).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30_000);
  expect(vi.getTimerCount()).toBe(0);
  for (const notice of notices) expect(notice.close).toHaveBeenCalledOnce();

  broadcast({
    ...initial,
    updateState: {
      status: 'available',
      checkedAt: '2026-12-09',
      source: 'github',
      latestVersion: '1.0.0',
      downloadUrl: 'https://example.test/download',
      canAutoInstall: false,
    },
  });
  expect(notices[17]?.close).not.toHaveBeenCalled();
  app.quit();
  expect(notices[17]?.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
});

it('交给系统文件管理器前重新拒绝目录软链、祖先软链及文件', async () => {
  const { app, didQuit, openPath, hostOptions } = await start(true, { withTray: true });
  const open = hostOptions.mock.lastCall?.[0].openPathInExplorer;
  if (!open) throw Error('缺少文件管理器入口');
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'lt-skill-open-'));
  try {
    const target = join(root, 'skills');
    const child = join(target, 'director');
    mkdirSync(child, { recursive: true });
    const link = join(root, 'link');
    const file = join(root, 'file');
    symlinkSync(target, link);
    writeFileSync(file, 'fixture');
    for (const path of [link, join(link, 'director'), file]) {
      await expect(open(path)).rejects.toThrow('技能目录已变化');
    }
    await open(child);
    expect(openPath).toHaveBeenCalledExactlyOnceWith(child);
  } finally {
    app.quit();
    await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
    rmSync(root, { recursive: true, force: true });
  }
});

it('预加载只转发预定义的原生动作，并保留首个快照前收到的操作', async () => {
  const { ipcRenderer, exposeInMainWorld } = await start(true);
  await import('../../preload/index.js');
  const subscribe = exposeInMainWorld.mock.calls.find(
    ([name]) => name === 'subscribeLinetestDesktopAction',
  )?.[1];
  if (typeof subscribe !== 'function') throw Error('缺少原生菜单订阅');
  ipcRenderer.emit('workbench:desktop-action', {}, 'open_settings');
  ipcRenderer.emit('workbench:desktop-action', {}, 'file:///synthetic');
  const listener = vi.fn();
  const unsubscribe = subscribe(listener);
  expect(listener).toHaveBeenCalledExactlyOnceWith('open_settings');
  ipcRenderer.emit('workbench:desktop-action', {}, 'start_capture');
  expect(listener).toHaveBeenLastCalledWith('start_capture');
  unsubscribe();
  ipcRenderer.emit('workbench:desktop-action', {}, 'open_settings');
  expect(listener).toHaveBeenCalledTimes(2);
});

it('在 app ready 前声明只读媒体特权协议，仅在工作台专用会话注册并在退出时注销，代理索引桥经主帧鉴权', async () => {
  const {
    app,
    contents,
    windows,
    handle,
    removeHandler,
    exposeInMainWorld,
    readVideoProxyIndex,
    reportProxyDecodeFailure,
    registerSchemesAsPrivileged,
    fromPartition,
    protocolHandle,
    protocolUnhandle,
  } = await start(true);
  expect(registerSchemesAsPrivileged).toHaveBeenCalledExactlyOnceWith([
    {
      scheme: 'linetest-media',
      privileges: {
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
  const main = [...windows.values()][0];
  expect(main?.options).toMatchObject({
    webPreferences: { partition: 'linetest-workbench' },
  });
  expect(fromPartition).toHaveBeenCalledExactlyOnceWith('linetest-workbench');
  expect(protocolHandle).toHaveBeenCalledExactlyOnceWith('linetest-media', expect.any(Function));

  await import('../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  if (typeof bridge !== 'object' || !bridge.readVideoProxyIndex) throw Error('缺少代理索引桥');
  const ipcHandler = handle.mock.calls.find(
    ([name]) => name === 'workbench:video-proxy-index',
  )?.[1];
  if (!ipcHandler) throw Error('缺少代理索引处理器');
  expect(() =>
    ipcHandler({ sender: contents, senderFrame: { ...contents.mainFrame } }, 'vid-1'),
  ).toThrow('拒绝');

  const validIndex = {
    version: 2 as const,
    sourceSha256: 'a'.repeat(64),
    proxySizeBytes: 512,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: 60_000 as const,
    sourceFrameTicks: [0, 2000],
  };
  readVideoProxyIndex.mockResolvedValueOnce(validIndex);
  await expect(bridge.readVideoProxyIndex('vid-1')).resolves.toEqual(validIndex);
  expect(readVideoProxyIndex).toHaveBeenCalledExactlyOnceWith('vid-1');

  if (!bridge.reportProxyDecodeFailure) throw Error('缺少代理解码失败上报桥');
  const reportHandler = handle.mock.calls.find(
    ([name]) => name === 'workbench:report-proxy-decode-failure',
  )?.[1];
  if (!reportHandler) throw Error('缺少代理解码失败上报处理器');
  const reportPayload = { assetId: 'vid-1', sourceSha256: 'a'.repeat(64) };
  expect(() =>
    reportHandler({ sender: contents, senderFrame: { ...contents.mainFrame } }, reportPayload),
  ).toThrow('拒绝');
  await expect(bridge.reportProxyDecodeFailure(reportPayload)).resolves.toBeUndefined();
  expect(reportProxyDecodeFailure).toHaveBeenCalledExactlyOnceWith(reportPayload);
  await expect(
    bridge.reportProxyDecodeFailure({ assetId: 'vid-1', sourceSha256: 'bad-sha' }),
  ).rejects.toThrow();

  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith('workbench:video-proxy-index');
  expect(removeHandler).toHaveBeenCalledWith('workbench:report-proxy-decode-failure');
  expect(protocolUnhandle).toHaveBeenCalledExactlyOnceWith('linetest-media');
});

it('素材详情只接受工作台主帧，预加载验证素材 ID 与返回投影，退出时注销', async () => {
  const { app, contents, handle, removeHandler, exposeInMainWorld, readAssetUnderstanding } =
    await start(true);
  await import('../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  const channel = 'workbench:asset-understanding';
  const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
  if (!handler || typeof bridge !== 'object' || !bridge.readAssetUnderstanding)
    throw Error('缺少素材详情桥');
  for (const event of [
    { sender: {}, senderFrame: contents.mainFrame },
    { sender: contents, senderFrame: { ...contents.mainFrame } },
  ])
    expect(() => handler(event, 'asset', true)).toThrow('拒绝');
  await expect(bridge.readAssetUnderstanding('')).rejects.toThrow();
  expect(readAssetUnderstanding).not.toHaveBeenCalled();
  const valid = { shots: [], transcript: { status: 'no_audio' } };
  readAssetUnderstanding
    .mockResolvedValueOnce(valid)
    .mockResolvedValueOnce({ ...valid, file: '/private/path' });
  await expect(bridge.readAssetUnderstanding('asset', true)).resolves.toEqual(valid);
  expect(readAssetUnderstanding).toHaveBeenCalledExactlyOnceWith('asset', true);
  await expect(bridge.readAssetUnderstanding('asset')).rejects.toThrow();
  contents.mainFrame.url = 'about:blank';
  expect(() => handler({ sender: contents, senderFrame: contents.mainFrame }, 'asset')).toThrow(
    '拒绝',
  );
  app.emit('before-quit', { preventDefault() {} });
  expect(removeHandler).toHaveBeenCalledWith(channel);
});

it('语音指令只接收工作台主帧的有效请求，在启动和退出时清理残留', async () => {
  const {
    app,
    contents,
    handle,
    exposeInMainWorld,
    recognizeVoice,
    cleanVoiceRecordings,
    removeHandler,
    didQuit,
  } = await start(true);
  expect(cleanVoiceRecordings).toHaveBeenCalledOnce();
  await import('../../preload/index.js');
  const bridge = exposeInMainWorld.mock.calls[0]?.[1];
  const channel = 'workbench:recognize-voice';
  const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
  if (typeof bridge !== 'object' || !bridge.recognizeVoice || !handler)
    throw Error('缺少语音输入桥');
  const input = { requestId: 'request', workId: 'work', bytes: new Uint8Array(48) };
  expect(() =>
    handler({ sender: contents, senderFrame: { ...contents.mainFrame } }, input),
  ).toThrow('拒绝');
  await expect(bridge.recognizeVoice({ ...input, bytes: new Uint8Array(0) })).rejects.toThrow();
  expect(recognizeVoice).not.toHaveBeenCalled();
  await expect(bridge.recognizeVoice(input)).resolves.toBe('慢一点');
  expect(recognizeVoice).toHaveBeenCalledExactlyOnceWith(input);
  app.quit();
  expect(removeHandler).toHaveBeenCalledWith(channel);
  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
  expect(cleanVoiceRecordings).toHaveBeenCalledTimes(2);
});

it.each(['win32', 'linux'])('%s 正式版主窗接管菜单快捷键，关闭沿用托盘偏好', async (platform) => {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: platform },
      resourcesPath: { value: tmpdir() },
    }),
  );
  const { app, contents, windows, broadcast, didQuit, closeHost } = await start(true, {
    isPackaged: true,
    initial: { ...idle, desktopPrefs: { ...idle.desktopPrefs, closeToTray: true } },
  });
  const main = windows.get(contents);
  if (!main) throw Error('缺少主窗口');
  expect(contents.listenerCount('before-input-event')).toBe(1);
  function press(key: string, control = true) {
    const preventDefault = vi.fn();
    contents.emit('before-input-event', { preventDefault }, { type: 'keyDown', key, control });
    return preventDefault;
  }
  expect(press('c')).not.toHaveBeenCalled();
  expect(press('F12', false)).not.toHaveBeenCalled();
  expect(press('=')).toHaveBeenCalledOnce();
  press('-');
  press('0');
  expect(contents.setZoomLevel.mock.calls).toEqual([[2], [1], [0]]);
  press('F11', false);
  main.isFullScreen.mockReturnValue(true);
  press('F11', false);
  expect(main.setFullScreen.mock.calls).toEqual([[true], [false]]);

  const close = vi.spyOn(main, 'close');
  expect(press('w')).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(main.hide).toHaveBeenCalledOnce();
  expect(main.isDestroyed()).toBe(false);
  expect(app.quit).not.toHaveBeenCalled();
  main.show();
  broadcast({ ...idle, desktopPrefs: { ...idle.desktopPrefs, closeToTray: false } });
  press('w');
  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
  expect(main.isDestroyed()).toBe(true);
  expect(closeHost).toHaveBeenCalledOnce();
});

it('主题切换时同步更新主窗口底色，并在 Windows 上同步更新标题栏叠加层图标配色', async () => {
  const { app, windows, broadcast, setApplicationMenu } = await start(true);
  const main = [...windows.values()][0];
  if (!main) throw Error('缺少主窗口');
  if (process.platform === 'darwin') {
    expect(setApplicationMenu).toHaveBeenCalledWith(expect.any(Array));
    expect(main.webContents.listenerCount('before-input-event')).toBe(0);
  } else {
    expect(setApplicationMenu).toHaveBeenCalledWith(null);
    expect(main.setMenuBarVisibility).toHaveBeenCalledWith(false);
  }
  broadcast({ ...idle, uiTheme: 'light' });
  expect(main.setBackgroundColor).toHaveBeenLastCalledWith('#eceef2');
  if (process.platform === 'win32') {
    expect(main.setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#20232b',
      height: 38,
    });
  }
  broadcast({ ...idle, uiTheme: 'dark' });
  expect(main.setBackgroundColor).toHaveBeenLastCalledWith('#09090c');
  if (process.platform === 'win32') {
    expect(main.setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#f2f2f4',
      height: 38,
    });
  }
  app.quit();
});
