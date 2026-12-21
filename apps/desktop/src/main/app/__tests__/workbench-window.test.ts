import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import {
  captureSnapshot,
  captureTarget,
  idle,
  resetWorkbenchWindowMocks,
  startWorkbenchApp as start,
} from './workbench-window-harness.js';

afterEach(resetWorkbenchWindowMocks);

it('工作台入口拒绝页面导航与新窗口，只向存活的工作台主帧广播，重复启动聚焦现有窗口', async () => {
  const { app, contents, focus, restore, subscribe } = await start(true);
  expect(contents.mainFrame.url).toContain('/renderer/renderer/index.html');
  const navigation = { preventDefault: vi.fn() };
  contents.emit('will-navigate', navigation);
  expect(navigation.preventDefault).toHaveBeenCalledOnce();
  expect(contents.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({ action: 'deny' });
  const broadcast = subscribe.mock.calls[0]?.[0];
  if (!broadcast) throw new Error('工作台尚未订阅快照');
  const snapshot = idle;
  broadcast(snapshot);
  expect(contents.send).toHaveBeenCalledWith('workbench:changed', snapshot);
  contents.isDestroyed.mockReturnValue(true);
  broadcast(snapshot);
  contents.isDestroyed.mockReturnValue(false);
  contents.mainFrame.url = 'about:blank';
  broadcast(snapshot);
  expect(contents.send).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
  if (process.platform === 'darwin') {
    expect(app.setActivationPolicy).toHaveBeenCalledWith('regular');
    expect(app.dock.show).toHaveBeenCalledOnce();
    expect(app.focus).toHaveBeenCalledWith({ steal: true });
  }
  focus.mockClear();
  app.emit('second-instance');
  await Promise.resolve();
  expect(restore).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
  app.emit('activate');
  await Promise.resolve();
  expect(restore).toHaveBeenCalledTimes(2);
  expect(focus).toHaveBeenCalledTimes(2);
});

it('启动时先配置服务和内置导演的系统代理，切换直连不影响工作台媒体分区', async () => {
  const { fromPartition, hostOptions } = await start(true);
  const options = hostOptions.mock.calls[0]?.[0];
  expect(options?.setSystemProxy).toBeTypeOf('function');
  await options?.setSystemProxy?.(false);
  for (const name of ['linetest-services', 'linetest-builtin-director', 'linetest-workbench']) {
    const index = fromPartition.mock.calls.findIndex(([partition]) => partition === name);
    const network = fromPartition.mock.results[index]?.value;
    if (!network) throw new Error('缺少会话 ' + name);
    if (name === 'linetest-workbench') {
      expect(network.setProxy).not.toHaveBeenCalled();
      expect(network.closeAllConnections).not.toHaveBeenCalled();
    } else {
      expect(network.setProxy).toHaveBeenCalledBefore(hostOptions);
      expect(network.setProxy.mock.calls).toEqual([[{ mode: 'system' }], [{ mode: 'direct' }]]);
      expect(network.closeAllConnections).toHaveBeenCalledTimes(2);
    }
  }
});

it('第二个实例直接退出，工作台不会开始初始化', async () => {
  const { app, subscribe } = await start(false);
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.whenReady).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

it.each(['idle', 'before-quit'])(
  '拍摄中仅授权独立悬浮窗及其精确入口，%s 时回收窗口、快捷键并聚焦主窗',
  async (exit) => {
    const { app, subscribe, windows, handle, register, unregister, dispatch, getSnapshot } =
      await start(true);
    const main = [...windows.values()][0];
    const broadcast = subscribe.mock.calls[0]?.[0];
    const snapshot = handle.mock.calls.find(([name]) => name === 'workbench:snapshot')?.[1];
    if (!main || !broadcast || !snapshot) throw Error('缺少工作台入口');
    broadcast(captureSnapshot({ ...captureTarget, status: 'countdown', remainingSeconds: 3 }));
    await Promise.resolve();
    const hud = [...windows.values()][1];
    if (!hud) throw Error('缺少悬浮窗');
    expect(hud.options).toMatchObject({
      x: 230,
      y: 686,
      width: 560,
      height: 112,
      show: false,
      transparent: true,
      frame: false,
    });
    expect(hud.setContentProtection).toHaveBeenCalledWith(true);
    expect(hud.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    expect(hud.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    expect(hud.showInactive).toHaveBeenCalledOnce();
    expect(main.hide).toHaveBeenCalledOnce();
    app.emit('window-all-closed');
    expect(app.quit).not.toHaveBeenCalled();
    const contents = hud.webContents;
    const url = contents.mainFrame.url;
    expect(url).toBe(main.webContents.mainFrame.url + '?mode=capture-hud');
    const event = { sender: contents, senderFrame: contents.mainFrame };
    snapshot(event);
    expect(getSnapshot).toHaveBeenCalledOnce();
    expect(() => snapshot({ sender: contents, senderFrame: { ...contents.mainFrame } })).toThrow(
      '拒绝',
    );
    contents.mainFrame.url = main.webContents.mainFrame.url;
    expect(() => snapshot(event)).toThrow('拒绝');
    contents.send.mockClear();
    const recording = captureSnapshot({ ...captureTarget, status: 'recording', startedAtMs: 0 });
    broadcast(recording);
    expect(contents.send).not.toHaveBeenCalled();
    contents.mainFrame.url = url;
    broadcast(recording);
    expect(contents.send).toHaveBeenCalledOnce();
    expect(windows.size).toBe(2);
    const keys = [
      'CommandOrControl+Shift+.',
      'CommandOrControl+Shift+R',
      'CommandOrControl+Shift+Escape',
    ];
    expect(register.mock.calls.map(([key]) => key)).toEqual(keys);
    for (const [, action] of register.mock.calls) action();
    expect(dispatch.mock.calls).toEqual([
      [{ type: 'stop_capture' }],
      [{ type: 'retake_capture' }],
      [{ type: 'cancel_capture' }],
    ]);
    main.show.mockClear();
    main.focus.mockClear();
    if (exit === 'idle') broadcast(idle);
    else app.emit('before-quit', { preventDefault() {} });
    expect(unregister.mock.calls.flat()).toEqual(keys);
    expect(hud.destroy).toHaveBeenCalledOnce();
    expect(main.restore).toHaveBeenCalledOnce();
    expect(main.show).toHaveBeenCalledOnce();
    expect(main.focus).toHaveBeenCalledOnce();
    expect(() => snapshot(event)).toThrow('拒绝');
  },
);

it('已有应用占用部分按键时仍可开拍，结束时只注销已注册的快捷键', async () => {
  const { subscribe, register, unregister, windows } = await start(true);
  register.mockReturnValueOnce(false).mockImplementationOnce(() => {
    throw Error('无法注册');
  });
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const broadcast = subscribe.mock.calls[0]?.[0];
    if (!broadcast) throw Error('缺少快照订阅');
    broadcast(captureSnapshot({ ...captureTarget, status: 'recording', startedAtMs: 0 }));
    await Promise.resolve();
    expect([...windows.values()][1]?.showInactive).toHaveBeenCalledOnce();
    broadcast(idle);
    expect(unregister).toHaveBeenCalledExactlyOnceWith('CommandOrControl+Shift+Escape');
  } finally {
    warning.mockRestore();
  }
});

it('中断确认先恢复并聚焦工作台，默认和取消均留下，只有第二个按钮允许切换', async () => {
  const { app, windows, hostOptions, showMessageBox } = await start(true);
  const main = [...windows.values()][0];
  const confirm = hostOptions.mock.lastCall?.[0].confirmInterruptWork;
  if (!main || !confirm) throw Error('缺少工作台或中断确认回调');
  main.hide();
  main.focus.mockClear();
  const work = { title: '示例', reasons: ['导演正在工作', '正在导出 63%'] };
  expect(await confirm(work)).toBe('stay');
  expect(main.isVisible()).toBe(true);
  expect(main.restore).toHaveBeenCalledBefore(showMessageBox);
  expect(main.focus).toHaveBeenCalledBefore(showMessageBox);
  expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(main, {
    type: 'warning',
    title: '《示例》还没做完',
    message: process.platform === 'darwin' ? '《示例》还没做完' : '导演正在工作\n正在导出 63%',
    detail:
      process.platform === 'darwin'
        ? '导演正在工作\n正在导出 63%\n\n切换后这些会被中断，导出需要重新开始。'
        : '切换后这些会被中断，导出需要重新开始。',
    buttons: ['留下', '中断并切换'],
    defaultId: 0,
    cancelId: 0,
  });
  showMessageBox.mockResolvedValueOnce({ response: 1 });
  expect(await confirm(work)).toBe('interrupt');
  app.quit();
});

it.each(['win32', 'linux'])('%s 正式版主窗接管菜单快捷键，关闭沿用托盘偏好', async (platform) => {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: platform },
      resourcesPath: { value: tmpdir() },
    }),
  );
  const { app, contents, windows, broadcast, didQuit, closeHost } = await start(true, {
    isPackaged: true,
    initial: { ...idle, desktopPrefs: { ...idle.desktopPrefs, closeToTray: true } },
  });
  const main = windows.get(contents);
  if (!main) throw Error('缺少主窗口');
  expect(contents.listenerCount('before-input-event')).toBe(1);
  function press(key: string, control = true) {
    const preventDefault = vi.fn();
    contents.emit('before-input-event', { preventDefault }, { type: 'keyDown', key, control });
    return preventDefault;
  }
  expect(press('c')).not.toHaveBeenCalled();
  expect(press('F12', false)).not.toHaveBeenCalled();
  expect(press('=')).toHaveBeenCalledOnce();
  press('-');
  press('0');
  expect(contents.setZoomLevel.mock.calls).toEqual([[2], [1], [0]]);
  press('F11', false);
  main.isFullScreen.mockReturnValue(true);
  press('F11', false);
  expect(main.setFullScreen.mock.calls).toEqual([[true], [false]]);

  const close = vi.spyOn(main, 'close');
  expect(press('w')).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(main.hide).toHaveBeenCalledOnce();
  expect(main.isDestroyed()).toBe(false);
  expect(app.quit).not.toHaveBeenCalled();
  main.show();
  broadcast({ ...idle, desktopPrefs: { ...idle.desktopPrefs, closeToTray: false } });
  press('w');
  await vi.waitFor(() => expect(didQuit).toHaveBeenCalledOnce());
  expect(main.isDestroyed()).toBe(true);
  expect(closeHost).toHaveBeenCalledOnce();
});

