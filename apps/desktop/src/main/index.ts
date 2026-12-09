import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  type IpcMainInvokeEvent,
} from 'electron';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CaptureHud } from './capture-hud.js';
import { MEDIA_EXTENSIONS } from './asset-ingest.js';
import { exportWorkToMp4 } from './media-exporter.js';
import { destroyOffscreenWindows, OffscreenFrameInspector } from './offscreen-renderer.js';
import { WorkbenchHostController } from './workbench-controller.js';
import { agentSearchDirs, detectInstalledAgents } from './agent-process.js';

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
let cleaned = false;
let quitting = false;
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
async function openWorkbench() {
  const isMac = process.platform === 'darwin';
  const window = new BrowserWindow({
    title: 'Linetest',
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0b0e14',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 15 },
        }
      : {}),
    webPreferences: preferences,
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  windows.add(window);
  window.on('closed', () => {
    windows.delete(window);
    // 隐藏的成片窗口不应阻止最后一个工作台关闭时退出。
    if (!windows.size && !quitting) app.quit();
  });
  if (rendererEntry.isDev) await window.loadURL(renderer.href);
  else await window.loadFile(fileURLToPath(renderer));
  activateWorkbench(window);
}
// 先由队列取消离屏任务，再等待编码子进程退出与临时文件清理，最后放行第二次退出。
app.on('window-all-closed', () => {
  if (!windows.size && !quitting) app.quit();
});
app.on('before-quit', (event) => {
  if (cleaned || !controller) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  hud.close();
  const host = controller;
  ipcMain.removeHandler('workbench:snapshot');
  ipcMain.removeHandler('workbench:dispatch');
  ipcMain.removeHandler('workbench:asset');
  ipcMain.removeHandler('workbench:preview-speech-profile');
  ipcMain.removeHandler('workbench:preview-audio-preset');
  ipcMain.removeHandler('workbench:custom-scene');
  ipcMain.removeHandler('workbench:custom-scene-source');
  ipcMain.removeHandler('workbench:custom-scene-save');
  ipcMain.removeHandler('workbench:preflight-export');
  ipcMain.removeHandler('workbench:capture-windows');
  ipcMain.removeHandler('workbench:capture-events');
  nativeTheme.off('updated', host.broadcast);
  void host
    .close()
    .finally(async () => {
      destroyOffscreenWindows();
      await Promise.allSettled(exportsInProgress);
    })
    .then(() => {
      cleaned = true;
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
  const focusExistingWorkbench = () => {
    if (hud.window) return hud.window.showInactive();
    const window = [...windows].find((item) => !item.isDestroyed());
    if (window) activateWorkbench(window, true);
  };
  app.on('second-instance', focusExistingWorkbench);
  app.on('activate', focusExistingWorkbench);
  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'darwin' && !app.isPackaged) {
        const devIconPath = fileURLToPath(new URL('../../build/icon.png', import.meta.url));
        if (existsSync(devIconPath)) app.dock?.setIcon?.(devIconPath);
      }
      const host = new WorkbenchHostController({
        frames: new OffscreenFrameInspector(),
        exportWork: (...args) => {
          const job = exportWorkToMp4(...args);
          exportsInProgress.add(job);
          return job.finally(() => exportsInProgress.delete(job));
        },
        systemTheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
        chooseAssetFile: async () => {
          const result = await dialog.showOpenDialog({
            properties: ['openFile'],
            filters: [{ name: '图片、视频、音频与 3D 模型', extensions: MEDIA_EXTENSIONS }],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        chooseDirectory: async () => {
          const result = await dialog.showOpenDialog({
            properties: ['openDirectory', 'createDirectory'],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        chooseCourseDirectory: async (action) => {
          const create = action === 'create_course';
          const result = await dialog.showOpenDialog({
            title: create ? '选择新课程的目录' : '打开课程目录',
            properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        detectAgents: async () => detectInstalledAgents(await agentSearchDirs()),
        autoConnectAgent: true,
      });
      controller = host;
      host.subscribe((snapshot) => {
        if (quitting) return;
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
      nativeTheme.on('updated', host.broadcast);
      ipcMain.handle('workbench:snapshot', (event) => {
        authorize(event);
        return host.getSnapshot();
      });
      ipcMain.handle('workbench:asset', (event, raw: unknown) => {
        authorize(event);
        return host.readAsset(raw);
      });
      ipcMain.handle('workbench:preview-speech-profile', (event, id: unknown, text?: unknown) => {
        authorize(event);
        return host.previewSpeechProfile(id, text);
      });
      ipcMain.handle('workbench:preview-audio-preset', (event, kind: unknown, id: unknown) => {
        authorize(event);
        return host.previewAudioPreset(kind, id);
      });
      ipcMain.handle('workbench:custom-scene', (event, raw: unknown) => {
        authorize(event);
        return host.readCustomScene(raw);
      });
      ipcMain.handle('workbench:custom-scene-source', (event, raw: unknown) => {
        authorize(event);
        return host.readCustomSceneSource(raw);
      });
      ipcMain.handle(
        'workbench:custom-scene-save',
        (event, rawPath: unknown, rawSource: unknown) => {
          authorize(event);
          return host.saveCustomSceneSource(rawPath, rawSource);
        },
      );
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
      ipcMain.handle('workbench:dispatch', (event, raw: unknown) => {
        authorize(event);
        return host.dispatch(raw);
      });
      await openWorkbench();
      const initialWork = process.env['LINETEST_OPEN_WORK']?.trim();
      if (initialWork) {
        await host
          .dispatch({ type: 'open_work', directory: initialWork })
          .catch((e) => console.error('启动打开指定作品失败', e));
      }
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
}
