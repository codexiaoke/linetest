import { realpathSync } from 'node:fs';
import type {
  BackgroundWorkSummary,
  ChatItem,
  ChatMessage,
  PreferredAgent,
  JobRecord,
  WorkSnapshotEntry,
} from '@linetest/contracts';
import type { DirectorRuntime } from '../agent/runtime/index.js';
import type { MacCaptureHost } from '../domains/capture/index.js';
import type { AssetAnalysisService, WorkMediaSession } from '../domains/media/index.js';
import type { WorkEditor } from '../domains/work/index.js';
import type { JobQueue } from '../infra/job-queue.js';

/** 单个已打开作品在宿主内的全部运行态句柄。 */
export interface OpenWork {
  capture: MacCaptureHost;
  editor: WorkEditor;
  acp: DirectorRuntime;
  /** 驻留期间其他作品可能更换通道，恢复时必须展示实际持有的导演。 */
  selectedAgent: PreferredAgent | null;
  disposed: boolean;
  readonly workDirectory: string;
  readonly workId: string;
  readonly title: string;
  episodeId?: string;
  readonly exports: Set<Promise<string>>;
  queue: JobQueue;
  snapshots: WorkSnapshotEntry[];
  media: AbortController;
  /** 视频代理、素材身份缓存与媒体流读取，生命周期随 media.signal。 */
  mediaSession: WorkMediaSession;
  analysis: AssetAnalysisService;
  pickingRequests: Set<string>;
  importNotice?: string;
  pendingSeek?: { id: string; tick: number };
}

function runningExport(jobs: JobRecord[]) {
  return (
    jobs.find((job) => job.kind === 'export' && job.state.status === 'running') ??
    jobs.find((job) => job.kind === 'export' && job.state.status === 'queued')
  );
}

/** 当前对话可能空闲，其他对话仍在收流；排队导出同样需要保留作品锁。 */
export function workRunning(work: OpenWork) {
  const { prompting, runningConversationId } = work.editor.log.state;
  return Boolean(
    prompting || runningConversationId || runningExport(work.editor.repo.index.jobs()),
  );
}

function pending(item: ChatItem) {
  switch (item.kind) {
    case 'modification':
      return item.card.status === 'pending' || item.card.status === 'blocked_by_lock';
    case 'permission':
      return item.response.status === 'pending';
    case 'user_request':
    case 'clarification':
      return item.status === 'pending';
    default:
      return false;
  }
}

function countPending(messages: ChatMessage[]) {
  return messages.reduce((sum, m) => sum + m.items.filter(pending).length, 0);
}

/** 驻留期间不能切换活动对话。其他对话只在制卡工具完成或回合结束时重查，避免逐字重读整库。 */
function hiddenPending({ editor }: OpenWork) {
  const { activeConversationId, conversations } = editor.log.state;
  return conversations.reduce(
    (sum, { id }) =>
      id === activeConversationId ? sum : sum + countPending(editor.repo.index.messages(id)),
    0,
  );
}

interface Resident {
  work: OpenWork;
  failedExport: boolean;
  hiddenCards: number;
  summary: BackgroundWorkSummary;
}

function summarize(
  work: OpenWork,
  failedExport: boolean,
  hiddenCards: number,
): BackgroundWorkSummary {
  const { editor, workDirectory, workId, title } = work;
  const { prompting, runningConversationId, connection } = editor.log.state;
  const job = runningExport(editor.repo.index.jobs());
  const pendingCardCount = hiddenCards + countPending(editor.log.state.messages);
  const running = job || prompting || runningConversationId;
  const failed = failedExport || connection.status === 'failed';
  const status = running
    ? 'running'
    : failed
      ? 'failed'
      : pendingCardCount
        ? 'waiting_user'
        : 'completed';
  const stages = {
    running: '导演制作中',
    failed: '制作失败',
    waiting_user: '等待确认',
    completed: '制作完成',
  };
  return {
    workDirectory,
    workId,
    title,
    status,
    pendingCardCount,
    stageLabel: job ? (job.state.status === 'queued' ? '导出排队中' : '导出中') : stages[status],
    ...(job?.state.status === 'running' && { exportProgress: job.state.progress }),
    updatedAt: new Date().toISOString(),
  };
}

/** 只持有后台作品，容量按驻留句柄计算。取回即转移所有权，不重新打开仓库。 */
export class WorkRuntimePool {
  private readonly residents = new Map<string, Resident>();
  constructor(readonly maxBackgroundWorks = 1) {
    if (!Number.isSafeInteger(maxBackgroundWorks) || maxBackgroundWorks < 0)
      throw new Error('后台作品数量无效');
  }
  get activeCount() {
    return this.residents.size;
  }
  values() {
    return Array.from(this.residents.values(), ({ work }) => work);
  }
  summaries() {
    return Array.from(this.residents.values(), ({ summary }) => summary);
  }
  get(directory: string) {
    return this.residents.get(directory)?.work;
  }
  take(directory: string) {
    let key = directory;
    if (!this.residents.has(key)) {
      try {
        key = realpathSync.native(directory);
      } catch {
        return;
      }
    }
    const work = this.get(key);
    this.residents.delete(key);
    return work;
  }
  park(work: OpenWork) {
    const key = work.workDirectory; // WorkRepository 取得锁前已用 realpathSync.native 规范化。
    if (work.disposed || this.residents.has(key) || this.activeCount >= this.maxBackgroundWorks)
      throw new Error('无法在后台保留该作品');
    const hiddenCards = hiddenPending(work);
    this.residents.set(key, {
      work,
      failedExport: false,
      hiddenCards,
      summary: summarize(work, false, hiddenCards),
    });
  }
  /** 只在所属作品变化时重算，避免前景流式广播重复扫描后台消息。 */
  refresh(work: OpenWork, job?: JobRecord, hiddenTool = false) {
    const entry = this.residents.get(work.workDirectory);
    if (entry?.work !== work) return;
    if (job?.kind === 'export' && job.state.status === 'failed') entry.failedExport = true;
    if (hiddenTool || (entry.summary.status === 'running' && !workRunning(work)))
      entry.hiddenCards = hiddenPending(work);
    entry.summary = summarize(work, entry.failedExport, entry.hiddenCards);
  }
}
