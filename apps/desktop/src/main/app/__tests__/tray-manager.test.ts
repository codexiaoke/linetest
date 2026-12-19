import { readFileSync } from 'node:fs';
import type { AppUpdateState, WorkbenchSnapshot } from '@linetest/contracts';
import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { buildTrayPresentation, resolveTrayIconPath, TrayManager } from '../tray-manager.js';

const empty = fixture('empty');
const opened = fixture('base');
const captureTarget = {
  windowId: 1,
  windowTitle: '代码演示',
  autoCursor: true,
  autoZoom: true,
} as const;
const capture = {
  ...captureTarget,
  status: 'recording',
  startedAtMs: 1000,
} as const;
const available = {
  status: 'available',
  source: 'github',
  checkedAt: '2026-12-09',
  latestVersion: 'v0.2.0',
  downloadUrl: 'https://example.test/linetest.dmg',
  canAutoInstall: false,
} satisfies AppUpdateState;

function setup() {
  const tray = {
    setTitle: vi.fn(),
    setContextMenu: vi.fn<(template: MenuItemConstructorOptions[]) => void>(),
    destroy: vi.fn(),
  };
  const createTray = vi.fn(() => tray);
  const actions = {
    showWindow: vi.fn(),
    startCapture: vi.fn(),
    stopCapture: vi.fn(),
    cancelCapture: vi.fn(),
    openRecentWork: vi.fn(),
    checkForUpdates: vi.fn(),
    openSettings: vi.fn(),
    quit: vi.fn(),
  };
  const iconPath = '/synthetic/build/trayTemplate.png';
  const manager = new TrayManager({
    platform: 'darwin',
    iconPath,
    actions,
    electronApi: { createTray },
  });
  return { manager, tray, actions, iconPath, createTray };
}

function click(items: MenuItemConstructorOptions[], label: string) {
  const action = items.find((item) => item.label === label)?.click;
  if (!action) throw new Error('缺少菜单操作 ' + label);
  Reflect.apply(action, undefined, []);
}

afterEach(() => vi.useRealTimers());

it('空闲菜单提供主窗口与偏好操作，并说明快速录屏和最近作品的空态', () => {
  expect(buildTrayPresentation(empty, undefined, 'darwin')).toEqual({
    title: '',
    menu: [
      { label: 'Linetest · 就绪', enabled: false },
      { type: 'separator' },
      { label: '打开主窗口', action: 'showWindow' },
      { label: '快速开始录屏（需先打开作品）', enabled: false, action: 'startCapture' },
      { label: '暂无最近作品', enabled: false },
      { type: 'separator' },
      { label: '检查更新…', action: 'checkForUpdates' },
      { label: '偏好设置…', action: 'openSettings' },
      { type: 'separator' },
      { label: '退出 Linetest', action: 'quit' },
    ],
  });
});

it('录制时以首帧开始计时并置顶停止和取消，倒计时只允许取消', () => {
  const recording = buildTrayPresentation({ ...opened, capture }, 66_125, 'darwin');
  expect(recording.title).toBe('● 01:05');
  expect(recording.menu.slice(0, 3)).toEqual([
    { label: '正在录屏', enabled: false },
    { label: '停止录屏', action: 'stopCapture' },
    { label: '取消录屏', action: 'cancelCapture' },
  ]);
  expect(recording.menu).toContainEqual({
    label: '快速开始录屏',
    enabled: false,
    action: 'startCapture',
  });

  const { startedAtMs, ...target } = capture;
  const countdown = buildTrayPresentation(
    {
      ...opened,
      capture: { ...target, status: 'countdown', remainingSeconds: 2 },
    },
    startedAtMs,
  );
  expect(countdown.title).toBe('');
  expect(countdown.menu.slice(0, 2)).toEqual([
    { label: '即将开始录屏', enabled: false },
    { label: '取消录屏', action: 'cancelCapture' },
  ]);
  expect(countdown.menu).not.toContainEqual(expect.objectContaining({ label: '停止录屏' }));
});

