type ChunkKind = 'text' | 'thought';
const WINDOW_MS = 48;

/** 只合并同一回合内相邻的同类增量。首段启动固定窗口，持续输出也不会推迟刷盘。 */
export class StreamChunkCoalescer {
  private pending: { kind: ChunkKind; text: string; timer: NodeJS.Timeout } | undefined;
  private disposed = false;

  constructor(
    private readonly write: (kind: ChunkKind, text: string) => void,
    private readonly onFailure: () => void,
  ) {}

  /** 思考与正文切换是同步屏障，前一段必须先于新类型落库。 */
  push(kind: ChunkKind, text: string): void {
    if (!text || this.disposed) return;
    if (this.pending?.kind === kind) {
      this.pending.text += text;
      return;
    }
    this.flush();
    if (this.disposed) return;
    this.pending = { kind, text, timer: setTimeout(() => this.flush(), WINDOW_MS) };
  }

  /** 先摘除定时器及缓冲，再触发会话广播，避免同步回调重入时重复写出。 */
  flush(): void {
    const batch = this.pending;
    if (!batch) return;
    this.pending = undefined;
    clearTimeout(batch.timer);
    try {
      this.write(batch.kind, batch.text);
    } catch {
      // 定时回调已离开协议处理栈，落库异常必须交还宿主终止回合，不能逃逸至主进程。
      this.disposed = true;
      this.onFailure();
    }
  }

  /** 关闭时同步交付尾段，后续迟到的事件不得重新启动定时器。 */
  dispose(): void {
    this.disposed = true;
    this.flush();
  }
}
