import type { JobRecord, VideoToolInput, VideoToolOutput } from '@linetest/contracts';
import type { JobQueue } from '../../../infra/job-queue.js';
import { awaitToolJob, type ToolContext } from '../tool-context.js';

type Receipt = Omit<
  Extract<VideoToolOutput<'export_work'>, { status: 'completed' }>,
  'status' | 'jobId' | 'durationSec'
>;

interface ExportTask {
  durationSec: number;
  started: { time: number };
  state: () => JobRecord['state'];
  receipt: Promise<Receipt | undefined>;
}

// 任务号只在当前作品运行期有效，保留在途任务与最近 32 个终态，避免长期持有验片详情。
const exportsByQueue = new WeakMap<JobQueue, Map<string, ExportTask>>();

function trimHistory(tasks: Map<string, ExportTask>) {
  let finished = 0;
  for (const [id, task] of [...tasks].reverse()) {
    const { status } = task.state();
    if (status !== 'running' && status !== 'queued' && ++finished > 32) tasks.delete(id);
  }
}

async function snapshot(jobId: string, task: ExportTask) {
  const state = task.state();
  const fields = { jobId, durationSec: task.durationSec };
  if (state.status === 'completed')
    return { ...fields, status: state.status, ...(await task.receipt) };
  if (state.status !== 'running') return { ...fields, ...state };
  const elapsed = (performance.now() - task.started.time) / 1000;
  const { progress } = state;
  // 无帧速样本或已经进入收尾时，不能用片长冒充剩余编码时间。
  if (progress <= 0 || progress >= 1 || elapsed < 1) return { ...fields, ...state };
  return {
    ...fields,
    ...state,
    estimatedRemainingSec: Math.ceil((elapsed * (1 - progress)) / progress),
  };
}

/** 提交回执只含任务信息，完成时仅公开相对路径。队列取消和停滞失败以队列终态为准。 */
export function trackExport(
  ctx: ToolContext,
  job: { id: string; result: Promise<{ receipt: Receipt }>; state: ExportTask['state'] },
  durationSec: number,
  started: ExportTask['started'],
) {
  const tasks = exportsByQueue.get(ctx.queue) ?? new Map<string, ExportTask>();
  exportsByQueue.set(ctx.queue, tasks);
  const receipt = awaitToolJob(ctx, job).then(
    (value) => value.receipt,
    () => undefined,
  );
  const task = { durationSec, started, state: job.state, receipt };
  tasks.set(job.id, task);
  void receipt.then(() => trimHistory(tasks));
  return snapshot(job.id, task);
}

/** 单次等待随查询取消而结束；查询断线不会取消已经提交的编码。 */
export async function exportStatus(ctx: ToolContext, input: VideoToolInput<'export_work'>) {
  const { jobId, waitSec = 30 } = input;
  const task = jobId && exportsByQueue.get(ctx.queue)?.get(jobId);
  if (!jobId || !task) throw new Error('当前作品没有该导出任务或回执已过期');
  if (waitSec && ['running', 'queued'].includes(task.state().status)) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        unsubscribe();
        ctx.request.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, waitSec * 1000);
      const unsubscribe = ctx.queue.subscribe(({ id, state }) => {
        if (id === jobId && state.status !== 'running' && state.status !== 'queued') finish();
      });
      ctx.request.addEventListener('abort', finish, { once: true });
    });
    ctx.request.throwIfAborted();
  }
  return snapshot(jobId, task);
}