it('主题切换时同步更新主窗口底色，并在 Windows 上同步更新标题栏叠加层图标配色', async () => {
  const { app, windows, broadcast, setApplicationMenu } = await start(true);
  const main = [...windows.values()][0];
  if (!main) throw Error('缺少主窗口');
  if (process.platform === 'darwin') {
    expect(setApplicationMenu).toHaveBeenCalledWith(expect.any(Array));
    expect(main.webContents.listenerCount('before-input-event')).toBe(0);
  } else {
    expect(setApplicationMenu).toHaveBeenCalledWith(null);
    expect(main.setMenuBarVisibility).toHaveBeenCalledWith(false);
  }
  broadcast({ ...idle, uiTheme: 'light' });
  expect(main.setBackgroundColor).toHaveBeenLastCalledWith('#eceef2');
  if (process.platform === 'win32') {
    expect(main.setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#20232b',
      height: 38,
    });
  }
  broadcast({ ...idle, uiTheme: 'dark' });
  expect(main.setBackgroundColor).toHaveBeenLastCalledWith('#09090c');
  if (process.platform === 'win32') {
    expect(main.setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#f2f2f4',
      height: 38,
    });
  }
  app.quit();
});

it.each(['disposed', 'crashed', 'destroyed'])(
  '主帧不可用（%s）时跳过广播，IPC 统一拒绝请求',
  async (state) => {
    const { contents, handle, broadcast } = await start(true);
    const snapshot = handle.mock.calls.find(([name]) => name === 'workbench:snapshot')?.[1];
    if (!snapshot) throw Error('缺少快照处理器');
    const event = { sender: contents, senderFrame: contents.mainFrame };
    if (state === 'destroyed') contents.isDestroyed.mockReturnValue(true);
    if (state === 'crashed') Object.assign(contents, { isCrashed: () => true });
    if (state === 'disposed') {
      Object.defineProperty(contents, 'mainFrame', {
        get() {
          throw new Error('Render frame was disposed before WebFrameMain could be accessed');
        },
      });
    }
    expect(() => broadcast(idle)).not.toThrow();
    expect(contents.send).not.toHaveBeenCalled();
    expect(() => snapshot(event)).toThrow('拒绝非工作台窗口的请求');
  },
);

