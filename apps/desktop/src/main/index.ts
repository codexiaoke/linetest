import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  session,
  shell,
  type IpcMainInvokeEvent,
  type Session,
} from 'electron';
import * as electron from 'electron';
import {
  LINETEST_MEDIA_SCHEME,
  SafeExternalUrlSchema,
  type DesktopRequest,
} from '@linetest/contracts';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { appMenuTemplate } from './app-menu.js';
import {
  windowsTitleBarOverlay,
  workbenchBackgroundColor,
  workbenchWindowChromeOptions,
} from './window-chrome.js';
import { CaptureHud } from './capture-hud.js';
import { COVER_IMAGE_EXTENSIONS } from './project-cover.js';
import { preparePickerDefaultPath } from './projects-directory.js';
import { createMediaProtocolHandler } from './media-protocol.js';
import { exportWorkToMp4 } from './media-exporter.js';
import { destroyOffscreenWindows, OffscreenFrameInspector } from './offscreen-renderer.js';
import { AppConfigStore } from './config-store.js';
import { cleanVoiceRecordings } from './voice-input.js';
import { WorkbenchHostController } from './workbench-controller.js';
import { agentSearchDirs, inspectAgentAvailability } from './agent-process.js';
import { NotificationManager } from './notification-manager.js';
import { resolveTrayIconPath, TrayManager } from './tray-manager.js';

const config = new AppConfigStore();
// 单实例启动时清除异常退出的残留，正常退出则在宿主收回所有识别任务后再兜底一次。
async function cleanVoiceFiles() {
  await cleanVoiceRecordings(config.configDir).catch(() =>
    console.warn('语音指令临时录音清理失败'),
  );
}

const MAX_ACTIVE_NOTIFICATIONS = 16;
const NOTIFICATION_TIMEOUT_MS = 30_000;
/** 作品工作台窗口专用会话分区，使 linetest-media:// 仅暴露给作品窗口而不进入离屏或悬浮窗会话。 */
const WORKBENCH_SESSION_PARTITION = 'linetest-workbench';

