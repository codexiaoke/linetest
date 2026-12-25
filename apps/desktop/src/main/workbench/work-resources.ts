import { clearHtmlLayoutsForScope, type exportWorkToMp4 } from '../domains/export/index.js';
import type { JobRecord } from '@linetest/contracts';
import type { OpenWork, WorkbenchHostContext } from './types.js';
import { workRunning } from './work-runtime-pool.js';

/** 导演和手动导出共用全局并发额度。等待取消后的编码器清理完毕，才能释放作品锁。 */
export function scheduledExport(
  ctx: WorkbenchHostContext,
  work: OpenWork,
): typeof exportWorkToMp4 | undefined {
  const run = ctx.options.exportWork;
  if (!run) return;
  return (document, directory, preset, options) => {
    const task = ctx.scheduler.run(
      'ffmpeg',
      ctx.pool.get(work.workDirectory) ? 'background' : 'foreground',
      options.signal,
      () => run(document, directory, preset, options),
    );
    work.exports.add(task);
    return task.finally(() => work.exports.delete(task));
  };
}

/** 监听器为空时也不能漏掉防休眠租约；不同作品分别持有、按目录去重。 */
export function notifyWork(ctx: WorkbenchHostContext, work: OpenWork, job?: JobRecord) {
  if (work.disposed || ctx.closed) return;
  ctx.pool.refresh(work, job);
  if (workRunning(work)) ctx.powerSave?.acquire(work.workDirectory);
  else ctx.powerSave?.release(work.workDirectory);
  ctx.broadcast();
}

/** 只有真正离开运行池才中止资源。关闭队列的同步终态仍在 SQLite 关闭前落盘。 */
export async function disposeWork(ctx: WorkbenchHostContext, work: OpenWork) {
  if (work.disposed) return;
  work.disposed = true;
  try {
    work.mediaSession.clearAllProxyTransientRetryTimers();
    work.media.abort();
    work.queue.close();
    for (const timer of work.subagentWakeTimers?.values() ?? []) clearTimeout(timer);
    work.subagentWakeTimers?.clear();
    for (const run of work.assistantRuns?.values() ?? []) {
      work.subagentDelivery?.set(run.id, 'disposed');
      run.cancel.abort();
    }
    const results = await Promise.allSettled([
      work.analysis.settled(),
      work.capture.cancel(),
      work.acp.close(),
      ...Array.from(work.assistantRuns?.values() ?? [], (task) => task.done),
      Promise.allSettled(work.exports),
    ]);
    const failure = results.find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    clearHtmlLayoutsForScope(work.editor.repo.directory);
    work.editor.repo.close();
    ctx.powerSave?.release(work.workDirectory);
    ctx.coverRevision++;
  }
}

/** 退出和整课切换均先取出句柄，再并行回收，单个作品异常不能遗留其他作品锁。 */
export async function disposeBackground(ctx: WorkbenchHostContext, works: OpenWork[]) {
  const results = await Promise.allSettled(
    works.map(async (work) => {
      if (ctx.pool.take(work.workDirectory) === work) await disposeWork(ctx, work);
    }),
  );
  const failure = results.find((r) => r.status === 'rejected');
  if (failure) throw failure.reason;
}
