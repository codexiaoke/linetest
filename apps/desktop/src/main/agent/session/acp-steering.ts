import type { SessionLog } from '../../domains/work/index.js';

/** 作为独立 MCP 文本块追加，不修改原工具返回的 JSON、图片和错误标记。 */
export function formatSteers(texts: readonly string[]) {
  return [
    '【用户刚刚补充】',
    ...texts,
    '请先按这条补充调整接下来的做法；已经做完、且和补充不冲突的部分不用重做。',
  ].join('\n');
}

/** 每轮独占一份。并发工具中只让一个结果携带这批插话，直到 stdio 确认或撤销。 */
export class AcpSteering {
  private readonly pending: string[] = [];
  private offered: { id: string; count: number } | undefined;

  constructor(private readonly log: SessionLog) {}

  add(text: string) {
    this.log.add('user', { kind: 'text', text: '[插话] ' + text });
    this.pending.push(text);
    this.log.setQueuedSteerCount(this.pending.length);
  }

  offer(id: string) {
    if (this.offered || !this.pending.length) return;
    this.offered = { id, count: this.pending.length };
    return formatSteers(this.pending);
  }

  settle(id: string, delivered: boolean) {
    if (this.offered?.id !== id) return;
    const { count } = this.offered;
    this.offered = undefined;
    if (!delivered) return;
    // 回执在途时可能又收到了补充，仅消费当时附上的前缀。
    this.pending.splice(0, count);
    this.log.setQueuedSteerCount(this.pending.length);
  }

  disconnect() {
    this.offered = undefined;
  }

  finish() {
    this.disconnect();
    if (this.pending.length) this.log.setQueuedSteerCount(0);
    return this.pending.splice(0);
  }
}
