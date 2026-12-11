import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as electron from 'electron';
import type { WorkbenchSnapshot } from '@linetest/contracts';

/**
 * 按运行平台与打包态解析托盘图标绝对路径：
 * - macOS 使用单色 Template 图（`trayTemplate.png`，Electron 自动读取同目录 `@2x`）；
 * - Windows 等其他平台使用彩色图标（`tray-win.png`）。
 */
export function resolveTrayIconPath(options: {
  readonly isPackaged: boolean;
  readonly resourcesPath?: string | undefined;
  readonly platform?: NodeJS.Platform;
}): string {
  const platform = options.platform ?? process.platform;
  const fileName = platform === 'darwin' ? 'trayTemplate.png' : 'tray-win.png';
  if (options.isPackaged && options.resourcesPath) {
    return join(options.resourcesPath, 'tray', fileName);
  }
  return fileURLToPath(new URL(`../../build/${fileName}`, import.meta.url));
}

/** 菜单点击由主进程入口处理，退出操作应走实际退出流程。 */
export interface TrayActions {
  showWindow(): void;
  startCapture(): void;
  stopCapture(): void;
  cancelCapture(): void;
  openRecentWork(path: string): void;
  checkForUpdates(): void;
  openSettings(): void;
  quit(): void;
}

type TrayAction = Exclude<keyof TrayActions, 'openRecentWork'> | { openRecentWork: string };
type TrayMenuItem =
  | { type: 'separator' }
  | { label: string; enabled?: boolean; action?: TrayAction; submenu?: TrayMenuItem[] };

/** 托盘标题与纯数据菜单，包含判定原生菜单是否需要替换的全部字段。 */
export interface TrayPresentation {
  title: string;
  menu: TrayMenuItem[];
}

function captureTitle(startedAtMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const minutesText = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secondsText = String(seconds % 60).padStart(2, '0');
  return `● ${minutesText}:${secondsText}`;
}

function statusLabel(snapshot: WorkbenchSnapshot): string {
  if (snapshot.capture.status === 'recording') return '正在录屏';
  if (snapshot.capture.status === 'countdown') return '即将开始录屏';
  const running = snapshot.jobs.find(
    (job) => job.kind === 'export' && job.state.status === 'running',
  );
  if (running?.state.status === 'running')
    return `正在导出 ${Math.round(running.state.progress * 100)}%`;
  if (snapshot.jobs.some((job) => job.kind === 'export' && job.state.status === 'queued'))
    return '导出排队中…';
  if (snapshot.session.prompting) return 'AI 导演制作中…';
  return 'Linetest · 就绪';
}

/** 录屏或后台导出期间保留当前作品，避免切换作品释放仍在使用的资源。 */
export function canSwitchRecentWork({ capture, jobs }: WorkbenchSnapshot): boolean {
  return (
    capture.status === 'idle' &&
    !jobs.some(
      ({ kind, state }) =>
        kind === 'export' && (state.status === 'running' || state.status === 'queued'),
    )
  );
}

/** 根据快照与可选的 Unix 毫秒时间生成菜单。未提供时钟时录屏标题显示首帧时刻 00:00。 */
export function buildTrayPresentation(
  snapshot: WorkbenchSnapshot,
  nowMs?: number,
  platform: NodeJS.Platform = process.platform,
): TrayPresentation {
  const { capture, recentWorks, updateState, view } = snapshot;
  const captureSupported = platform === 'darwin';
  const menu: TrayMenuItem[] = [{ label: statusLabel(snapshot), enabled: false }];
  if (capture.status === 'recording') menu.push({ label: '停止录屏', action: 'stopCapture' });
  if (capture.status !== 'idle') menu.push({ label: '取消录屏', action: 'cancelCapture' });
  if (updateState.status === 'available') {
    menu.push({
      label: `发现新版本 v${updateState.latestVersion.replace(/^v/i, '')}…`,
      action: 'openSettings',
    });
  }
  const canSwitch = canSwitchRecentWork(snapshot);
  const recent: TrayMenuItem[] = recentWorks.slice(0, 5).map(({ title, path }) => ({
    label: title,
    enabled: canSwitch,
    action: { openRecentWork: path },
  }));
  menu.push(
    { type: 'separator' },
    { label: '打开主窗口', action: 'showWindow' },
    {
      label: !captureSupported
        ? '快速开始录屏（仅 macOS 可用）'
        : view.status === 'empty'
          ? '快速开始录屏（需先打开作品）'
          : '快速开始录屏',
      enabled: captureSupported && view.status === 'base' && capture.status === 'idle',
      action: 'startCapture',
    },
    recent.length
      ? { label: '最近作品', submenu: recent }
      : { label: '暂无最近作品', enabled: false },
    { type: 'separator' },
    { label: '检查更新…', action: 'checkForUpdates' },
    { label: '偏好设置…', action: 'openSettings' },
    { type: 'separator' },
    { label: '退出 Linetest', action: 'quit' },
  );
  const title =
    capture.status === 'recording'
      ? captureTitle(capture.startedAtMs, nowMs ?? capture.startedAtMs)
      : '';
  return { title, menu };
}