it('异常退出延迟重载原工作台入口，同窗 60 秒内至多三次，过期后恢复额度', async () => {
  const { contents, windows, focus } = await start(true);
  const main = windows.get(contents);
  if (!main) throw Error('缺少工作台');
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const load = vi.spyOn(main, 'loadFile');
  const entry = contents.mainFrame.url;
  const gone = (reason = 'crashed') =>
    contents.emit('render-process-gone', {}, { reason, exitCode: 7 });
  gone('clean-exit');
  expect(vi.getTimerCount()).toBe(0);
  expect(warn).not.toHaveBeenCalled();
  contents.mainFrame.url = 'about:blank';
  gone();
  gone();
  vi.advanceTimersByTime(199);
  expect(load).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(load).toHaveBeenCalledOnce();
  expect(contents.mainFrame.url).toBe(entry);
  expect(JSON.stringify(warn.mock.calls)).toMatch(/crashed.*7/);
  for (const reason of ['oom', 'killed', 'crashed']) {
    gone(reason);
    vi.advanceTimersByTime(200);
  }
  expect(load).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(warn.mock.calls)).toContain('上限');
  vi.advanceTimersByTime(60_000);
  gone();
  vi.advanceTimersByTime(200);
  expect(load).toHaveBeenCalledTimes(4);
  expect(focus).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['closed', 'before-quit'])('重载等待期间 %s 不再重载工作台', async (event) => {
  const { app, contents, windows } = await start(true);
  const main = windows.get(contents);
  if (!main) throw Error('缺少工作台');
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const load = vi.spyOn(main, 'loadFile');
  const crash = () => contents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 1 });
  crash();
  expect(vi.getTimerCount()).toBe(1);
  if (event === 'closed') {
    main.destroy();
    expect(vi.getTimerCount()).toBe(0);
  } else app.emit('before-quit', { preventDefault() {} });
  vi.advanceTimersByTime(200);
  crash();
  expect(load).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('开发态只重载可信入口，加载拒绝时仅记录警告', async () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
  const { contents, windows } = await start(true);
  const main = windows.get(contents);
  if (!main) throw Error('缺少工作台');
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const load = vi.spyOn(main, 'loadURL').mockRejectedValueOnce(new Error('连接失败'));
  contents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await vi.advanceTimersByTimeAsync(200);
  expect(load).toHaveBeenCalledExactlyOnceWith('http://localhost:5173/renderer/index.html');
  expect(JSON.stringify(warn.mock.calls)).toContain('重载失败');
  expect(vi.getTimerCount()).toBe(0);
});
