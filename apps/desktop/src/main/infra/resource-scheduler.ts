import { addAbortListener } from 'node:events';

/** 并发名额由各类资源独立持有，所有作品共享同一调度器。 */
export type ResourcePool = 'offscreen' | 'ffmpeg' | 'analysis';
/** 前景优先只影响排队次序，不抢占已签发的租约。 */
export type ResourcePriority = 'foreground' | 'background';
/** 实际工作和清理均结束后归还，重复释放无效。 */
export interface ResourceLease {
  release(): void;
}

type Waiter = () => void;

function createPool(capacity = 2) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new RangeError('资源池容量必须是正整数');
  }
  return { capacity, active: 0, foreground: new Set<Waiter>(), background: new Set<Waiter>() };
}

type Pool = ReturnType<typeof createPool>;

function poolSnapshot(pool: Pool) {
  return {
    active: pool.active,
    capacity: pool.capacity,
    queuedForeground: pool.foreground.size,
    queuedBackground: pool.background.size,
  };
}

function issueLease(pool: Pool): ResourceLease {
  pool.active++;
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      pool.active--;
      // 同步交接，避免后到请求在等待者恢复执行前占走名额。
      while (pool.active < pool.capacity) {
        const next = pool.foreground.values().next().value ?? pool.background.values().next().value;
        if (!next) break;
        next();
      }
    },
  };
}

/** 进程内各资源池分别限流，同优先级按插入顺序签发。 */
export class GlobalResourceScheduler {
  private readonly pools: Record<ResourcePool, Pool>;

  constructor(capacities: Partial<Record<ResourcePool, number>> = {}) {
    this.pools = {
      offscreen: createPool(capacities.offscreen),
      ffmpeg: createPool(capacities.ffmpeg),
      analysis: createPool(capacities.analysis),
    };
  }

  /** 取消仅撤销等待中的请求。签发后由持有者在工作真正结束时释放。 */
  acquire(
    pool: ResourcePool,
    priority: ResourcePriority,
    signal?: AbortSignal,
  ): Promise<ResourceLease> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const state = this.pools[pool];
    if (state.active < state.capacity) return Promise.resolve(issueLease(state));

    const queue = state[priority];
    return new Promise((resolve, reject) => {
      const grant = () => {
        queue.delete(grant);
        listener?.[Symbol.dispose]();
        // 同一信号的其他监听器可能先释放租约，此时取消回调还没出队。
        if (signal?.aborted) reject(signal.reason);
        else resolve(issueLease(state));
      };
      queue.add(grant);
      const listener =
        signal &&
        addAbortListener(signal, () => {
          queue.delete(grant);
          reject(signal.reason);
        });
    });
  }

  /** 获得名额后再次检查取消，任务失败或中止也会归还名额。 */
  async run<T>(
    pool: ResourcePool,
    priority: ResourcePriority,
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    const lease = await this.acquire(pool, priority, signal);
    try {
      signal?.throwIfAborted();
      return await task();
    } finally {
      lease.release();
    }
  }

  /** 只返回瞬时计数，诊断方无法修改队列。 */
  snapshot() {
    return {
      offscreen: poolSnapshot(this.pools.offscreen),
      ffmpeg: poolSnapshot(this.pools.ffmpeg),
      analysis: poolSnapshot(this.pools.analysis),
    };
  }
}
