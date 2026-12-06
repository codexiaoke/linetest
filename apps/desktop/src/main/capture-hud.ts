import { app, BrowserWindow, globalShortcut, screen, type WebPreferences } from 'electron';
import type { CaptureState, DesktopRequest } from '@linetest/contracts';

const shortcuts = [
  ['CommandOrControl+Shift+.', 'stop_capture'],
  ['CommandOrControl+Shift+R', 'retake_capture'],
  ['CommandOrControl+Shift+Escape', 'cancel_capture'],
] as const;

/** 拍摄态窗口与临时快捷键同生共灭。重拍和逐秒快照保留原窗及用户拖动后的位置。 */
export class CaptureHud {
  window: BrowserWindow | undefined;
  private owner: BrowserWindow | undefined;
  private registered: string[] = [];

  constructor(
    readonly url: URL,
    private readonly preferences: WebPreferences,
  ) {}

  update(
    state: CaptureState,
    main: BrowserWindow | undefined,
    dispatch: (req: DesktopRequest) => Promise<void>,
  ) {
    if (state.status === 'idle') return this.close();
    if (this.owner || !main || main.isDestroyed()) return;
    this.owner = main;
    const area = screen.getPrimaryDisplay().workArea;
    const width = 560,
      height = 112;
    try {
      const hud = new BrowserWindow({
        title: '拍摄控制',
        width,
        height,
        x: area.x + Math.round((area.width - width) / 2),
        y: area.y + area.height - height - 22,
        show: false,
        acceptFirstMouse: true,
        frame: false,
        transparent: true,
        resizable: false,
        movable: true,
        hasShadow: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        fullscreenable: false,
        ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
        webPreferences: this.preferences,
      });
      this.window = hud;
      hud.setAlwaysOnTop(true, 'floating');
      // 保留常规应用身份，防止 macOS 自动隐藏 Dock 图标与 ⌘Tab 入口。
      hud.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      hud.setContentProtection(true);
      hud.webContents.on('will-navigate', (event) => event.preventDefault());
      hud.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      hud.once('closed', () => {
        if (this.window !== hud) return;
        this.window = undefined;
        this.restore();
      });
      hud.webContents.once('render-process-gone', () => {
        if (this.window === hud) hud.destroy();
      });
      main.hide();
      void hud
        .loadURL(this.url.href)
        .then(() => {
          if (this.window === hud) hud.showInactive();
        })
        .catch((error) => {
          if (this.window !== hud) return;
          console.error('加载拍摄条失败', error);
          hud.destroy();
        });
    } catch (error) {
      console.error('创建拍摄条失败', error);
      if (this.window) this.window.destroy();
      else this.restore();
    }
    for (const [key, type] of shortcuts) {
      try {
        if (
          globalShortcut.register(key, () => {
            void dispatch({ type }).catch((cause) => console.error('拍摄快捷键执行失败', cause));
          })
        )
          this.registered.push(key);
      } catch (error) {
        console.warn('无法注册拍摄快捷键', key, error);
      }
    }
  }

  private restore() {
    const main = this.owner;
    if (!main || main.isDestroyed()) return;
    if (main.isMinimized()) main.restore();
    if (process.platform === 'darwin') {
      app.setActivationPolicy?.('regular');
      void app.dock?.show();
    }
    main.show();
    main.focus();
    if (process.platform === 'darwin') app.focus?.({ steal: true });
  }
  close() {
    // 先撤销窗口身份，再销毁窗口；已在途的 loadURL 和 IPC 不能复用旧身份。
    const hud = this.window;
    this.window = undefined;
    for (const key of this.registered) globalShortcut.unregister(key);
    this.registered = [];
    if (hud && !hud.isDestroyed()) hud.destroy();
    this.restore();
    this.owner = undefined;
  }
}
