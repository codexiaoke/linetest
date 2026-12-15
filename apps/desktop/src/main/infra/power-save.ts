import { createRequire } from 'node:module';

/** 原生阻断器的生命周期由主进程持有，测试可注入无系统副作用的适配器。 */
export interface PowerSaveAdapter {
  start(): number;
  stop(id: number): void;
  isStarted?(id: number): boolean;
}

/** 首次实际阻断时才加载 Electron，避免普通 Node 进程导入模块时依赖桌面运行时。 */
export function createElectronPowerSaveAdapter(): PowerSaveAdapter {
  const require = createRequire(import.meta.url);
  const blocker = () => {
    const electron: typeof import('electron') = require('electron');
    return electron.powerSaveBlocker;
  };
  return {
    start: () => blocker().start('prevent-app-suspension'),
    stop: (id) => blocker().stop(id),
    isStarted: (id) => blocker().isStarted(id),
  };
}

/** 全部后台工作共用一个系统阻断器，同一令牌重复上报只算一次。 */
export class PowerSaveCoordinator {
  private readonly leases = new Map<string, () => void>();
  private blockerId: number | undefined;

  constructor(private readonly adapter: PowerSaveAdapter = createElectronPowerSaveAdapter()) {}

  /** 按令牌去重后的活跃任务数。 */
  get activeCount(): number {
    return this.leases.size;
  }

  /** 有原生查询能力时以系统实际状态为准。 */
  get isBlocking(): boolean {
    return this.blockerId !== undefined && (this.adapter.isStarted?.(this.blockerId) ?? true);
  }

  /** 先成功启动再登记。旧释放回调不得释放相同令牌的新一轮任务。 */
  acquire(token: string): () => void {
    const existing = this.leases.get(token);
    if (existing) return existing;
    if (this.leases.size === 0) this.blockerId = this.adapter.start();
    const release = () => {
      if (this.leases.get(token) !== release) return;
      this.leases.delete(token);
      if (this.leases.size === 0) this.dispose();
    };
    this.leases.set(token, release);
    return release;
  }

  /** 允许由任务终态事件直接释放，重复终态不影响其他任务。 */
  release(token: string): void {
    this.leases.get(token)?.();
  }

  /** 退出时使所有回调失效，并归还唯一的系统句柄（含有效的零号句柄）。 */
  dispose(): void {
    this.leases.clear();
    const id = this.blockerId;
    if (id === undefined) return;
    try {
      this.adapter.stop(id);
    } finally {
      this.blockerId = undefined;
    }
  }
}
