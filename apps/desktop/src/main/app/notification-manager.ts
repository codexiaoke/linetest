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
  /** 后台通知须定位原作品，未接入作品切换时仍能唤起主窗。 */
  onOpenWork?(workDirectory: string): void;
  onOpenExportedFile?(outputPath: string): void;
  onOpenUpdate(): void;
}

type Session = WorkbenchSnapshot['session'];
const MAX_NOTIFIED_VERSIONS = 50;
const MAX_WORK_BASELINES = 32;
type BackgroundStatus = WorkbenchSnapshot['backgroundWorks'][number]['status'];
const BACKGROUND_TITLES = {
  waiting_user: '需要确认操作',
  completed: '后台制作已完成',
  failed: '后台运行失败',
};

interface DirectorBaseline {
  messageCount: number;
  promptStartIndex: number | undefined;
  permissionTurns: Set<string>;
  modificationTurns: Set<string>;
}

interface WorkBaseline {
  conversationId: Session['activeConversationId'];
  director: DirectorBaseline | undefined;
  activeExportIds: Set<string>;
}

type SessionMessage = Session['messages'][number];
type MessageItem = SessionMessage['items'][number];

interface PendingTurnScan {
  readonly permissionTurns: Set<string>;
  readonly modificationTurns: Set<string>;
  hasNewPermission: boolean;
  hasNewModification: boolean;
}

function recordPendingItem(
  item: MessageItem,
  turn: string,
  scan: PendingTurnScan,
  previous?: DirectorBaseline,
): void {
  if (item.kind === 'permission' && item.response.status === 'pending') {
    scan.permissionTurns.add(turn);
    if (previous && !previous.permissionTurns.has(turn)) scan.hasNewPermission = true;
    return;
  }
  if (item.kind === 'modification' && item.card.status === 'pending') {
    scan.modificationTurns.add(turn);
    if (previous && !previous.modificationTurns.has(turn)) scan.hasNewModification = true;
  }
}

function scanPendingTurns(
  messages: Session['messages'],
  previous?: DirectorBaseline,
): PendingTurnScan {
  const scan: PendingTurnScan = {
    permissionTurns: new Set<string>(),
    modificationTurns: new Set<string>(),
    hasNewPermission: false,
    hasNewModification: false,
  };
  for (const message of messages) {
    // 历史消息可缺回合 ID，同条消息里的交互仍只提醒一次。
    const turn = message.turnId ?? message.id;
    for (const item of message.items) {
      recordPendingItem(item, turn, scan, previous);
    }
  }
  return scan;
}

function isTurnCompletedCleanly(session: Session, turnMessages: Session['messages']): boolean {
  if (session.connection.status !== 'ready') return false;
  const lastStatus = turnMessages.findLast((message) => message.status)?.status;
  if (lastStatus !== undefined && lastStatus !== 'completed') return false;
  const lastSystemMessage = turnMessages.findLast((message) => message.role === 'system');
  return !lastSystemMessage?.items.some(
    (item) =>
      item.kind === 'text' && /^(?:已停止本轮生成|本轮生成失败)[。！!]?$/u.test(item.text.trim()),
  );
}

function preserveCurrentTurnRecords(
  currentTurn: string | undefined,
  scan: PendingTurnScan,
  previous?: DirectorBaseline,
): void {
  if (!currentTurn || !previous) return;
  if (previous.permissionTurns.has(currentTurn)) scan.permissionTurns.add(currentTurn);
  if (previous.modificationTurns.has(currentTurn)) scan.modificationTurns.add(currentTurn);
}

function readDirectorEvents(session: Session, previous?: DirectorBaseline) {
  const promptStartIndex = session.prompting
    ? (previous?.promptStartIndex ?? previous?.messageCount ?? 0)
    : undefined;
  const startIndex = promptStartIndex ?? previous?.promptStartIndex ?? session.messages.length;
  const turnMessages = session.messages.slice(startIndex);
  const scan = scanPendingTurns(session.messages, previous);
  // 当前回合可能分批发出权限请求或修改卡；回合结束且无待办时即可丢弃记录。
  if (session.prompting) {
    const currentTurn = turnMessages.findLast((message) => message.turnId)?.turnId;
    preserveCurrentTurnRecords(currentTurn, scan, previous);
  }
  const finishedTurn = previous?.promptStartIndex !== undefined && !session.prompting;
  return {
    baseline: {
      messageCount: session.messages.length,
      promptStartIndex,
      permissionTurns: scan.permissionTurns,
      modificationTurns: scan.modificationTurns,
    },
    hasNewPermission: scan.hasNewPermission,
    hasNewModification: scan.hasNewModification,
    hasFinished: finishedTurn && isTurnCompletedCleanly(session, turnMessages),
  };
}

function activeExportJobIds(jobs: WorkbenchSnapshot['jobs']): Set<string> {
  return new Set(
    jobs
      .filter(
        (job) =>
          job.kind === 'export' &&
          (job.state.status === 'running' || job.state.status === 'queued'),
      )
      .map((job) => job.id),
  );
}

