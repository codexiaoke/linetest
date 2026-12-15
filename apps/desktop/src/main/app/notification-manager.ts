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
const MAX_NOTIFIED_VERSIONS = 50;

interface DirectorBaseline {
  messageCount: number;
  promptStartIndex: number | undefined;
  permissionTurns: Set<string>;
  modificationTurns: Set<string>;
}

interface NotificationBaseline {
  workKey: string;
  conversationId: Session['activeConversationId'];
  director: DirectorBaseline;
  activeExportIds: Set<string>;
  availableVersion: string | undefined;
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
      activeExportIds: activeExportJobIds(jobs),
      availableVersion,
    };

    const prefs = snapshot.desktopPrefs.notifications;
    if (!previous || !prefs.enabled || this.options.isWindowFocused()) return;
    const notices = this.collectNotices({
      prefs,
      director,
      jobs,
      previous,
      previousWork,
      availableVersion,
    });
    for (const notice of notices) this.options.showNotification(notice);
    if (notices.length) this.options.bounceDock?.();
  }

  private collectNotices(input: {
    prefs: WorkbenchSnapshot['desktopPrefs']['notifications'];
    director: ReturnType<typeof readDirectorEvents>;
    jobs: WorkbenchSnapshot['jobs'];
    previous: NotificationBaseline;
    previousWork: NotificationBaseline | undefined;
    availableVersion: string | undefined;
  }): DesktopNotification[] {
    const { prefs, director, jobs, previous, previousWork, availableVersion } = input;
    const notices: DesktopNotification[] = [];
    if (prefs.onDirectorEvent) {
      notices.push(...directorNotices(director, () => this.options.showWindow()));
    }
    if (prefs.onExportDone && previousWork) {
      notices.push(...exportNotices(jobs, previousWork.activeExportIds, this.options));
    }
    const updateNotice = this.nextUpdateNotice(prefs.onUpdateAvailable, availableVersion, previous);
    if (updateNotice) notices.push(updateNotice);
    return notices;
  }

  private nextUpdateNotice(
    enabled: boolean,
    availableVersion: string | undefined,
    previous: NotificationBaseline,
  ): DesktopNotification | undefined {
    if (
      !enabled ||
      !availableVersion ||
      previous.availableVersion === availableVersion ||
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
    this.baseline = undefined;
  }

  /** 停止接收快照并释放已记录的状态。 */
  dispose(): void {
    this.disposed = true;
    this.reset();
    this.notifiedVersions.clear();
  }
}