interface TrayHandle {
  setTitle(title: string): void;
  setContextMenu(template: electron.MenuItemConstructorOptions[]): void;
  destroy(): void;
}

/** 图标路径在 macOS 指向 1x Template PNG（自动读取 @2x），在 Windows 指向彩色图标。 */
export interface TrayManagerOptions {
  iconPath: string;
  actions: TrayActions;
  platform?: NodeJS.Platform;
  electronApi?: { createTray(iconPath: string): TrayHandle };
}

function createNativeTray(iconPath: string, platform: NodeJS.Platform): TrayHandle {
  const image = electron.nativeImage.createFromPath(iconPath);
  if (platform === 'darwin') {
    image.setTemplateImage(true);
  }
  const tray = new electron.Tray(image);
  tray.setToolTip('Linetest');
  return {
    setTitle: (title) => tray.setTitle(title),
    setContextMenu: (template) => tray.setContextMenu(electron.Menu.buildFromTemplate(template)),
    destroy: () => tray.destroy(),
  };
}

function toNativeMenu(
  items: TrayMenuItem[],
  actions: TrayActions,
): electron.MenuItemConstructorOptions[] {
  return items.map((item) => {
    if ('type' in item) return item;
    const { action, submenu, label, ...options } = item;
    const menuItem = { ...options, label: label.replaceAll('&', '&&') };
    if (submenu) return { ...menuItem, submenu: toNativeMenu(submenu, actions) };
    if (!action || item.enabled === false) return menuItem;
    const click =
      typeof action === 'string'
        ? () => actions[action]()
        : () => actions.openRecentWork(action.openRecentWork);
    return { ...menuItem, click };
  });
}

/** 持有一个 macOS 托盘，须在 Electron app ready 后创建，由主进程在退出时释放。 */
export class TrayManager {
  private tray: TrayHandle | undefined;
  private menuSignature: string | undefined;
  private title = '';
  private startedAtMs: number | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: TrayManagerOptions) {
    const platform = options.platform ?? process.platform;
    this.tray =
      options.electronApi?.createTray(options.iconPath) ??
      createNativeTray(options.iconPath, platform);
  }

  /** 录屏秒数独立刷新原生标题，同一菜单内容在高频快照下复用。 */
  update(snapshot: WorkbenchSnapshot): void {
    if (!this.tray) return;
    const { menu, title } = buildTrayPresentation(
      snapshot,
      Date.now(),
      this.options.platform ?? process.platform,
    );
    const signature = JSON.stringify(menu);
    if (signature !== this.menuSignature) {
      this.tray.setContextMenu(toNativeMenu(menu, this.options.actions));
      this.menuSignature = signature;
    }
    this.setTitle(title);
    this.startedAtMs =
      snapshot.capture.status === 'recording' ? snapshot.capture.startedAtMs : undefined;
    if (this.startedAtMs === undefined) {
      this.stopClock();
    } else {
      // 首帧之后可能没有快照，计时器只刷新标题，避免菜单随秒数重建。
      this.clock ??= setInterval(() => {
        if (this.startedAtMs !== undefined)
          this.setTitle(captureTitle(this.startedAtMs, Date.now()));
      }, 250);
    }
  }

  private setTitle(title: string): void {
    if (this.title === title) return;
    this.tray?.setTitle(title);
    this.title = title;
  }

  private stopClock(): void {
    clearInterval(this.clock);
    this.clock = undefined;
  }

  /** 停止录屏时钟并销毁原生托盘，允许退出流程重复调用。 */
  dispose(): void {
    this.stopClock();
    this.startedAtMs = undefined;
    this.tray?.destroy();
    this.tray = undefined;
    this.menuSignature = undefined;
  }
}