function directorNotices(
  director: ReturnType<typeof readDirectorEvents>,
  showWindow: () => void,
): DesktopNotification[] {
  const notices: DesktopNotification[] = [];
  const onClick = () => showWindow();
  if (director.hasNewPermission) notices.push({ title: 'AI 导演需要确认操作', onClick });
  if (director.hasNewModification)
    notices.push({ title: 'AI 导演已生成修改方案，待审阅', onClick });
  if (director.hasFinished && !director.hasNewPermission)
    notices.push({ title: 'AI 导演已完成本轮制作', onClick });
  return notices;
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
  private readonly works = new Map<string, WorkBaseline>();
  private background = new Map<string, BackgroundStatus>();
  private availableVersion: string | undefined;
  private readonly notifiedVersions = new Set<string>();
  private disposed = false;

  constructor(private readonly options: NotificationManagerOptions) {}

  /** 每个作品及对话首次出现时吸收历史，更新版本仍按全局快照去重。 */
  update(snapshot: WorkbenchSnapshot): void {
    if (this.disposed) return;
    const {
      updateState,
      desktopPrefs: { notifications: prefs },
    } = snapshot;
    const first = this.works.size === 0;
    const previousVersion = this.availableVersion;
    this.availableVersion =
      updateState.status === 'available' ? updateState.latestVersion.replace(/^v/i, '') : undefined;
    const { director, previous } = this.recordForeground(snapshot);
    const notices = this.recordBackground(snapshot);
    if (first || !prefs.enabled) return;

    if (!this.options.isWindowFocused()) {
      if (prefs.onDirectorEvent) {
        notices.push(...directorNotices(director, () => this.options.showWindow()));
      }
      if (prefs.onExportDone && previous) {
        notices.push(...exportNotices(snapshot.jobs, previous.activeExportIds, this.options));
      }
      const update = this.nextUpdateNotice(prefs.onUpdateAvailable, previousVersion);
      if (update) notices.push(update);
    }
    for (const notice of notices) this.options.showNotification(notice);
    if (notices.length) this.options.bounceDock?.();
  }

  private recordForeground({ view, session, jobs }: WorkbenchSnapshot) {
    const key =
      view.status === 'empty' ? '' : JSON.stringify([view.workDirectory, view.work.metadata.id]);
    const previous = this.works.get(key);
    const director = readDirectorEvents(
      session,
      previous?.conversationId === session.activeConversationId ? previous?.director : undefined,
    );
    this.works.delete(key);
    this.works.set(key, {
      conversationId: session.activeConversationId,
      director: director.baseline,
      activeExportIds: activeExportJobIds(jobs),
    });
    if (this.works.size > MAX_WORK_BASELINES) {
      const oldest = this.works.keys().next().value;
      if (oldest !== undefined) this.works.delete(oldest);
    }
    return { director, previous };
  }

  private recordBackground({ view, backgroundWorks, desktopPrefs }: WorkbenchSnapshot) {
    const foreground = view.status === 'empty' ? undefined : view.workDirectory;
    const notices: DesktopNotification[] = [];
    const next = new Map<string, BackgroundStatus>();
    for (const { workDirectory, workId, title, status } of backgroundWorks) {
      if (workDirectory === foreground) continue;
      next.set(workDirectory, status);
      if (this.background.get(workDirectory) !== 'running' || status === 'running') continue;

      // 摘要没有回合明细，切回时吸收已处理的导演事件，仍按原任务 ID 追踪导出。
      const work = this.works.get(JSON.stringify([workDirectory, workId]));
      if (work) work.director = undefined;
      if (!desktopPrefs.notifications.onDirectorEvent) continue;
      notices.push({
        title: `「${title}」${BACKGROUND_TITLES[status]}`,
        onClick: () => {
          if (this.options.onOpenWork) this.options.onOpenWork(workDirectory);
          else this.options.showWindow();
        },
      });
    }
    this.background = next;
    return notices;
  }

  private nextUpdateNotice(
    enabled: boolean,
    previousVersion: string | undefined,
  ): DesktopNotification | undefined {
    const { availableVersion } = this;
    if (
      !enabled ||
      !availableVersion ||
      previousVersion === availableVersion ||
      this.notifiedVersions.has(availableVersion)
    ) {
      return undefined;
    }
    this.notifiedVersions.add(availableVersion);
    if (this.notifiedVersions.size > MAX_NOTIFIED_VERSIONS) {
      const oldest = this.notifiedVersions.values().next().value;
      if (oldest !== undefined) this.notifiedVersions.delete(oldest);
    }
    return {
      title: `发现 Linetest 新版本 v${availableVersion}`,
      onClick: () => this.options.onOpenUpdate(),
    };
  }

  /** 丢弃快照基线，已提醒的版本在本次应用运行期间继续去重。 */
  reset(): void {
    this.works.clear();
    this.background.clear();
    this.availableVersion = undefined;
  }

  /** 停止接收快照并释放已记录的状态。 */
  dispose(): void {
    this.disposed = true;
    this.reset();
    this.notifiedVersions.clear();
  }
}
