import { randomUUID } from 'node:crypto';
import { JobRecordSchema, type JobRecord } from '@linetest/contracts';

/** 默认任务总时长上限（毫秒），保持历史短任务与抽帧行为不变。 */
export const DEFAULT_JOB_TIMEOUT_MS = 120_000;
/** 导出任务无进展看门狗上限（毫秒）：连续无帧进度且无心跳时判定卡死。 */
export const EXPORT_STALL_TIMEOUT_MS = 120_000;
/** 批量配音单句合成超时上限（毫秒），覆盖较慢的本地语音模型单句推理。 */
export const BATCH_NARRATION_SENTENCE_TIMEOUT_MS = 120_000;
/** 批量配音队列级看门狗上限（毫秒），略大于单句超时以便单句超时先触发并保留部分成果。 */
export const BATCH_NARRATION_STALL_TIMEOUT_MS = BATCH_NARRATION_SENTENCE_TIMEOUT_MS + 15_000;

/**
 * 后台任务超时策略：
 * - `total`：自任务进入 `running` 起计算总时长上限，适合短任务或无中间进度的单次外部调用；
 * - `stall`：无进展看门狗，每次调用 `progress()` 或 `heartbeat()` 均重置计时器，仅在连续 `ms` 毫秒
 *   既无进度推进也无心跳时判定卡死超时，适合长片导出与批量配音。
 */
export type JobTimeoutPolicy =
  { readonly kind: 'total'; readonly ms: number } | { readonly kind: 'stall'; readonly ms: number };

/** 入队附加选项，可按任务覆盖超时策略与失败提示文案。 */
export interface JobEnqueueOptions {
  /** 超时策略；省略时沿用队列默认 `{ kind: 'total', ms: timeoutMs }`。 */
  timeout?: JobTimeoutPolicy;
  /** 可选超时文案构造器，用于按任务类型输出明确诊断信息。 */
  timeoutMessage?: (policy: JobTimeoutPolicy) => string;
}

/**
 * 任务实现须将 `signal` 传给子进程或后台工作，并在清理结束后结算 Promise：
 * - `progress(fraction)` 汇报 `[0, 1]` 进度，合并密集通知，在 `stall` 模式下每次都重置看门狗；
 * - `heartbeat()` 用于不推进进度的长阶段（如收尾封装、混音）保活，仅重置看门狗而不刷屏推送状态。
 */
export type JobTask<T> = (
  signal: AbortSignal,
  progress: (fraction: number) => void,
  heartbeat: () => void,
) => Promise<T>;

interface Entry {
  job: JobRecord;
  abort: AbortController;
  run: () => Promise<void>;
}

function formatTimeoutDuration(ms: number): string {
  if (ms >= 1000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  return `${ms} 毫秒`;
}

function defaultTimeoutMessage(kind: JobRecord['kind'], policy: JobTimeoutPolicy): string {
  if (policy.kind === 'stall') {
    const duration = formatTimeoutDuration(policy.ms);
    return kind === 'export' ? `导出 ${duration}无进展` : `后台任务 ${duration}无进展`;
  }
  return '后台任务超时';
}

interface WatchdogController {
  arm: () => void;
  reset: () => void;
  clear: () => void;
}

function createJobWatchdog(
  job: JobRecord,
  abort: AbortController,
  policy: JobTimeoutPolicy,
  timeoutMessage?: (policy: JobTimeoutPolicy) => string,
): WatchdogController {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };
  const arm = () => {
    clear();
    timer = setTimeout(() => {
      const message = timeoutMessage
        ? timeoutMessage(policy)
        : defaultTimeoutMessage(job.kind, policy);
      abort.abort(Object.assign(new Error(message), { name: 'TimeoutError' }));
    }, policy.ms);
  };
  const reset = () => {
    if (policy.kind !== 'stall' || job.state.status !== 'running' || abort.signal.aborted) return;
    arm();
  };
  return { arm, reset, clear };
}

function resolveEnqueueConfig<T>(
  defaultTimeoutMs: number,
  outputPathOrOptions?:
    | ((result: T) => string | undefined)
    | (JobEnqueueOptions & { outputPath?: (result: T) => string | undefined }),
  extraOptions?: JobEnqueueOptions,
) {
  const outputPath =
    typeof outputPathOrOptions === 'function'
      ? outputPathOrOptions
      : outputPathOrOptions?.outputPath;
  const options: JobEnqueueOptions | undefined =
    typeof outputPathOrOptions === 'function' || outputPathOrOptions === undefined
      ? extraOptions
      : outputPathOrOptions;
  const policy: JobTimeoutPolicy = options?.timeout ?? { kind: 'total', ms: defaultTimeoutMs };
  if (!Number.isFinite(policy.ms) || policy.ms <= 0) throw new Error('任务超时参数无效');
  return { outputPath, options, policy };
}

