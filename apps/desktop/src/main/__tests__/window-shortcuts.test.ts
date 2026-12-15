import { describe, expect, it } from 'vitest';
import { windowShortcut } from '../window-shortcuts.js';

const keyDown = {
  type: 'keyDown',
  control: true,
  shift: false,
  alt: false,
  meta: false,
  isComposing: false,
};
const shortcuts = [
  [{ key: '=' }, 'zoomIn'],
  [{ key: '+' }, 'zoomIn'],
  [{ key: '+', shift: true }, 'zoomIn'],
  [{ key: '-' }, 'zoomOut'],
  [{ key: '0' }, 'resetZoom'],
  [{ key: 'F11', control: false }, 'toggleFullScreen'],
  [{ key: 'w' }, 'close'],
] as const;
const devShortcuts = [
  [{ key: 'F12', control: false }, 'toggleDevTools'],
  [{ key: 'I', shift: true }, 'toggleDevTools'],
  [{ key: 'r' }, 'reload'],
  [{ key: 'R', shift: true }, 'reloadIgnoringCache'],
] as const;

describe.each(['win32', 'linux'] as const)('%s 窗口快捷键', (platform) => {
  it('开发版与正式版均支持缩放、全屏和关闭', () => {
    for (const [keys, action] of shortcuts) {
      expect(windowShortcut(platform, true, { ...keyDown, ...keys })).toBe(action);
      expect(windowShortcut(platform, false, { ...keyDown, ...keys })).toBe(action);
    }
  });

  it('只在开发版提供开发者工具和重载', () => {
    for (const [keys, action] of devShortcuts) {
      expect(windowShortcut(platform, false, { ...keyDown, ...keys })).toBe(action);
      expect(windowShortcut(platform, true, { ...keyDown, ...keys })).toBeUndefined();
    }
  });

  it('放行文本编辑、输入法、松键和其他组合', () => {
    for (const key of ['c', 'v', 'x', 'a', 'z', 'y', 'i', 'F11', 'F12']) {
      expect(windowShortcut(platform, false, { ...keyDown, key })).toBeUndefined();
    }
    for (const keys of [
      { key: 'Z', shift: true },
      { key: 'w', type: 'keyUp' },
      { key: 'w', isComposing: true },
      { key: 'w', control: false },
      { key: 'W', shift: true },
      { key: '=', alt: true },
      { key: '-', meta: true },
    ]) {
      expect(windowShortcut(platform, false, { ...keyDown, ...keys })).toBeUndefined();
    }
  });
});

it('macOS 始终由原生菜单处理', () => {
  for (const [keys] of [...shortcuts, ...devShortcuts]) {
    expect(windowShortcut('darwin', false, { ...keyDown, ...keys })).toBeUndefined();
    expect(windowShortcut('darwin', true, { ...keyDown, ...keys })).toBeUndefined();
  }
});
