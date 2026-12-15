import { fileURLToPath } from 'node:url';
import { app, nativeTheme, protocol } from 'electron';
import { LINETEST_MEDIA_SCHEME } from '@linetest/contracts';
import { lockCustomSceneFunctionConstructors } from '@linetest/scene-runtime';
import { registerWorkbenchIpc } from './app/ipc-register.js';

// 永久封锁主进程函数原型 .constructor 反射通道，使主进程与预审线程的沙箱边界一致。
lockCustomSceneFunctionConstructors();
import {
  cleanVoiceFiles,
  connectDesktopEvents,
  createWorkbenchController,
  performGracefulQuit,
  setupApplicationMenuAndDock,
} from './app/lifecycle.js';
import { WorkbenchWindowManager, type RendererEntry } from './app/window-manager.js';
import { CaptureHud } from './domains/capture/index.js';
import { AppConfigStore } from './infra/config/config-store.js';
import type { WorkbenchHostController } from './workbench/workbench-controller.js';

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
function resolveRendererEntry(): RendererEntry {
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

const config = new AppConfigStore();
const rendererEntry = resolveRendererEntry();
const preferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
};
const hud = new CaptureHud(new URL('?mode=capture-hud', rendererEntry.url), preferences);

let controller: WorkbenchHostController | undefined;
let quitting = false;
let cleanupStarted = false;
let disposeDesktopEvents: (() => void) | undefined;
let disposeIpc: (() => void) | undefined;
const exportsInProgress = new Set<Promise<string>>();

function requestQuit(): void {
  if (quitting) return;
  quitting = true;
  app.quit();
}

const windowManager = new WorkbenchWindowManager({
  rendererEntry,
  preferences,
  config,
  hud,
  isQuitting: () => quitting,
  hasController: () => Boolean(controller),
  shouldCloseToTray: () => Boolean(controller?.getSnapshot().desktopPrefs.closeToTray),
  requestQuit,
});

app.on('window-all-closed', () => {
  if (!windowManager.hasWindows()) requestQuit();
});

app.on('before-quit', (event) => {
  quitting = true;
  if (!controller) return;
  event.preventDefault();
  if (cleanupStarted) return;
  cleanupStarted = true;
  const host = controller;
  const cleanupEvents = disposeDesktopEvents;
  const cleanupIpc = disposeIpc;
  disposeDesktopEvents = undefined;
  disposeIpc = undefined;
  performGracefulQuit({
    host,
    disposeDesktopEvents: cleanupEvents,
    disposeIpc: cleanupIpc,
    hud,
    exportsInProgress,
    configDir: config.configDir,
    onHostClosed: () => {
      controller = undefined;
    },
  });
});

async function bootstrapDesktop(): Promise<void> {
  if (quitting) return;
  setupApplicationMenuAndDock();
  await cleanVoiceFiles(config.configDir);
  if (quitting) return;
  const host = createWorkbenchController({
    config,
    windowManager,
    isQuitting: () => quitting,
    exportsInProgress,
  });
  controller = host;
  disposeIpc = registerWorkbenchIpc({ host, config, authorize: windowManager.authorize });
  disposeDesktopEvents = connectDesktopEvents({
    host,
    windowManager,
    isQuitting: () => quitting,
    requestQuit,
  });
  nativeTheme.on('updated', host.broadcast);
  host.broadcast();
  await windowManager.showOrCreateWorkbench();
  const initialWork = process.env['LINETEST_OPEN_WORK']?.trim();
  if (!quitting && initialWork) {
    await host
      .dispatch({ type: 'open_work', directory: initialWork })
      .catch((e) => console.error('启动打开指定作品失败', e));
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', windowManager.handleSystemActivation);
  app.on('activate', windowManager.handleSystemActivation);
  app
    .whenReady()
    .then(bootstrapDesktop)
    .catch((e) => {
      if (quitting) return;
      console.error(e);
      app.exit(1);
    });
}
