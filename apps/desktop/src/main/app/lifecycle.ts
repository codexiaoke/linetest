import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { app, nativeTheme, shell } from 'electron';
import * as electron from 'electron';
import type {
  DesktopRequest,
  PreflightPermissions,
  PreflightPermissionStatus,
} from '@linetest/contracts';
import { agentSearchDirs, inspectAgentAvailability } from '../agent/acp/agent-process.js';
import type { CaptureHud } from '../domains/capture/index.js';
import {
  destroyOffscreenWindows,
  exportWorkToMp4,
  OffscreenFrameInspector,
} from '../domains/export/index.js';
import { cleanVoiceRecordings } from '../domains/speech/index.js';
import { desktopPackageRoot } from '../infra/app-paths.js';
import type { AppConfigStore } from '../infra/config/config-store.js';
import { WorkbenchHostController } from '../workbench/workbench-controller.js';
import { createDesktopNetwork } from './desktop-network.js';
import { appMenuTemplate } from './app-menu.js';
import { createDesktopHostDialogs } from './dialogs.js';
import { NotificationManager, type DesktopNotification } from './notification-manager.js';
import { resolveTrayIconPath, TrayManager } from './tray-manager.js';
import type { WorkbenchWindowManager } from './window-manager.js';

const MAX_ACTIVE_NOTIFICATIONS = 16;
const NOTIFICATION_TIMEOUT_MS = 30_000;

/** 单实例启动时清除异常退出的残留，正常退出则在宿主收回所有识别任务后再兜底一次。 */
export async function cleanVoiceFiles(configDir: string): Promise<void> {
  await cleanVoiceRecordings(configDir).catch(() => console.warn('语音指令临时录音清理失败'));
}

/** 按平台初始化原生菜单栏，并在 macOS 开发态设置 Dock 图标。 */
export function setupApplicationMenuAndDock(): void {
  // macOS 使用中文系统菜单；Windows/Linux 隐藏原生菜单栏，避免顶部叠加白色英文 File/Edit 条。
  if (process.platform === 'darwin') {
    electron.Menu.setApplicationMenu(
      electron.Menu.buildFromTemplate(appMenuTemplate('Linetest', app.isPackaged)),
    );
  } else {
    electron.Menu.setApplicationMenu(null);
  }
  if (process.platform === 'darwin' && !app.isPackaged) {
    const devIconPath = join(desktopPackageRoot(), 'build', 'icon.png');
    if (existsSync(devIconPath)) app.dock?.setIcon?.(devIconPath);
  }
}

type MediaPreferences = {
  getMediaAccessStatus: (media: 'microphone' | 'screen') => string;
};

/** 体检只查询已有权限，不申请授权。单项读取失败不应抹掉另一项的状态。 */
export function probeDesktopMediaPermissions(preferences?: MediaPreferences): PreflightPermissions {
  function status(media: 'microphone' | 'screen'): PreflightPermissionStatus {
    if (process.platform !== 'darwin') return 'unknown';
    try {
      switch ((preferences ?? electron.systemPreferences).getMediaAccessStatus(media)) {
        case 'granted':
          return 'granted';
        case 'denied':
        case 'restricted':
          return 'denied';
        case 'not-determined':
          return 'not_determined';
        default:
          return 'unknown';
      }
    } catch {
      return 'unknown';
    }
  }
  return { microphone: status('microphone'), screenRecording: status('screen') };
}

/** 规范化启动配置中的系统主题源与代理权限档位，并构造主工作台宿主控制器。 */
export async function createWorkbenchController(input: {
  readonly config: AppConfigStore;
  readonly windowManager: WorkbenchWindowManager;
  readonly isQuitting: () => boolean;
  readonly exportsInProgress: Set<Promise<string>>;
}): Promise<WorkbenchHostController> {
  const { config, windowManager, isQuitting, exportsInProgress } = input;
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
  const dialogs = createDesktopHostDialogs({
    getProjectsDirectory: () => host.getSnapshot().projectsDirectory,
    ensureWorkbenchWindow: async () => windowManager.showOrCreateWorkbench(),
    isQuitting,
  });
  // 控制器构造时就会启动自动检查，必须先为所有请求应用磁盘偏好。
  const network = await createDesktopNetwork(initialConfig.desktopPrefs.useSystemProxy);
  const host = new WorkbenchHostController({
    config,
    ...network,
    ...(app.isPackaged && {
      builtinSkillsDir: join(process.resourcesPath, 'skills', 'linetest-director'),
    }),
    builtinGuidesDir: app.isPackaged
      ? join(process.resourcesPath, 'guides')
      : join(desktopPackageRoot(), 'resources', 'guides'),
    appVersion: app.getVersion?.() || '0.1.0',
    enableAutoUpdateCheck: true,
    enableStartupPreflight: true,
    speechRuntimeDir: app.isPackaged
      ? join(process.resourcesPath, 'speech-runtime')
      : process.env.LINETEST_SPEECH_RUNTIME_DIR ||
        join(
          app.getAppPath?.() ?? desktopPackageRoot(),
          'vendor',
          'speech-runtime',
          process.platform + '-' + process.arch,
        ),
    compositionAssetsDir: app.isPackaged
      ? join(process.resourcesPath, 'composition')
      : join(app.getAppPath?.() ?? desktopPackageRoot(), 'resources', 'composition'),
    probeMediaPermissions: () => probeDesktopMediaPermissions(),
    ...dialogs,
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
    inspectAgentAvailability: async () => inspectAgentAvailability(await agentSearchDirs()),
    autoConnectAgent: true,
  });
  return host;
}

