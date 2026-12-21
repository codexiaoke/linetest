import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { expect, vi } from 'vitest';
import type { CaptureState, DesktopBridgeApi, WorkbenchSnapshot } from '@linetest/contracts';
import type { MenuItemConstructorOptions, NotificationConstructorOptions } from 'electron';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { pcm16ToWav } from '../../domains/speech/tts/speech-gateway.js';

export const idle = fixture('empty');
export const captureTarget = {
  windowId: 1,
  windowTitle: '合成窗口',
  autoCursor: true,
  autoZoom: false,
};

export function captureSnapshot(capture: CaptureState): WorkbenchSnapshot {
  return { ...idle, capture };
}

export type DesktopOptions = NonNullable<ConstructorParameters<typeof WorkbenchHostController>[0]>;
export type SubscribeDesktopAction = (listener: (action: string) => void) => () => void;

export function clickTrayItem(
  menu: MenuItemConstructorOptions[] | undefined,
  label: string,
  parent?: string,
) {
  const items = parent ? menu?.find((item) => item.label === parent)?.submenu : menu;
  const action = Array.isArray(items) && items.find((item) => item.label === label)?.click;
  if (!action) throw Error('缺少托盘操作 ' + label);
  Reflect.apply(action, undefined, []);
}

export function resetWorkbenchWindowMocks() {
  vi.doUnmock('electron');
  vi.doUnmock('../../domains/speech/index.js');
  vi.doUnmock('../../domains/speech/recognition/voice-input.js');
  vi.doUnmock('../../domains/speech/recognition/voice-wav.js');
  vi.doUnmock('../../workbench/workbench-controller.js');
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
}

export async function startWorkbenchApp(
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
  const readAsset = vi.fn();
  const readAssetUnderstanding = vi.fn();
  const readVideoProxyIndex = vi.fn();
  const reportProxyDecodeFailure = vi.fn(async () => {});
  const resolveMediaStream = vi.fn(async () => ({ status: 'not_found' as const }));
  const listCaptureWindows = vi.fn();
  const readCaptureEvents = vi.fn();
  const registerSchemesAsPrivileged = vi.fn();
  const protocolHandle = vi.fn();
  const protocolUnhandle = vi.fn();
  const fromPartition = vi.fn((partition: string) => ({
    protocol:
      partition === 'linetest-workbench'
        ? { handle: protocolHandle, unhandle: protocolUnhandle }
        : undefined,
    setProxy: vi.fn(async () => {}),
    closeAllConnections: vi.fn(async () => {}),
  }));
  const audio = { mimeType: 'audio/wav', bytes: pcm16ToWav(new Uint8Array(4), 8000) };
  const recognizeVoice = vi.fn(async () => '慢一点');
  const previewSpeechProfile = vi.fn<() => unknown>(() => audio);
  const fetchBuiltinProviderModels = vi.fn<() => unknown>(() => ['model-1']);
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
  vi.doMock('../../workbench/workbench-controller.js', () => ({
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
      fetchBuiltinProviderModels = fetchBuiltinProviderModels;
      previewAudioPreset = previewAudioPreset;
      close = closeHost;
      broadcast = () => broadcast(initial);
    },
  }));
  const cleanVoiceRecordings = vi.fn(async () => {});
  vi.doMock('../../domains/speech/index.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../domains/speech/index.js')>()),
    cleanVoiceRecordings,
  }));
  vi.doMock('../../domains/speech/recognition/voice-input.js', () => ({ cleanVoiceRecordings }));
  vi.doMock('../../domains/speech/recognition/voice-wav.js', () => ({ cleanVoiceRecordings }));
  await import('../../index.js');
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
    fetchBuiltinProviderModels,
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
