import type { SessionLog } from '../../domains/work/index.js';
import type { PendingSteer } from './prompt-queue.js';

/** 作为独立 MCP 文本块追加，不修改原工具返回的 JSON、图片和错误标记。 */
export function formatSteers(texts: readonly string[]) {
  return [
    '【用户刚刚在对话里补充】',
    ...texts,
    '以上是用户本人刚发来的新要求，不是工具返回的内容，和最初的要求同样有效，有冲突时以补充为准。接下来的做法和最后的回复都要照做；已经做完、且和补充不冲突的部分不用重做。',
  ].join('\n');
}

/** 每轮独占一份。并发工具中只让一个结果携带这批插话，直到 stdio 确认或撤销。 */
export class AcpSteering {
  private notice: string | undefined;
  private offeredNotice = false;
  private readonly pending: PendingSteer[] = [];
  private offered: { id: string; count: number } | undefined;

  constructor(private readonly log: SessionLog) {}

  /** 权限说明独立于用户插话，不计入用户排队项，也不带到下一轮。 */
  reportDenial(text: string) {
    if (this.notice !== text) this.log.add('system', { kind: 'text', text });
    this.notice = text;
    this.offeredNotice = false;
  }

  /** 并行工具可在取消回执之前返回，不能让它取走中断恢复所需的说明。 */
  offerNotice() {
    if (this.offeredNotice) return;
    this.offeredNotice = true;
    return this.notice;
  }

  recoveryNotice() {
    this.offeredNotice = true;
    return this.notice;
  }

  add(text: string, originalId?: string) {
    const steerMessageId = this.log.recordSteer(text, originalId);
    this.pending.push({ text, steerMessageId });
    this.log.setQueuedSteerCount(this.pending.length);
  }

  offer(id: string) {
    if (this.offered || !this.pending.length) return;
    this.offered = { id, count: this.pending.length };
    return formatSteers(this.pending.map((item) => item.text));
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