// 必须在 app ready 前声明自定义媒体协议为标准、安全、支持流式 Range、Fetch API 与跨源访问（避免 <video> 跨源污染画布）。
protocol.registerSchemesAsPrivileged([
  {
    scheme: LINETEST_MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

/** 仅在未打包开发模式且环境变量指向本机 Vite 服务时加载热更新入口，否则锁定打包后的本地文件。 */
function resolveRendererEntry(): { url: URL; isDev: boolean } {
  const base = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;
  if (base) {
    const url = new URL('renderer/index.html', base.endsWith('/') ? base : base + '/');
    if (
      url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    ) {
      return { url, isDev: true };
    }
  }
  return { url: new URL('../renderer/renderer/index.html', import.meta.url), isDev: false };
}

const rendererEntry = resolveRendererEntry();
const renderer = rendererEntry.url;
const preferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
};
const hud = new CaptureHud(new URL('?mode=capture-hud', renderer), preferences);
let controller: WorkbenchHostController | undefined;
let mediaProtocolSession: Session | undefined;
let quitting = false;
let cleanupStarted = false;
let disposeDesktopEvents: (() => void) | undefined;
let openingWorkbench: Promise<BrowserWindow> | undefined;
const windows = new Set<BrowserWindow>();
const exportsInProgress = new Set<Promise<string>>();
// 窗口身份与对应入口成对校验，悬浮窗和工作台不得互用对方的 URL。
function trustedUrl(window: BrowserWindow) {
  if (windows.has(window)) return renderer.href;
  if (hud.window === window) return hud.url.href;
}
function authorize(event: IpcMainInvokeEvent) {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (
    !window ||
    window.isDestroyed() ||
    event.senderFrame !== event.sender.mainFrame ||
    event.senderFrame.url !== trustedUrl(window)
  )
    throw new Error('拒绝非工作台窗口的请求');
}
/** 保持 macOS 常规应用激活策略并将工作台置前，避免窗口被其他应用遮挡且丢失 Dock 入口。 */
function activateWorkbench(window: BrowserWindow, restoreMinimized = false) {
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
let lastAppliedWindowTheme: 'dark' | 'light' | undefined;

function applyWindowChromeTheme(window: BrowserWindow, theme: 'dark' | 'light') {
  if (window.isDestroyed()) return;
  window.setBackgroundColor?.(workbenchBackgroundColor(theme));
  if (process.platform === 'win32') {
    window.setTitleBarOverlay?.(windowsTitleBarOverlay(theme));
  }
}

async function openWorkbench() {
  const initialTheme =
    lastAppliedWindowTheme ??
    config.resolveTheme(config.read().uiTheme, () =>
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
      ...preferences,
      partition: WORKBENCH_SESSION_PARTITION,
    },
  });
  if (process.platform !== 'darwin') {
    window.setMenuBarVisibility?.(false);
    // 非 macOS 移除原生顶部菜单栏以消除白条；开发态保留常用调试快捷键。
    if (!app.isPackaged) {
      window.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const key = input.key.toLowerCase();
        if (input.key === 'F12' || (input.control && input.shift && key === 'i')) {
          event.preventDefault();
          window.webContents.toggleDevTools();
        } else if (input.control && !input.alt && key === 'r') {
          event.preventDefault();
          if (input.shift) window.webContents.reloadIgnoringCache();
          else window.webContents.reload();
        }
      });
    }
  }
  lastAppliedWindowTheme = initialTheme;
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler((details) => {
    const parsed = details?.url ? SafeExternalUrlSchema.safeParse(details.url) : undefined;
    if (parsed?.success) void shell.openExternal(parsed.data);
    return { action: 'deny' };
  });
  windows.add(window);
  window.on('close', (event) => {
    if (quitting || !controller?.getSnapshot().desktopPrefs.closeToTray) return;
    // 保留工作台、拍摄条和后台任务，原生退出时才释放宿主。
    event.preventDefault();
    window.hide();
  });
  window.on('closed', () => {
    windows.delete(window);
    // 隐藏的成片窗口不应阻止最后一个工作台关闭时退出。
    if (!windows.size) requestQuit();
  });
  if (rendererEntry.isDev) await window.loadURL(renderer.href);
  else await window.loadFile(fileURLToPath(renderer));
  if (!quitting) activateWorkbench(window);
  return window;
}
function showOrCreateWorkbench() {
  if (quitting || !controller) return;
  if (openingWorkbench) return openingWorkbench;
  const window = [...windows].find((item) => !item.isDestroyed());
  if (window) {
    activateWorkbench(window, true);
    return window;
  }
  openingWorkbench = openWorkbench().finally(() => {
    openingWorkbench = undefined;
  });
  return openingWorkbench;
}

function runDesktopAction(action: () => unknown): void {
  if (quitting) return;
  void Promise.resolve()
    .then(() => {
      if (!quitting) return action();
    })
    .catch((error) => console.error('桌面操作失败', error));
}

function showWorkbench() {
  runDesktopAction(showOrCreateWorkbench);
}

/** 系统激活在拍摄期间仅恢复控制条，保留被录窗口的焦点。 */
function handleSystemActivation() {
  runDesktopAction(() => {
    const captureWindow = hud.window;
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.showInactive();
    else return showOrCreateWorkbench();
  });
}

/** 原生菜单只能发送固定界面动作，工作台仍沿用受控入口和内存路由。 */
function showWorkbenchAction(action: 'open_settings' | 'start_capture') {
  runDesktopAction(async () => {
    const window = await showOrCreateWorkbench();
    if (
      !quitting &&
      window &&
      !window.isDestroyed() &&
      !window.webContents.isDestroyed() &&
      window.webContents.mainFrame.url === trustedUrl(window)
    )
      window.webContents.send('workbench:desktop-action', action);
  });
}

function requestQuit() {
  if (quitting) return;
  quitting = true;
  app.quit();
}

