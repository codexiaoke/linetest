import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  WORKBENCH_TITLEBAR_HEIGHT,
  windowsTitleBarOverlay,
  workbenchBackgroundColor,
  workbenchWindowChromeOptions,
} from '../window-chrome.js';

it('Windows 主窗口隐藏原生标题栏与菜单栏，并按深浅主题生成透明按钮叠加层', () => {
  expect(workbenchWindowChromeOptions('win32', 'dark')).toEqual({
    backgroundColor: '#09090c',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#f2f2f4',
      height: WORKBENCH_TITLEBAR_HEIGHT,
    },
    autoHideMenuBar: true,
  });
  expect(workbenchWindowChromeOptions('win32', 'light')).toEqual({
    backgroundColor: '#eceef2',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#20232b',
      height: WORKBENCH_TITLEBAR_HEIGHT,
    },
    autoHideMenuBar: true,
  });
  expect(windowsTitleBarOverlay('dark').symbolColor).not.toBe(
    windowsTitleBarOverlay('light').symbolColor,
  );
  expect(workbenchBackgroundColor('dark')).toBe('#09090c');
  expect(workbenchBackgroundColor('light')).toBe('#eceef2');
});

it('macOS 保持内嵌红绿灯且不附加 Windows 叠加层；Linux 仅隐藏原生菜单栏', () => {
  expect(workbenchWindowChromeOptions('darwin', 'dark')).toEqual({
    backgroundColor: '#09090c',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
  });
  expect(workbenchWindowChromeOptions('linux', 'dark')).toEqual({
    backgroundColor: '#09090c',
    autoHideMenuBar: true,
  });
});

it.each(['dark', 'light'] as const)('%s 主窗口底色与工作台主题令牌一致', (theme) => {
  const css = readFileSync(
    new URL('../../../renderer/shared/styles/theme-tokens.css', import.meta.url),
    'utf8',
  );
  const block = css.match(new RegExp(`\\[data-theme=['"]${theme}['"]\\]\\s*\\{([^}]*)\\}`))?.[1];
  const background = block?.match(/--ui-background:\s*([^;]+);/)?.[1]?.trim();
  expect(background).toBe(workbenchBackgroundColor(theme));
});

it('启动页拖动条高度与主窗口顶栏一致', () => {
  const css = readFileSync(
    new URL('../../../renderer/app/DesktopApp.module.css', import.meta.url),
    'utf8',
  );
  const height = css.match(/\.splashDragStrip\s*\{[^}]*?\bheight:\s*(\d+)px;/)?.[1];
  expect(height).toBe(String(WORKBENCH_TITLEBAR_HEIGHT));
});
