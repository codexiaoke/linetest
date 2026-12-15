import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  nativeTheme,
  shell,
  type IpcMainInvokeEvent,
  type WebPreferences,
} from 'electron';
import {
  SafeExternalUrlSchema,
  type DesktopRequest,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { CaptureHud } from '../domains/capture/index.js';
import type { AppConfigStore } from '../infra/config/config-store.js';
import {
  windowsTitleBarOverlay,
  workbenchBackgroundColor,
  workbenchWindowChromeOptions,
} from './window-chrome.js';
import { registerWindowShortcuts } from './window-shortcuts.js';

/** 作品工作台窗口专用会话分区，使 linetest-media:// 仅暴露给作品窗口而不进入离屏或悬浮窗会话。 */
export const WORKBENCH_SESSION_PARTITION = 'linetest-workbench';

/** 已解析的渲染进程入口 URL 与是否热更新开发态标志。 */
export interface RendererEntry {
  readonly url: URL;
  readonly isDev: boolean;
}

/** 主窗管理器构造参数。 */
export interface WorkbenchWindowManagerOptions {
  readonly rendererEntry: RendererEntry;
  readonly preferences: WebPreferences;
  readonly config: AppConfigStore;
  readonly hud: CaptureHud;
  readonly isQuitting: () => boolean;
  readonly hasController: () => boolean;
  readonly shouldCloseToTray: () => boolean;
  readonly requestQuit: () => void;
}

/** 保持 macOS 常规应用激活策略并将工作台置前，避免窗口被其他应用遮挡且丢失 Dock 入口。 */
function activateWorkbench(window: BrowserWindow, restoreMinimized = false): void {
  if (window.isDestroyed()) return;
  if (restoreMinimized && window.isMinimized()) window.restore();
  if (process.platform === 'darwin') {
    app.setActivationPolicy?.('regular');
    void app.dock?.show();
  }
  window.show();
  window.focus();
  if (process.platform === 'darwin') app.focus?.({ steal: true });
}

function applyWindowChromeTheme(window: BrowserWindow, theme: 'dark' | 'light'): void {
  if (window.isDestroyed()) return;
  window.setBackgroundColor?.(workbenchBackgroundColor(theme));
  if (process.platform === 'win32') {
    window.setTitleBarOverlay?.(windowsTitleBarOverlay(theme));
  }
}

/** 管理主工作台窗口、主帧身份校验、深浅色外框同步以及系统激活/托盘恢复。 */
export class WorkbenchWindowManager {
  private readonly windows = new Set<BrowserWindow>();
  private openingWorkbench: Promise<BrowserWindow> | undefined;
  private lastAppliedWindowTheme: 'dark' | 'light' | undefined;

  constructor(private readonly options: WorkbenchWindowManagerOptions) {}

  /** 窗口身份与对应入口成对校验，悬浮窗和工作台不得互用对方的 URL。 */
  trustedUrl(window: BrowserWindow): string | undefined {
    if (this.windows.has(window)) return this.options.rendererEntry.url.href;
    if (this.options.hud.window === window) return this.options.hud.url.href;
    return undefined;
  }

  authorize = (event: IpcMainInvokeEvent): void => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (
      !window ||
      window.isDestroyed() ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== this.trustedUrl(window)
    ) {
      throw new Error('拒绝非工作台窗口的请求');
    }
  };

  hasWindows(): boolean {
    return this.windows.size > 0;
  }

  isAnyWindowFocused(): boolean {
    return [...this.windows].some((w) => !w.isDestroyed() && w.isVisible() && w.isFocused());
  }

  runDesktopAction(action: () => unknown): void {
    if (this.options.isQuitting()) return;
    void Promise.resolve()
      .then(() => {
        if (!this.options.isQuitting()) return action();
      })
      .catch((error) => console.error('桌面操作失败', error));
  }

  showOrCreateWorkbench = (): Promise<BrowserWindow> | BrowserWindow | undefined => {
    if (this.options.isQuitting() || !this.options.hasController()) return undefined;
    if (this.openingWorkbench) return this.openingWorkbench;
    const window = [...this.windows].find((item) => !item.isDestroyed());
    if (window) {
      activateWorkbench(window, true);
      return window;
    }
    this.openingWorkbench = this.openWorkbench().finally(() => {
      this.openingWorkbench = undefined;
    });
    return this.openingWorkbench;
  };

  showWorkbench = (): void => {
    this.runDesktopAction(this.showOrCreateWorkbench);
  };

  /** 系统激活在拍摄期间仅恢复控制条，保留被录窗口的焦点。 */
  handleSystemActivation = (): void => {
    this.runDesktopAction(() => {
      const captureWindow = this.options.hud.window;
      if (captureWindow && !captureWindow.isDestroyed()) captureWindow.showInactive();
      else return this.showOrCreateWorkbench();
    });
  };

  /** 原生菜单只能发送固定界面动作，工作台仍沿用受控入口和内存路由。 */
  showWorkbenchAction(action: 'open_settings' | 'start_capture'): void {
    this.runDesktopAction(async () => {
      const window = await this.showOrCreateWorkbench();
      if (!this.options.isQuitting() && window && this.isTrustedMainFrame(window)) {
        window.webContents.send('workbench:desktop-action', action);
      }
    });
  }

  syncTheme(theme: 'dark' | 'light'): void {
    if (theme === this.lastAppliedWindowTheme) return;
    this.lastAppliedWindowTheme = theme;
    for (const window of this.windows) applyWindowChromeTheme(window, theme);
  }

  broadcastSnapshot(
    snapshot: WorkbenchSnapshot,
    dispatch: (request: DesktopRequest) => Promise<void>,
  ): void {
    const firstWindow = this.windows.values().next().value;
    this.options.hud.update(snapshot.capture, firstWindow, dispatch);
    const hudWindow = this.options.hud.window;
    const subscribers = hudWindow ? [...this.windows, hudWindow] : [...this.windows];
    for (const window of subscribers) {
      if (this.isTrustedMainFrame(window)) {
        window.webContents.send('workbench:changed', snapshot);
      }
    }
  }

  private isTrustedMainFrame(window: BrowserWindow): boolean {
    return (
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      window.webContents.mainFrame.url === this.trustedUrl(window)
    );
  }

  private async openWorkbench(): Promise<BrowserWindow> {
    const initialTheme =
      this.lastAppliedWindowTheme ??
      this.options.config.resolveTheme(this.options.config.read().uiTheme, () =>
        nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      );
    const window = new BrowserWindow({
      title: 'Linetest',
      width: 1440,
      height: 900,
      minWidth: 1080,
      minHeight: 680,
      ...workbenchWindowChromeOptions(process.platform, initialTheme),
      webPreferences: {
        ...this.options.preferences,
        partition: WORKBENCH_SESSION_PARTITION,
      },
    });
    if (process.platform !== 'darwin') {
      window.setMenuBarVisibility?.(false);
      registerWindowShortcuts(window, process.platform, app.isPackaged);
    }
    this.lastAppliedWindowTheme = initialTheme;
    this.bindWindowEvents(window);
    const { rendererEntry } = this.options;
    if (rendererEntry.isDev) await window.loadURL(rendererEntry.url.href);
    else await window.loadFile(fileURLToPath(rendererEntry.url));
    if (!this.options.isQuitting()) activateWorkbench(window);
    return window;
  }

  private bindWindowEvents(window: BrowserWindow): void {
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler((details) => {
      const parsed = details?.url ? SafeExternalUrlSchema.safeParse(details.url) : undefined;
      if (parsed?.success) void shell.openExternal(parsed.data);
      return { action: 'deny' };
    });
    this.windows.add(window);
    window.on('close', (event) => {
      if (this.options.isQuitting() || !this.options.shouldCloseToTray()) return;
      // 保留工作台、拍摄条和后台任务，原生退出时才释放宿主。
      event.preventDefault();
      window.hide();
    });
    window.on('closed', () => {
      this.windows.delete(window);
      // 隐藏的成片窗口不应阻止最后一个工作台关闭时退出。
      if (!this.windows.size) this.options.requestQuit();
    });
  }
}