/** 原生托盘、通知和窗口共用宿主快照，退出时注销订阅后统一释放。 */
function connectDesktopEvents(host: WorkbenchHostController) {
  const dispatch = (request: DesktopRequest) => runDesktopAction(() => host.dispatch(request));
  const openSettings = () => showWorkbenchAction('open_settings');
  const trayPath = resolveTrayIconPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  });
  const tray =
    'Tray' in electron && typeof electron.Tray === 'function' && existsSync(trayPath)
      ? new TrayManager({
          iconPath: trayPath,
          actions: {
            showWindow: showWorkbench,
            startCapture: () => showWorkbenchAction('start_capture'),
            stopCapture: () => dispatch({ type: 'stop_capture' }),
            cancelCapture: () => dispatch({ type: 'cancel_capture' }),
            openRecentWork: (directory) =>
              runDesktopAction(async () => {
                await showOrCreateWorkbench();
                if (!quitting) await host.dispatch({ type: 'open_work', directory });
              }),
            checkForUpdates: () => dispatch({ type: 'check_for_updates' }),
            openSettings,
            quit: requestQuit,
          },
        })
      : undefined;
  // 原生通知需要强引用才能继续接收点击，计时器随同一条通知一起回收。
  const activeNotifications = new Set<electron.Notification>();
  const notificationTimers = new WeakMap<electron.Notification, ReturnType<typeof setTimeout>>();
  const releaseNotification = (notice: electron.Notification) => {
    if (!activeNotifications.delete(notice)) return false;
    clearTimeout(notificationTimers.get(notice));
    notificationTimers.delete(notice);
    notice.close();
    return true;
  };
  const notifications = new NotificationManager({
    isWindowFocused: () =>
      [...windows].some((w) => !w.isDestroyed() && w.isVisible() && w.isFocused()),
    showNotification: ({ title, body, onClick }) => {
      if (!('Notification' in electron) || !electron.Notification?.isSupported?.()) return;
      if (activeNotifications.size >= MAX_ACTIVE_NOTIFICATIONS) {
        const oldest = activeNotifications.values().next().value;
        if (oldest) releaseNotification(oldest);
      }
      const notice = new electron.Notification({ title, ...(body !== undefined && { body }) });
      activeNotifications.add(notice);
      notificationTimers.set(
        notice,
        setTimeout(() => releaseNotification(notice), NOTIFICATION_TIMEOUT_MS),
      );
      notice.once('click', () => {
        if (releaseNotification(notice)) onClick();
      });
      notice.once('close', () => releaseNotification(notice));
      notice.once('failed', (_event, error) => {
        console.warn('显示桌面通知失败', error);
        releaseNotification(notice);
      });
      try {
        notice.show();
      } catch (error) {
        console.warn('显示桌面通知失败', error);
        releaseNotification(notice);
      }
    },
    ...(process.platform === 'darwin' && {
      bounceDock: () => void app.dock?.bounce?.('informational'),
    }),
    showWindow: showWorkbench,
    onOpenExportedFile: (outputPath) =>
      runDesktopAction(async () => {
        try {
          // 导出完成后文件仍可能被移走或替换，点击时重新检查文件类型。
          if (lstatSync(outputPath, { throwIfNoEntry: false })?.isFile())
            shell.showItemInFolder(outputPath);
        } finally {
          await showOrCreateWorkbench();
        }
      }),
    onOpenUpdate: openSettings,
  });
  const unsubscribe = host.subscribe((snapshot) => {
    if (quitting) return;
    if (snapshot.uiTheme !== lastAppliedWindowTheme) {
      lastAppliedWindowTheme = snapshot.uiTheme;
      for (const window of windows) applyWindowChromeTheme(window, snapshot.uiTheme);
    }
    tray?.update(snapshot);
    notifications.update(snapshot);
    hud.update(snapshot.capture, windows.values().next().value, (req) => host.dispatch(req));
    const subscribers = hud.window ? [...windows, hud.window] : windows;
    for (const window of subscribers)
      if (
        !window.isDestroyed() &&
        !window.webContents.isDestroyed() &&
        window.webContents.mainFrame.url === trustedUrl(window)
      )
        window.webContents.send('workbench:changed', snapshot);
  });
  return () => {
    unsubscribe();
    tray?.dispose();
    notifications.dispose();
    for (const notice of activeNotifications) releaseNotification(notice);
  };
}

