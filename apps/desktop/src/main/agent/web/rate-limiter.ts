/** 单调时钟返回毫秒数，可配合测试计时器推进滚动窗口。 */
interface RateOptions {
  now?: () => number;
  qps?: number;
  maxConcurrent?: number;
}

/** 每个请求占一个并发位和一秒窗口内的一次启动额度，取消排队不消费额度。 */
export class WebRateLimiter {
  private readonly now: () => number;
  private readonly qps: number;
  private readonly maxConcurrent: number;
  private readonly starts: number[] = [];
  private readonly waiting = new Set<() => void>();
  private active = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: RateOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.qps = options.qps ?? 4;
    this.maxConcurrent = options.maxConcurrent ?? 4;
    if (![this.qps, this.maxConcurrent].every((n) => Number.isSafeInteger(n) && n > 0))
      throw new Error('限流参数必须为正整数');
  }

  /** 任务结束或失败均归还并发位，已启动的请求仍计入 QPS。 */
  async run<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = () => {
        this.waiting.delete(start);
        reject(signal.reason);
        this.drain();
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.waiting.add(start);
      this.drain();
    });
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      this.active--;
      this.drain();
    }
  }

  private drain() {
    // 全队只保留一个唤醒计时器，取消最后一个等待者时立即回收。
    clearTimeout(this.timer);
    const now = this.now();
    while (this.starts[0] !== undefined && now - this.starts[0] >= 1000) this.starts.shift();
    for (const start of this.waiting) {
      if (this.active >= this.maxConcurrent) return;
      const oldest = this.starts[0];
      if (this.starts.length >= this.qps && oldest !== undefined) {
        this.timer = setTimeout(() => this.drain(), Math.ceil(oldest + 1000 - now));
        return;
      }
      this.waiting.delete(start);
      this.active++;
      this.starts.push(now);
      start();
    }
  }
}
