import { randomUUID } from 'node:crypto';
import { JobRecordSchema, type JobRecord } from '@linetest/contracts';

/** 任务实现须将 signal 传给子进程或后台工作，并在清理结束后结算 Promise。 */
export type JobTask<T> = (signal: AbortSignal, progress: (fraction: number) => void) => Promise<T>;
interface Entry {
  job: JobRecord;
  abort: AbortController;
  run: () => Promise<void>;
}
/** 取消及超时立即发布终态；实际工作未退出前仍占其并发名额，迟到的进度或结果不再覆盖终态。 */
export class JobQueue {
  private readonly entries = new Map<string, Entry>();
  private readonly pending: Entry[] = [];
  private readonly listeners = new Set<(job: JobRecord) => void>();
  private active = 0;
  private closed = false;
  constructor(
    private readonly concurrency = 2,
    private readonly timeoutMs = 120_000,
  ) {
    if (
      !Number.isSafeInteger(concurrency) ||
      concurrency < 1 ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0
    )
      throw new Error('任务队列参数无效');
  }
  subscribe(fn: (job: JobRecord) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private notify(job: JobRecord) {
    for (const fn of this.listeners) fn(structuredClone(job));
  }
  enqueue<T>(
    details: Pick<JobRecord, 'title' | 'kind' | 'snapshotId'>,
    task: JobTask<T>,
    outputPath?: (result: T) => string | undefined,
  ) {
    if (this.closed) throw new Error('任务队列已关闭');
    const job = JobRecordSchema.parse({
      ...details,
      id: randomUUID(),
      state: { status: 'queued' },
    });
    const abort = new AbortController();
    const result = new Promise<T>((resolve, reject) => {
      abort.signal.addEventListener(
        'abort',
        () => {
          const reason: unknown = abort.signal.reason;
          job.state =
            reason instanceof Error && reason.name === 'TimeoutError'
              ? { status: 'failed', message: reason.message }
              : { status: 'cancelled' };
          reject(reason);
          this.notify(job);
        },
        { once: true },
      );
      const run = async () => {
        job.state = { status: 'running', progress: 0 };
        const timer = setTimeout(
          () => abort.abort(Object.assign(new Error('后台任务超时'), { name: 'TimeoutError' })),
          this.timeoutMs,
        );
        try {
          this.notify(job);
          abort.signal.throwIfAborted();
          const value = await task(abort.signal, (progress) => {
            if (job.state.status !== 'running') return;
            if (!Number.isFinite(progress) || progress < 0 || progress > 1)
              throw new Error('任务进度无效');
            job.state = { status: 'running', progress };
            this.notify(job);
          });
          if (!abort.signal.aborted) {
            const path = outputPath?.(value);
            job.state = path ? { status: 'completed', outputPath: path } : { status: 'completed' };
            this.notify(job);
            resolve(value);
          }
        } catch (error) {
          if (!abort.signal.aborted) {
            job.state = {
              status: 'failed',
              message: (error instanceof Error && error.message) || '后台任务失败',
            };
            reject(error);
            this.notify(job);
          }
        } finally {
          clearTimeout(timer);
          this.entries.delete(job.id);
          this.active--;
          this.drain();
        }
      };
      const entry = { job, abort, run };
      this.entries.set(job.id, entry);
      this.pending.push(entry);
      try {
        this.notify(job);
      } catch (error) {
        this.entries.delete(job.id);
        this.pending.splice(this.pending.indexOf(entry), 1);
        throw error;
      }
      this.drain();
    });
    // 仅订阅记录的调用方不需要额外消费失败；需要结果时仍可 await 原始 Promise。
    result.catch(() => {});
    return { id: job.id, result };
  }
  private drain() {
    while (!this.closed && this.active < this.concurrency && this.pending.length) {
      const entry = this.pending.shift();
      if (!entry || entry.abort.signal.aborted) continue;
      this.active++;
      void entry.run().catch((error) => console.error('任务状态通知失败', error));
    }
  }
  cancel(id: string) {
    const entry = this.entries.get(id);
    if (!entry || !['queued', 'running'].includes(entry.job.state.status)) return;
    if (entry.job.state.status === 'queued') {
      this.pending.splice(this.pending.indexOf(entry), 1);
      this.entries.delete(id);
    }
    entry.abort.abort(new Error('任务已取消'));
  }
  close() {
    this.closed = true;
    for (const id of this.entries.keys()) this.cancel(id);
    this.listeners.clear();
  }
}