interface JobRunContext<T> {
  readonly job: JobRecord;
  readonly abort: AbortController;
  readonly watchdog: WatchdogController;
  readonly task: JobTask<T>;
  readonly outputPath?: ((result: T) => string | undefined) | undefined;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

/**
 * 后台任务并发队列。
 *
 * 状态转换：
 * - `queued -> running`：取得并发名额开始执行并启动对应超时计时器；
 * - `queued -> cancelled`：排队期间收到 `cancel()` / `close()`，立即出队并拒绝结果 Promise；
 * - `running -> completed`：任务在未中止前正常返回；
 * - `running -> failed`：任务抛出异常，或超时计时器触发（以 `TimeoutError` 中止 `AbortController`）；
 * - `running -> cancelled`：外部主动调用 `cancel()` / `close()`（以普通错误中止 `AbortController`）。
 *
 * 超时与取消的区别：
 * - 超时与取消都通过 `AbortSignal` 通知底层任务和子进程立刻停止，并立即发布不可逆终态；
 * - 超时以 `name === 'TimeoutError'` 标记中止原因，终态记为 `failed` 并携带超时原因文案；
 * - 主动取消以普通取消错误中止，终态记为 `cancelled`，与故障失败严格区分；
 * - 实际工作未彻底退出前仍占其并发名额，迟到的进度、心跳、结果或异常均不再覆盖终态。
 */
export class JobQueue {
  private readonly entries = new Map<string, Entry>();
  private readonly pending: Entry[] = [];
  private readonly listeners = new Set<(job: JobRecord) => void>();
  // 同作品导出串行，避免并发写同一显式文件名；取消后也须等编码器释放资源。
  private exporting = false;
  private active = 0;
  private closed = false;
  constructor(
    private readonly concurrency = 2,
    private readonly timeoutMs = DEFAULT_JOB_TIMEOUT_MS,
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
  /** 以最近一次已发布的进度为基准，细小推进可累计。保活不受落库和广播频率影响。 */
  private progressReporter<T>({ job, abort, watchdog }: JobRunContext<T>) {
    let lastTime = performance.now();
    let lastProgress = 0;
    return (progress: number) => {
      if (job.state.status !== 'running' || abort.signal.aborted) return;
      if (!Number.isFinite(progress) || progress < 0 || progress > 1)
        throw new Error('任务进度无效');
      watchdog.reset();
      const now = performance.now();
      if (
        progress !== 0 &&
        progress !== 1 &&
        now - lastTime < 80 &&
        Math.abs(progress - lastProgress) + Number.EPSILON < 0.01
      )
        return;
      lastTime = now;
      lastProgress = progress;
      job.state = { status: 'running', progress };
      this.notify(job);
    };
  }
  private async executeJob<T>(ctx: JobRunContext<T>) {
    const { job, abort, watchdog, task, outputPath, resolve, reject } = ctx;
    job.state = { status: 'running', progress: 0 };
    watchdog.arm();
    try {
      const progress = this.progressReporter(ctx);
      this.notify(job);
      abort.signal.throwIfAborted();
      const value = await task(abort.signal, progress, () => watchdog.reset());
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
      watchdog.clear();
      this.entries.delete(job.id);
      if (job.kind === 'export') this.exporting = false;
      this.active--;
      this.drain();
    }
  }
  enqueue<T>(
    details: Pick<JobRecord, 'title' | 'kind' | 'snapshotId'>,
    task: JobTask<T>,
    outputPathOrOptions?:
      | ((result: T) => string | undefined)
      | (JobEnqueueOptions & { outputPath?: (result: T) => string | undefined }),
    extraOptions?: JobEnqueueOptions,
  ) {
    if (this.closed) throw new Error('任务队列已关闭');
    const { outputPath, options, policy } = resolveEnqueueConfig(
      this.timeoutMs,
      outputPathOrOptions,
      extraOptions,
    );
    const job = JobRecordSchema.parse({
      ...details,
      id: randomUUID(),
      state: { status: 'queued' },
    });
    const abort = new AbortController();
    const result = new Promise<T>((resolve, reject) => {
      const watchdog = createJobWatchdog(job, abort, policy, options?.timeoutMessage);
      abort.signal.addEventListener(
        'abort',
        () => {
          watchdog.clear();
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
      const entry: Entry = {
        job,
        abort,
        run: () => this.executeJob({ job, abort, watchdog, task, outputPath, resolve, reject }),
      };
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
    return { id: job.id, result, state: () => structuredClone(job.state) };
  }
  private drain() {
    while (!this.closed && this.active < this.concurrency && this.pending.length) {
      const index = this.pending.findIndex(({ job }) => !this.exporting || job.kind !== 'export');
      if (index < 0) return;
      const [entry] = this.pending.splice(index, 1);
      if (!entry || entry.abort.signal.aborted) continue;
      if (entry.job.kind === 'export') this.exporting = true;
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
