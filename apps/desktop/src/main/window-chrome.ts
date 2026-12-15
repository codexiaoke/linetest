import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron';

/** 桌面端统一顶栏高度（欢迎页、融合工作台顶栏与 Windows 设置页拖动条均对齐此高度）。 */
export const WORKBENCH_TITLEBAR_HEIGHT = 38;

/** 与 theme-tokens.css 的 `--ui-background` 保持一致，避免窗口首次绘制与切换主题时闪白/闪黑。 */
export function workbenchBackgroundColor(theme: 'dark' | 'light'): string {
  return theme === 'light' ? '#eceef2' : '#09090c';
}

/** Windows 原生最小化/最大化/关闭按钮叠加层：透明背景无缝贴合页面顶栏，图标颜色跟随深浅主题。 */
export function windowsTitleBarOverlay(theme: 'dark' | 'light'): TitleBarOverlayOptions {
  return {
    color: '#00000000',
    symbolColor: theme === 'light' ? '#20232b' : '#f2f2f4',
    height: WORKBENCH_TITLEBAR_HEIGHT,
  };
}

/** 按平台生成主窗口外框配置：macOS 内嵌红绿灯，Windows 隐藏原生白标题栏并启用透明按钮叠加层。 */
export function workbenchWindowChromeOptions(
  platform: NodeJS.Platform,
  theme: 'dark' | 'light',
): Pick<
  BrowserWindowConstructorOptions,
  | 'backgroundColor'
  | 'titleBarStyle'
  | 'trafficLightPosition'
  | 'titleBarOverlay'
  | 'autoHideMenuBar'
> {
  const backgroundColor = workbenchBackgroundColor(theme);
  if (platform === 'darwin') {
    return {
      backgroundColor,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 13 },
    };
  }
  if (platform === 'win32') {
    return {
      backgroundColor,
      titleBarStyle: 'hidden',
      titleBarOverlay: windowsTitleBarOverlay(theme),
      autoHideMenuBar: true,
    };
  }
  return {
    backgroundColor,
    autoHideMenuBar: true,
  };
}
