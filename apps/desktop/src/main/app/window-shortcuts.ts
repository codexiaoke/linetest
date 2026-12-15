import type { BrowserWindow, Input } from 'electron';

type ShortcutInput = Pick<
  Input,
  'type' | 'key' | 'control' | 'shift' | 'alt' | 'meta' | 'isComposing'
>;

type WindowShortcutAction =
  | 'zoomIn'
  | 'zoomOut'
  | 'resetZoom'
  | 'toggleFullScreen'
  | 'close'
  | 'toggleDevTools'
  | 'reload'
  | 'reloadIgnoringCache';

const PLAIN_CTRL_SHORTCUTS: Readonly<Record<string, WindowShortcutAction>> = {
  '-': 'zoomOut',
  '0': 'resetZoom',
  w: 'close',
};

function resolveUnmodifiedShortcut(
  key: string,
  shift: boolean,
  isPackaged: boolean,
): WindowShortcutAction | undefined {
  if (shift) return undefined;
  if (key === 'f11') return 'toggleFullScreen';
  return !isPackaged && key === 'f12' ? 'toggleDevTools' : undefined;
}

function resolveDevCtrlShortcut(key: string, shift: boolean): WindowShortcutAction | undefined {
  if (shift && key === 'i') return 'toggleDevTools';
  if (key === 'r') return shift ? 'reloadIgnoringCache' : 'reload';
  return undefined;
}

function resolveCtrlShortcut(
  key: string,
  shift: boolean,
  isPackaged: boolean,
): WindowShortcutAction | undefined {
  if (!isPackaged) {
    const devAction = resolveDevCtrlShortcut(key, shift);
    if (devAction) return devAction;
  }
  if (key === '=' || key === '+') return 'zoomIn';
  return shift ? undefined : PLAIN_CTRL_SHORTCUTS[key];
}

/** macOS 走系统菜单，其他平台只接管移除菜单后缺失的窗口操作，编辑快捷键交还页面。 */
export function windowShortcut(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  input: ShortcutInput,
): WindowShortcutAction | undefined {
  if (platform === 'darwin' || input.type !== 'keyDown') return undefined;
  if (input.isComposing || input.alt || input.meta) return undefined;
  const key = input.key.toLowerCase();
  return input.control
    ? resolveCtrlShortcut(key, input.shift, isPackaged)
    : resolveUnmodifiedShortcut(key, input.shift, isPackaged);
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
