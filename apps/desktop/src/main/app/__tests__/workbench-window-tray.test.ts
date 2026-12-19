import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import {
  captureTarget,
  clickTrayItem,
  idle,
  resetWorkbenchWindowMocks,
  startWorkbenchApp as start,
} from './workbench-window-harness.js';

afterEach(resetWorkbenchWindowMocks);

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
  const canRecord = process.platform === 'darwin';
  expect(createFromPath).toHaveBeenCalledWith(
    expect.stringMatching(canRecord ? /trayTemplate\.png$/ : /tray-win\.png$/),
  );
  if (canRecord) expect(setTemplateImage).toHaveBeenCalledExactlyOnceWith(true);
  else expect(setTemplateImage).not.toHaveBeenCalled();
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
  if (canRecord) click('快速开始录屏');
  else
    expect(setContextMenu.mock.lastCall?.[0]).toContainEqual(
      expect.objectContaining({ label: '快速开始录屏（仅 macOS 可用）', enabled: false }),
    );
  click('偏好设置…');
  click('检查更新…');
  click('合成作品', '最近作品');
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(4));
  expect(dispatch.mock.calls.slice(2)).toEqual([
    [{ type: 'check_for_updates' }],
    [{ type: 'open_work', directory: '/synthetic/work' }],
  ]);
  expect(main.webContents.send.mock.calls.some(([, action]) => action === 'start_capture')).toBe(
    canRecord,
  );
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
    fixtureLink(outputPath, symlink);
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
    fixtureLink(target, link);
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

it('点击后台制作完成的通知唤起主窗，并按原目录派发打开作品', async () => {
  const initial = fixture('base');
  const { app, windows, broadcast, notices, dispatch } = await start(true, {
    withTray: true,
    initial,
  });
  const main = [...windows.values()][0];
  if (!main) throw new Error('缺少主窗口');
  main.close();
  const work = {
    title: '后台作品',
    workDirectory: '/synthetic/other',
    workId: 'other',
    pendingCardCount: 0,
    updatedAt: '2026-12-15',
  };
  for (const status of ['running', 'completed'] as const)
    broadcast({ ...initial, backgroundWorks: [{ ...work, status }] });
  expect(notices[0]?.options.title).toContain(work.title);
  notices[0]?.emit('click');
  await vi.waitFor(() =>
    expect(dispatch).toHaveBeenCalledWith({ type: 'open_work', directory: work.workDirectory }),
  );
  expect(main.isVisible()).toBe(true);
  app.emit('before-quit', { preventDefault() {} });
});
