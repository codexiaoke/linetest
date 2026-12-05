import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  type IpcMainInvokeEvent,
} from 'electron';
import { fileURLToPath } from 'node:url';
import { WorkbenchHostController } from './workbench-controller.js';

const renderer = new URL('../renderer/renderer/index.html', import.meta.url);
let controller: WorkbenchHostController | undefined;
let cleaned = false;
let quitting = false;
const windows = new Set<BrowserWindow>();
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
  const window = new BrowserWindow({
    title: 'Linetest',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
    },
  });
  windows.add(window);
  window.on('closed', () => windows.delete(window));
  await window.loadFile(fileURLToPath(renderer));
}
// 程序退出前等待 ACP 进程组、工具套接字及 SQLite 连接回收，再放行第二次退出。
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (cleaned || !controller) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  const host = controller;
  ipcMain.removeHandler('workbench:snapshot');
  ipcMain.removeHandler('workbench:dispatch');
  nativeTheme.off('updated', host.broadcast);
  void host
    .close()
    .then(() => {
      cleaned = true;
      app.quit();
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
});
app
  .whenReady()
  .then(async () => {
    const host = new WorkbenchHostController({
      systemTheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      chooseDirectory: async () => {
        const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
        return result.canceled ? undefined : result.filePaths[0];
      },
    });
    controller = host;
    host.subscribe((snapshot) => {
      for (const window of windows)
        if (!window.isDestroyed()) window.webContents.send('workbench:changed', snapshot);
    });
    nativeTheme.on('updated', host.broadcast);
    ipcMain.handle('workbench:snapshot', (event) => {
      authorize(event);
      return host.getSnapshot();
    });
    ipcMain.handle('workbench:dispatch', (event, raw: unknown) => {
      authorize(event);
      return host.dispatch(raw);
    });
    await openWorkbench();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
