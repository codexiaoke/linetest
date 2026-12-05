import { app, BrowserWindow, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { DesktopRequestSchema, WorkbenchSnapshotSchema } from '@linetest/contracts';

// 尚无作品时只发布真实空态，未接通的编辑请求显式失败。
const emptySnapshot = WorkbenchSnapshotSchema.parse({
  view: { status: 'empty' },
  undoCount: 0,
  redoCount: 0,
  uiTheme: 'dark',
  jobs: [],
  session: { connection: { status: 'disconnected' }, messages: [], configOptions: [] },
});

async function openWorkbench(): Promise<void> {
  const window = new BrowserWindow({
    title: 'Linetest',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
    },
  });
  await window.loadFile(fileURLToPath(new URL('../renderer/renderer/index.html', import.meta.url)));
}

// 主窗口持有沙箱预加载桥，所有窗口关闭后退出，Electron 随应用退出释放 IPC 处理器。
app.on('window-all-closed', () => app.quit());
app
  .whenReady()
  .then(async () => {
    ipcMain.handle('workbench:snapshot', () => emptySnapshot);
    ipcMain.handle('workbench:dispatch', (_event, request: unknown) => {
      DesktopRequestSchema.parse(request);
      throw new Error('工作台编辑功能尚未接通');
    });
    await openWorkbench();
  })
  .catch((error: unknown) => {
    console.error(error);
    app.exit(1);
  });