app.on('window-all-closed', () => {
  if (!windows.size) requestQuit();
});
app.on('before-quit', (event) => {
  quitting = true;
  if (!controller) return;
  event.preventDefault();
  if (cleanupStarted) return;
  cleanupStarted = true;
  // 先取消队列并回收原生资源，等编码子进程和临时文件收尾后再放行退出。
  disposeDesktopEvents?.();
  disposeDesktopEvents = undefined;
  hud.close();
  const host = controller;
  ipcMain.removeHandler('workbench:builtin-provider-catalog');
  ipcMain.removeHandler('workbench:snapshot');
  ipcMain.removeHandler('workbench:dispatch');
  ipcMain.removeHandler('workbench:asset');
  ipcMain.removeHandler('workbench:asset-understanding');
  ipcMain.removeHandler('workbench:video-proxy-index');
  ipcMain.removeHandler('workbench:report-proxy-decode-failure');
  ipcMain.removeHandler('workbench:project-cover');
  ipcMain.removeHandler('workbench:recognize-voice');
  ipcMain.removeHandler('workbench:preview-speech-profile');
  ipcMain.removeHandler('workbench:preview-audio-preset');
  ipcMain.removeHandler('workbench:intake-composer-files');
  ipcMain.removeHandler('workbench:save-pasted-image-asset');
  ipcMain.removeHandler('workbench:custom-scene');
  ipcMain.removeHandler('workbench:custom-scene-source');
  ipcMain.removeHandler('workbench:preflight-export');
  ipcMain.removeHandler('workbench:capture-windows');
  ipcMain.removeHandler('workbench:capture-events');
  mediaProtocolSession?.protocol.unhandle(LINETEST_MEDIA_SCHEME);
  mediaProtocolSession = undefined;
  nativeTheme.off('updated', host.broadcast);
  void host
    .close()
    .finally(async () => {
      destroyOffscreenWindows();
      await Promise.allSettled(exportsInProgress);
      await cleanVoiceFiles();
    })
    .then(() => {
      controller = undefined;
      app.quit();
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
});
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', handleSystemActivation);
  app.on('activate', handleSystemActivation);
  app
    .whenReady()
    .then(async () => {
      if (quitting) return;
      // macOS 使用中文系统菜单；Windows/Linux 隐藏原生菜单栏，避免顶部叠加白色英文 File/Edit 条。
      if (process.platform === 'darwin')
        electron.Menu.setApplicationMenu(
          electron.Menu.buildFromTemplate(appMenuTemplate('Linetest', app.isPackaged)),
        );
      else electron.Menu.setApplicationMenu(null);
      if (process.platform === 'darwin' && !app.isPackaged) {
        const devIconPath = fileURLToPath(new URL('../../build/icon.png', import.meta.url));
        if (existsSync(devIconPath)) app.dock?.setIcon?.(devIconPath);
      }
      await cleanVoiceFiles();
      if (quitting) return;
      // 桌面端仅向创作者暴露「自动模式」与「完全访问」，启动时把缺省/旧档位统一收口到自动模式。
      const initialConfig = config.read();
      if (nativeTheme.themeSource !== initialConfig.uiTheme) {
        nativeTheme.themeSource = initialConfig.uiTheme;
      }
      if (
        initialConfig.agentPermissionMode !== 'auto' &&
        initialConfig.agentPermissionMode !== 'full_access'
      ) {
        config.write({ ...initialConfig, agentPermissionMode: 'auto' });
      }
      const host = new WorkbenchHostController({
        config,
        ...(app.isPackaged && {
          builtinSkillsDir: join(process.resourcesPath, 'skills', 'linetest-director'),
        }),
        appVersion: app.getVersion?.() || '0.1.0',
        enableAutoUpdateCheck: true,
        openExternalUrl: (url) => shell.openExternal(SafeExternalUrlSchema.parse(url)),
        openPathInExplorer: async (directory) => {
          if (
            !lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
            realpathSync.native(directory) !== directory
          )
            throw new Error('技能目录已变化，请重试');
          const error = await shell.openPath(directory);
          if (error) throw new Error(error);
        },
        revealFileInExplorer: async (filePath) => {
          if (!lstatSync(filePath, { throwIfNoEntry: false })?.isFile())
            throw new Error('导出的视频文件不存在');
          shell.showItemInFolder(filePath);
        },
        frames: new OffscreenFrameInspector(),
        exportWork: (...args) => {
          const job = exportWorkToMp4(...args);
          exportsInProgress.add(job);
          return job.finally(() => exportsInProgress.delete(job));
        },
        systemTheme: () => {
          if (nativeTheme.themeSource !== 'system') nativeTheme.themeSource = 'system';
          return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
        },
        chooseCoverImageFile: async () => {
          const result = await dialog.showOpenDialog({
            title: '选择作品封面图片',
            properties: ['openFile'],
            filters: [{ name: '图片文件 (PNG / JPG / WebP)', extensions: COVER_IMAGE_EXTENSIONS }],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        chooseComposerFiles: async (mode) => {
          const result = await dialog.showOpenDialog({
            title: mode === 'folder' ? '关联本地素材文件夹' : '选择素材或参考文稿',
            properties:
              mode === 'folder'
                ? ['openDirectory', 'multiSelections']
                : ['openFile', 'multiSelections'],
            ...(mode === 'files'
              ? {
                  filters: [
                    {
                      name: '素材与参考文稿',
                      extensions: [
                        'mp4',
                        'mov',
                        'webm',
                        'mkv',
                        'm4v',
                        'png',
                        'jpg',
                        'jpeg',
                        'webp',
                        'gif',
                        'mp3',
                        'wav',
                        'm4a',
                        'aac',
                        'flac',
                        'ogg',
                        'md',
                        'markdown',
                        'txt',
                        'srt',
                        'vtt',
                        'json',
                        'csv',
                      ],
                    },
                  ],
                }
              : {}),
          });
          return result.canceled ? [] : result.filePaths;
        },
        chooseDirectory: async (action) => {
          const create = action !== 'open_work';
          const defaultPath = preparePickerDefaultPath(
            host.getSnapshot().projectsDirectory,
            create ? 'create' : 'open',
          );
          const result = await dialog.showOpenDialog({
            title: create ? '选择新作品的目录' : '打开作品目录',
            ...(defaultPath ? { defaultPath } : {}),
            properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        chooseCourseDirectory: async (action) => {
          const create = action === 'create_course';
          const defaultPath = preparePickerDefaultPath(
            host.getSnapshot().projectsDirectory,
            create ? 'create' : 'open',
          );
          const result = await dialog.showOpenDialog({
            title: create ? '选择新课程的目录' : '打开课程目录',
            ...(defaultPath ? { defaultPath } : {}),
            properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        chooseProjectsDirectory: async () => {
          const defaultPath = preparePickerDefaultPath(
            host.getSnapshot().projectsDirectory,
            'open',
          );
          const result = await dialog.showOpenDialog({
            title: '选择默认作品库目录',
            ...(defaultPath ? { defaultPath } : {}),
            properties: ['openDirectory', 'createDirectory'],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        confirmInterruptWork: async ({ title, reasons }) => {
          const window = await showOrCreateWorkbench();
          if (quitting || !window || window.isDestroyed()) return 'stay';
          const heading = `《${title}》还没做完`;
          const message = reasons.join('\n');
          const restart = [
            reasons.some((reason) => reason.includes('导出')) && '导出',
            reasons.some((reason) => reason.includes('录屏')) && '录屏',
          ].filter(Boolean);
          const detail = restart.length
            ? `切换后这些会被中断，${restart.join('和')}需要重新开始。`
            : '切换后这些会被中断。';
          // macOS 原生对话框不显示标题栏，改用主消息展示作品标题。
          const result = await dialog.showMessageBox(window, {
            type: 'warning',
            title: heading,
            message: process.platform === 'darwin' ? heading : message,
            detail: process.platform === 'darwin' ? `${message}\n\n${detail}` : detail,
            buttons: ['留下', '中断并切换'],
            defaultId: 0,
            cancelId: 0,
          });
          return result.response === 1 ? 'interrupt' : 'stay';
        },
        confirmTemporaryLocation: async (directory) => {
          const result = await dialog.showMessageBox({
            type: 'warning',
            title: '临时目录提醒',
            message: '该位置是系统临时目录，可能被系统自动清理，导致作品丢失',
            detail: `当前目录：${directory}\n建议重新选择默认作品库或其他持久目录。`,
            buttons: ['重新选择', '仍然在此创建'],
            defaultId: 0,
            cancelId: 0,
          });
          return result.response === 1 ? 'proceed' : 'reselect';
        },
        inspectAgentAvailability: async () => inspectAgentAvailability(await agentSearchDirs()),
        autoConnectAgent: true,
      });
      controller = host;
      const workbenchSession = session.fromPartition(WORKBENCH_SESSION_PARTITION);
      // 仅在作品窗口专用会话上注册只读视频媒体协议，退出时同步注销。
      workbenchSession.protocol.handle(
        LINETEST_MEDIA_SCHEME,
        createMediaProtocolHandler((kind, assetId, signal) =>
          host.resolveMediaStream(kind, assetId, signal),
        ),
      );
      mediaProtocolSession = workbenchSession;
      disposeDesktopEvents = connectDesktopEvents(host);
      nativeTheme.on('updated', host.broadcast);
      ipcMain.handle('workbench:builtin-provider-catalog', (event) => {
        authorize(event);
        return host.readBuiltinProviderCatalog();
      });
      ipcMain.handle('workbench:snapshot', (event) => {
        authorize(event);
        return host.getSnapshot();
      });
      ipcMain.handle('workbench:asset', (event, raw: unknown) => {
        authorize(event);
        return host.readAsset(raw);
      });
      ipcMain.handle(
        'workbench:asset-understanding',
        (event, raw: unknown, includeKeyframes: unknown) => {
          authorize(event);
          return host.readAssetUnderstanding(raw, includeKeyframes);
        },
      );
      ipcMain.handle('workbench:video-proxy-index', (event, raw: unknown) => {
        authorize(event);
        return host.readVideoProxyIndex(raw);
      });
      ipcMain.handle('workbench:report-proxy-decode-failure', (event, raw: unknown) => {
        authorize(event);
        return host.reportProxyDecodeFailure(raw);
      });
      ipcMain.handle(
        'workbench:project-cover',
        (event, rawKind: unknown, rawDirectory: unknown) => {
          authorize(event);
          return host.readProjectCover(rawKind, rawDirectory);
        },
      );
      ipcMain.handle('workbench:recognize-voice', (event, raw: unknown) => {
        authorize(event);
        return host.recognizeVoice(raw);
      });
      ipcMain.handle('workbench:preview-speech-profile', (event, id: unknown, text?: unknown) => {
        authorize(event);
        return host.previewSpeechProfile(id, text);
      });
      ipcMain.handle('workbench:preview-audio-preset', (event, kind: unknown, id: unknown) => {
        authorize(event);
        return host.previewAudioPreset(kind, id);
      });
      ipcMain.handle('workbench:intake-composer-files', (event, raw: unknown) => {
        authorize(event);
        const input =
          raw && typeof raw === 'object'
            ? (raw as { paths?: string[]; mode?: 'files' | 'folder' })
            : undefined;
        return host.intakeComposerFiles(input);
      });
      ipcMain.handle('workbench:save-pasted-image-asset', (event, raw: unknown) => {
        authorize(event);
        return host.savePastedImageAsset(
          raw as { name: string; mimeType: 'image/png' | 'image/jpeg'; data: string },
        );
      });
      ipcMain.handle('workbench:custom-scene', (event, raw: unknown) => {
        authorize(event);
        return host.readCustomScene(raw);
      });
      ipcMain.handle('workbench:custom-scene-source', (event, raw: unknown) => {
        authorize(event);
        return host.readCustomSceneSource(raw);
      });
      ipcMain.handle('workbench:preflight-export', (event, raw: unknown) => {
        authorize(event);
        return host.preflightExport(raw);
      });
      ipcMain.handle('workbench:capture-windows', (event) => {
        authorize(event);
        return host.listCaptureWindows();
      });
      ipcMain.handle('workbench:capture-events', (event, raw: unknown) => {
        authorize(event);
        return host.readCaptureEvents(raw);
      });
      ipcMain.handle('workbench:dispatch', async (event, raw: unknown) => {
        authorize(event);
        await host.dispatch(raw);
        if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'set_ui_theme') {
          const next = config.read().uiTheme;
          if (nativeTheme.themeSource !== next) nativeTheme.themeSource = next;
        }
      });
      host.broadcast();
      await showOrCreateWorkbench();
      const initialWork = process.env['LINETEST_OPEN_WORK']?.trim();
      if (!quitting && initialWork) {
        await host
          .dispatch({ type: 'open_work', directory: initialWork })
          .catch((e) => console.error('启动打开指定作品失败', e));
      }
    })
    .catch((e) => {
      if (quitting) return;
      console.error(e);
      app.exit(1);
    });
}
