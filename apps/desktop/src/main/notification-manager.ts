import { basename } from 'node:path';
import type { WorkbenchSnapshot } from '@linetest/contracts';

/** 发给原生通知适配器的展示内容，点击回调由主进程执行。 */
export interface DesktopNotification {
  title: string;
  body?: string;
  onClick(): void;
}

/** 通知的系统与窗口端口；仅 macOS 入口应传入轻量 Dock 弹跳。 */
export interface NotificationManagerOptions {
  isWindowFocused(): boolean;
  showNotification(notification: DesktopNotification): void;
  bounceDock?(): void;
  showWindow(): void;
  onOpenExportedFile?(outputPath: string): void;
  onOpenUpdate(): void;
}

type Session = WorkbenchSnapshot['session'];

interface DirectorBaseline {
  prompting: boolean;
  pendingPermissionIds: Set<string>;
  observedModificationTurns: Set<string>;
}

interface NotificationBaseline {
  workKey: string;
  conversationId: Session['activeConversationId'];
  director: DirectorBaseline;
  activeExportIds: Set<string>;
  availableVersion: string | undefined;
}

function readDirectorEvents(session: Session, previous?: DirectorBaseline) {
  const pendingPermissionIds = new Set<string>();
  const observedModificationTurns = new Set(previous?.observedModificationTurns);
  let hasNewPermission = false;
  let hasNewModification = false;
  for (const message of session.messages) {
    for (const item of message.items) {
      if (item.kind === 'permission' && item.response.status === 'pending') {
        pendingPermissionIds.add(item.requestId);
        if (previous && !previous.pendingPermissionIds.has(item.requestId)) hasNewPermission = true;
      }
      if (item.kind === 'modification' && item.card.status === 'pending') {
        // 历史消息可缺回合 ID，同条消息里的待审卡仍只提醒一次。
        const turn = message.turnId ?? message.id;
        if (previous && !observedModificationTurns.has(turn)) hasNewModification = true;
        observedModificationTurns.add(turn);
      }
    }
  }
  return {
    baseline: { prompting: session.prompting, pendingPermissionIds, observedModificationTurns },
    hasNewPermission,
    hasNewModification,
    hasFinished: previous?.prompting === true && !session.prompting,
  };
}

function exportNotices(
  jobs: WorkbenchSnapshot['jobs'],
  activeExportIds: Set<string>,
  options: NotificationManagerOptions,
): DesktopNotification[] {
  const notices: DesktopNotification[] = [];
  for (const job of jobs) {
    if (job.kind !== 'export' || !activeExportIds.has(job.id)) continue;
    const { state } = job;
    if (state.status === 'completed') {
      const { outputPath } = state;
      notices.push({
        title: '成片导出完成',
        ...(outputPath ? { body: basename(outputPath) } : {}),
        onClick: () => {
          if (outputPath && options.onOpenExportedFile) options.onOpenExportedFile(outputPath);
          else options.showWindow();
        },
      });
    } else if (state.status === 'failed') {
      const message = state.message.replace(/\s+/g, ' ').trim();
      notices.push({
        title: '成片导出失败',
        body: message.length <= 160 ? message : message.slice(0, 159) + '…',
        onClick: () => options.showWindow(),
      });
    }
  }
  return notices;
}

/** 记录源事件边沿并发出后台桌面通知，工作台前台和关闭通知期间也会推进基线。 */
export class NotificationManager {
  private baseline: NotificationBaseline | undefined;
  private readonly notifiedVersions = new Set<string>();
  private disposed = false;

  constructor(private readonly options: NotificationManagerOptions) {}

  /** 首帧及切换作品或对话时吸收历史事件；全局版本提醒不受作品切换影响。 */
  update(snapshot: WorkbenchSnapshot): void {
    if (this.disposed) return;
    const { view, session, jobs, updateState } = snapshot;
    const workKey =
      view.status === 'empty' ? '' : JSON.stringify([view.workDirectory, view.work.metadata.id]);
    const previous = this.baseline;
    const previousWork = previous?.workKey === workKey ? previous : undefined;
    const previousDirector =
      previousWork?.conversationId === session.activeConversationId
        ? previousWork?.director
        : undefined;
    const director = readDirectorEvents(session, previousDirector);
    const availableVersion =
      updateState.status === 'available' ? updateState.latestVersion.replace(/^v/i, '') : undefined;
    this.baseline = {
      workKey,
      conversationId: session.activeConversationId,
      director: director.baseline,
      activeExportIds: new Set(
        jobs
          .filter(
            (job) =>
              job.kind === 'export' &&
              (job.state.status === 'running' || job.state.status === 'queued'),
          )
          .map((job) => job.id),
      ),
      availableVersion,
    };

    const prefs = snapshot.desktopPrefs.notifications;
    if (!previous || !prefs.enabled || this.options.isWindowFocused()) return;
    const notices: DesktopNotification[] = [];
    if (prefs.onDirectorEvent) {
      const onClick = () => this.options.showWindow();
      if (director.hasNewPermission) notices.push({ title: 'AI 导演需要确认操作', onClick });
      if (director.hasNewModification)
        notices.push({ title: 'AI 导演已生成修改方案，待审阅', onClick });
      if (director.hasFinished && !director.hasNewPermission)
        notices.push({ title: 'AI 导演已完成本轮制作', onClick });
    }
    if (prefs.onExportDone && previousWork)
      notices.push(...exportNotices(jobs, previousWork.activeExportIds, this.options));
    if (
      prefs.onUpdateAvailable &&
      availableVersion &&
      previous.availableVersion !== availableVersion &&
      !this.notifiedVersions.has(availableVersion)
    ) {
      this.notifiedVersions.add(availableVersion);
      notices.push({
        title: `发现 Linetest 新版本 v${availableVersion}`,
        onClick: () => this.options.onOpenUpdate(),
      });
    }
    for (const notice of notices) this.options.showNotification(notice);
    if (notices.length) this.options.bounceDock?.();
  }

  /** 丢弃快照基线，已提醒的版本在本次应用运行期间继续去重。 */
  reset(): void {
    this.baseline = undefined;
  }

  /** 停止接收快照并释放已记录的状态。 */
  dispose(): void {
    this.disposed = true;
    this.reset();
    this.notifiedVersions.clear();
  }
}
