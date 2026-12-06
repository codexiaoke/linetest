import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  type IpcMainInvokeEvent,
} from 'electron';
import { fileURLToPath } from 'node:url';
import { MEDIA_EXTENSIONS } from './asset-ingest.js';
import { exportWorkToMp4 } from './media-exporter.js';
import { destroyOffscreenWindows, OffscreenFrameInspector } from './offscreen-renderer.js';
import { WorkbenchHostController } from './workbench-controller.js';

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
let controller: WorkbenchHostController | undefined;
let cleaned = false;
let quitting = false;
const windows = new Set<BrowserWindow>();
const exportsInProgress = new Set<Promise<string>>();
function authorize(event: IpcMainInvokeEvent) {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (
    !window ||
    !windows.has(window) ||
    event.senderFrame !== event.sender.mainFrame ||
    event.senderFrame.url !== renderer.href
  )
    throw new Error('拒绝非工作台窗口的请求');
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
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
    },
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
}
// 先由队列取消离屏任务，再等待编码子进程退出与临时文件清理，最后放行第二次退出。
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (cleaned || !controller) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  const host = controller;
  ipcMain.removeHandler('workbench:snapshot');
  ipcMain.removeHandler('workbench:dispatch');
  ipcMain.removeHandler('workbench:asset');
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
  app.on('second-instance', () => {
    const window = [...windows].find((item) => !item.isDestroyed());
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app
    .whenReady()
    .then(async () => {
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
            filters: [{ name: '图片、视频与音频', extensions: MEDIA_EXTENSIONS }],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
        chooseDirectory: async () => {
          const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
          return result.canceled ? undefined : result.filePaths[0];
        },
      });
      controller = host;
      host.subscribe((snapshot) => {
        for (const window of windows)
          if (
            !window.isDestroyed() &&
            !window.webContents.isDestroyed() &&
            window.webContents.mainFrame.url === renderer.href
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
