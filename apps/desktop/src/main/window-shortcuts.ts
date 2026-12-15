import type { BrowserWindow, Input } from 'electron';

type ShortcutInput = Pick<
  Input,
  'type' | 'key' | 'control' | 'shift' | 'alt' | 'meta' | 'isComposing'
>;

/** macOS 走系统菜单，其他平台只接管移除菜单后缺失的窗口操作，编辑快捷键交还页面。 */
export function windowShortcut(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  input: ShortcutInput,
) {
  if (platform === 'darwin' || input.type !== 'keyDown') return;
  if (input.isComposing || input.alt || input.meta) return;
  const key = input.key.toLowerCase();
  if (!input.control) {
    if (input.shift) return;
    if (key === 'f11') return 'toggleFullScreen';
    if (!isPackaged && key === 'f12') return 'toggleDevTools';
    return;
  }
  if (!isPackaged) {
    if (input.shift && key === 'i') return 'toggleDevTools';
    if (key === 'r') return input.shift ? 'reloadIgnoringCache' : 'reload';
  }
  if (key === '=' || key === '+') return 'zoomIn';
  if (input.shift) return;
  if (key === '-') return 'zoomOut';
  if (key === '0') return 'resetZoom';
  if (key === 'w') return 'close';
}

/** 每个主窗只绑定一次，监听随 webContents 销毁。缩放沿用 Electron 菜单每次半级的步长。 */
export function registerWindowShortcuts(
  window: BrowserWindow,
  platform: NodeJS.Platform,
  isPackaged: boolean,
) {
  const contents = window.webContents;
  const actions = {
    zoomIn: () => contents.setZoomLevel(contents.getZoomLevel() + 0.5),
    zoomOut: () => contents.setZoomLevel(contents.getZoomLevel() - 0.5),
    resetZoom: () => contents.setZoomLevel(0),
    toggleFullScreen: () => window.setFullScreen(!window.isFullScreen()),
    // 与系统关闭按钮共用可取消的 close 事件，由主窗决定是否隐藏到托盘。
    close: () => window.close(),
    toggleDevTools: () => contents.toggleDevTools(),
    reload: () => contents.reload(),
    reloadIgnoringCache: () => contents.reloadIgnoringCache(),
  };
  contents.on('before-input-event', (event, input) => {
    const action = windowShortcut(platform, isPackaged, input);
    if (!action) return;
    event.preventDefault();
    actions[action]();
  });
}