it('按录屏、导出、导演的优先级展示状态，发现版本时保留可点击入口', () => {
  const session = { ...opened.session, prompting: true };
  const queued = {
    kind: 'export',
    id: 'queued',
    title: '导出排队',
    state: { status: 'queued' },
  } as const;
  const running = {
    ...queued,
    id: 'active',
    state: { status: 'running', progress: 0.624 },
  } as const;
  expect(buildTrayPresentation({ ...opened, session }).menu[0]).toEqual({
    label: 'AI 导演制作中…',
    enabled: false,
  });
  expect(buildTrayPresentation({ ...opened, session, jobs: [queued] }).menu[0]).toEqual({
    label: '导出排队中…',
    enabled: false,
  });
  const exporting = buildTrayPresentation({
    ...opened,
    session,
    jobs: [queued, running],
    updateState: available,
  });
  expect(exporting.title).toBe('');
  expect(exporting.menu.slice(0, 2)).toEqual([
    { label: '正在导出 62%', enabled: false },
    { label: '发现新版本 v0.2.0…', action: 'openSettings' },
  ]);
  expect(buildTrayPresentation({ ...opened, session, jobs: [running], capture }).menu[0]).toEqual({
    label: '正在录屏',
    enabled: false,
  });
});

it('菜单仅保留前五条最近作品，并把每项点击交给准确的宿主回调', () => {
  const { manager, tray, actions, iconPath, createTray } = setup();
  expect(createTray).toHaveBeenCalledExactlyOnceWith(iconPath);
  const snapshot: WorkbenchSnapshot = {
    ...opened,
    updateState: available,
    recentWorks: Array.from({ length: 7 }, (_, i) => ({
      title: `作品 ${i}`,
      path: `/synthetic/${i}`,
    })),
  };
  manager.update(snapshot);
  const menu = tray.setContextMenu.mock.lastCall?.[0] ?? [];
  const recent = menu.find((item) => item.label === '最近作品')?.submenu;
  if (!Array.isArray(recent)) throw new Error('缺少最近作品子菜单');
  expect(recent.map(({ label }) => label)).toEqual([
    '作品 0',
    '作品 1',
    '作品 2',
    '作品 3',
    '作品 4',
  ]);
  click(recent, '作品 4');
  click(menu, '打开主窗口');
  click(menu, '快速开始录屏');
  click(menu, '检查更新…');
  click(menu, '偏好设置…');
  click(menu, '发现新版本 v0.2.0…');
  click(menu, '退出 Linetest');
  expect(actions.openRecentWork).toHaveBeenCalledExactlyOnceWith('/synthetic/4');
  expect(actions.showWindow).toHaveBeenCalledOnce();
  expect(actions.startCapture).toHaveBeenCalledOnce();
  expect(actions.checkForUpdates).toHaveBeenCalledOnce();
  expect(actions.openSettings).toHaveBeenCalledTimes(2);
  expect(actions.quit).toHaveBeenCalledOnce();

  manager.update({ ...snapshot, capture });
  const recording = tray.setContextMenu.mock.lastCall?.[0] ?? [];
  expect(recording.find((item) => item.label === '快速开始录屏')?.click).toBeUndefined();
  click(recording, '停止录屏');
  click(recording, '取消录屏');
  expect(actions.stopCapture).toHaveBeenCalledOnce();
  expect(actions.cancelCapture).toHaveBeenCalledOnce();
  manager.dispose();
});

it('重复快照与录制计时不重建菜单，结束录制和销毁都会释放时钟', () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const { manager, tray } = setup();
  manager.update(opened);
  manager.update({ ...opened, uiTheme: 'light' });
  expect(tray.setContextMenu).toHaveBeenCalledOnce();
  const recording = { ...opened, capture };
  manager.update(recording);
  vi.advanceTimersByTime(2000);
  manager.update({ ...recording, capture: { ...capture } });
  expect(tray.setTitle.mock.calls).toEqual([['● 00:00'], ['● 00:01'], ['● 00:02']]);
  expect(tray.setContextMenu).toHaveBeenCalledTimes(2);

  manager.update(opened);
  expect(tray.setTitle).toHaveBeenLastCalledWith('');
  expect(vi.getTimerCount()).toBe(0);
  manager.update(recording);
  manager.dispose();
  manager.dispose();
  manager.update(opened);
  expect(vi.getTimerCount()).toBe(0);
  expect(tray.destroy).toHaveBeenCalledOnce();
  expect(tray.setContextMenu).toHaveBeenCalledTimes(4);
});