/** 原生通知需要强引用才能继续接收点击，计时器随同一条通知一起回收。 */
function createNativeNotificationPool() {
  const active = new Set<electron.Notification>();
  const timers = new WeakMap<electron.Notification, ReturnType<typeof setTimeout>>();

  const release = (notice: electron.Notification): boolean => {
    if (!active.delete(notice)) return false;
    clearTimeout(timers.get(notice));
    timers.delete(notice);
    notice.close();
    return true;
  };

  const show = ({ title, body, onClick }: DesktopNotification): void => {
    if (!('Notification' in electron) || !electron.Notification?.isSupported?.()) return;
    if (active.size >= MAX_ACTIVE_NOTIFICATIONS) {
      const oldest = active.values().next().value;
      if (oldest) release(oldest);
    }
    const notice = new electron.Notification({ title, ...(body !== undefined && { body }) });
    active.add(notice);
    timers.set(
      notice,
      setTimeout(() => release(notice), NOTIFICATION_TIMEOUT_MS),
    );
    notice.once('click', () => {
      if (release(notice)) onClick();
    });
    notice.once('close', () => release(notice));
    notice.once('failed', (_event, error) => {
      console.warn('显示桌面通知失败', error);
      release(notice);
    });
    try {
      notice.show();
    } catch (error) {
      console.warn('显示桌面通知失败', error);
      release(notice);
    }
  };

  return {
    show,
    disposeAll: () => {
      for (const notice of active) release(notice);
    },
  };
}

function createDesktopTray(input: {
  readonly host: WorkbenchHostController;
  readonly windowManager: WorkbenchWindowManager;
  readonly isQuitting: () => boolean;
  readonly requestQuit: () => void;
}): TrayManager | undefined {
  const { host, windowManager, isQuitting, requestQuit } = input;
  const trayPath = resolveTrayIconPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  });
  if (!('Tray' in electron) || typeof electron.Tray !== 'function' || !existsSync(trayPath)) {
    return undefined;
  }
  const dispatch = (request: DesktopRequest) =>
    windowManager.runDesktopAction(() => host.dispatch(request));
  return new TrayManager({
    iconPath: trayPath,
    actions: {
      showWindow: windowManager.showWorkbench,
      startCapture: () => windowManager.showWorkbenchAction('start_capture'),
      stopCapture: () => dispatch({ type: 'stop_capture' }),
      cancelCapture: () => dispatch({ type: 'cancel_capture' }),
      openRecentWork: (directory) =>
        windowManager.runDesktopAction(async () => {
          await windowManager.showOrCreateWorkbench();
          if (!isQuitting()) await host.dispatch({ type: 'open_work', directory });
        }),
      checkForUpdates: () => dispatch({ type: 'check_for_updates' }),
      openSettings: () => windowManager.showWorkbenchAction('open_settings'),
      quit: requestQuit,
    },
  });
}

/** 原生托盘、通知和窗口共用宿主快照，退出时注销订阅后统一释放。 */
export function connectDesktopEvents(input: {
  readonly host: WorkbenchHostController;
  readonly windowManager: WorkbenchWindowManager;
  readonly isQuitting: () => boolean;
  readonly requestQuit: () => void;
}): () => void {
  const { host, windowManager, isQuitting } = input;
  const tray = createDesktopTray(input);
  const pool = createNativeNotificationPool();
  const notifications = new NotificationManager({
    isWindowFocused: () => windowManager.isAnyWindowFocused(),
    showNotification: pool.show,
    ...(process.platform === 'darwin' && {
      bounceDock: () => void app.dock?.bounce?.('informational'),
    }),
    showWindow: windowManager.showWorkbench,
    onOpenWork: (directory) =>
      windowManager.runDesktopAction(async () => {
        await windowManager.showOrCreateWorkbench();
        if (!isQuitting()) await host.dispatch({ type: 'open_work', directory });
      }),
    onOpenExportedFile: (outputPath) =>
      windowManager.runDesktopAction(async () => {
        try {
          // 导出完成后文件仍可能被移走或替换，点击时重新检查文件类型。
          if (lstatSync(outputPath, { throwIfNoEntry: false })?.isFile()) {
            shell.showItemInFolder(outputPath);
          }
        } finally {
          await windowManager.showOrCreateWorkbench();
        }
      }),
    onOpenUpdate: () => windowManager.showWorkbenchAction('open_settings'),
  });
  const unsubscribe = host.subscribe((snapshot) => {
    if (isQuitting()) return;
    windowManager.syncTheme(snapshot.uiTheme);
    tray?.update(snapshot);
    notifications.update(snapshot);
    windowManager.broadcastSnapshot(snapshot, async (req) => {
      await host.dispatch(req);
    });
  });
  return () => {
    unsubscribe();
    tray?.dispose();
    notifications.dispose();
    pool.disposeAll();
  };
}

/** 先取消队列并回收原生资源，等编码子进程和临时文件收尾后再放行退出。 */
export function performGracefulQuit(input: {
  readonly host: WorkbenchHostController;
  readonly disposeDesktopEvents: (() => void) | undefined;
  readonly disposeIpc: (() => void) | undefined;
  readonly hud: CaptureHud;
  readonly exportsInProgress: ReadonlySet<Promise<string>>;
  readonly configDir: string;
  readonly onHostClosed: () => void;
}): void {
  const {
    host,
    disposeDesktopEvents,
    disposeIpc,
    hud,
    exportsInProgress,
    configDir,
    onHostClosed,
  } = input;
  disposeDesktopEvents?.();
  hud.close();
  disposeIpc?.();
  nativeTheme.off('updated', host.broadcast);
  void host
    .close()
    .finally(async () => {
      destroyOffscreenWindows();
      await Promise.allSettled(exportsInProgress);
      await cleanVoiceFiles(configDir);
    })
    .then(() => {
      onHostClosed();
      app.quit();
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
}