it('录制、倒计时和导出运行或排队时仍可点击最近作品，原生层转义标题中的 &', () => {
  const { manager, tray, actions } = setup();
  const title = 'Node & Electron';
  const path = '/synthetic/amp';
  const snapshot = { ...opened, recentWorks: [{ title, path }] };
  const recentItem = () => {
    const submenu = tray.setContextMenu.mock.lastCall?.[0].find(
      ({ label }) => label === '最近作品',
    )?.submenu;
    if (!Array.isArray(submenu)) throw Error('缺少最近作品');
    return submenu[0];
  };
  manager.update(snapshot);
  expect(buildTrayPresentation(snapshot).menu).toContainEqual(
    expect.objectContaining({
      label: '最近作品',
      submenu: [expect.objectContaining({ label: title })],
    }),
  );
  expect(recentItem()?.label).toBe('Node && Electron');
  const exportJob = { kind: 'export', id: 'export-1', title: '导出' } as const;
  for (const state of [
    { ...snapshot, capture },
    {
      ...snapshot,
      capture: { ...captureTarget, status: 'countdown', remainingSeconds: 2 } as const,
    },
    { ...snapshot, jobs: [{ ...exportJob, state: { status: 'queued' } } as const] },
    { ...snapshot, jobs: [{ ...exportJob, state: { status: 'running', progress: 0 } } as const] },
    { ...snapshot, jobs: [{ ...exportJob, state: { status: 'completed' } } as const] },
  ]) {
    manager.update(state);
    const item = recentItem();
    if (!item) throw Error('缺少最近作品');
    expect(item.enabled).not.toBe(false);
    click([item], 'Node && Electron');
    expect(actions.openRecentWork).toHaveBeenCalledExactlyOnceWith(path);
    actions.openRecentWork.mockClear();
  }
  manager.dispose();
});

it.each([
  ['trayTemplate.png', 18],
  ['trayTemplate@2x.png', 36],
  ['tray-win.png', 32],
])('%s 是 %i 像素的正方形 RGBA PNG', (file, size) => {
  const png = readFileSync(new URL(`../../../../build/${file}`, import.meta.url));
  expect(png.subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'));
  expect(png.toString('ascii', 12, 16)).toBe('IHDR');
  expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([size, size, 6]);
});

it('icon.ico 包含多尺寸 PNG 帧，供 Windows 应用与安装包使用', () => {
  const ico = readFileSync(new URL('../../../../build/icon.ico', import.meta.url));
  expect(ico.readUInt16LE(0)).toBe(0);
  expect(ico.readUInt16LE(2)).toBe(1);
  const count = ico.readUInt16LE(4);
  expect(count).toBeGreaterThanOrEqual(6);
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const entry = 6 + i * 16;
    const width = ico.readUInt8(entry) || 256;
    const height = ico.readUInt8(entry + 1) || 256;
    const offset = ico.readUInt32LE(entry + 12);
    expect(width).toBe(height);
    expect(ico.subarray(offset, offset + 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'));
    sizes.push(width);
  }
  expect(sizes).toEqual(expect.arrayContaining([16, 32, 48, 256]));
});

it('托盘图标路径与录屏菜单按平台选择：Windows 使用彩色图标并禁用仅 macOS 录屏项', () => {
  expect(
    resolveTrayIconPath({ isPackaged: true, resourcesPath: '/app/resources', platform: 'darwin' }),
  ).toMatch(/resources[/\\]tray[/\\]trayTemplate\.png$/);
  expect(
    resolveTrayIconPath({ isPackaged: true, resourcesPath: '/app/resources', platform: 'win32' }),
  ).toMatch(/resources[/\\]tray[/\\]tray-win\.png$/);
  expect(resolveTrayIconPath({ isPackaged: false, platform: 'win32' })).toMatch(
    /build[/\\]tray-win\.png$/,
  );

  const winMenu = buildTrayPresentation(opened, undefined, 'win32').menu;
  expect(winMenu).toContainEqual({
    label: '快速开始录屏（仅 macOS 可用）',
    enabled: false,
    action: 'startCapture',
  });
});
