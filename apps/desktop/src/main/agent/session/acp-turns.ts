import type { PromptReference, SubagentWakeMeta } from '@linetest/contracts';
import {
  formatAcpError,
  type AcpHostOptions,
  type AcpPromptOptions,
} from '../acp/acp-stream-utils.js';
import { AcpSteering, type NativeSteering } from './acp-steering.js';
import type { StreamChunkCoalescer } from './chunk-coalescer.js';
import { PromptQueue, type PendingPrompt } from './prompt-queue.js';

/** 一个外接连接只绑定一条对话。连接内串行调度各轮，请求卡回执不解除手动暂停。 */
export class AcpTurns {
  readonly queue = new PromptQueue();
  private current: PendingPrompt | undefined;
  private abort: AbortController | undefined;
  private steering: AcpSteering | undefined;

  constructor(
    private readonly host: AcpHostOptions,
    private readonly lifetime: AbortSignal,
    private readonly run: (input: PendingPrompt) => Promise<void>,
  ) {}

  get signal() {
    return this.abort?.signal;
  }

  get selection() {
    return this.current?.options.selection;
  }

  prompt(text: string, options: AcpPromptOptions, queuedId?: string) {
    this.lifetime.throwIfAborted();
    if (this.current) throw new Error('请等待当前回合结束');
    return this.run(this.queue.manual(text, options, queuedId));
  }

  reply(text: string, references: PromptReference[]) {
    this.queue.reply(text, references);
    if (this.lifetime.aborted || this.host.log.state.connection.status === 'failed')
      this.disconnect();
    else this.next();
  }

  wake(text: string, meta: SubagentWakeMeta): boolean {
    if (this.lifetime.aborted || this.host.log.state.connection.status === 'failed') return false;
    if (!this.queue.wake(text, meta)) return false;
    this.next();
    return true;
  }

  private next() {
    if (this.current) return;
    if (this.lifetime.aborted) return;
    const next = this.queue.next();
    if (!next) return;
    void this.run(next).catch((error: unknown) => {
      if (this.lifetime.aborted) return;
      const reason = formatAcpError(error, '发送失败').message;
      const text =
        (next.reply ? '请求卡已处理，回复导演失败。' : '排队消息发送失败。') +
        (this.host.redactSecrets?.(reason) ?? reason);
      this.host.log.add('system', { kind: 'text', text });
    });
  }

  begin(input: PendingPrompt) {
    this.current = input;
    this.abort = new AbortController();
    this.host.log.setPrompting(true);
    return this.abort;
  }

  startStream(native?: NativeSteering, chunks?: StreamChunkCoalescer) {
    this.steering = new AcpSteering(this.host.log, native, chunks);
    return this.steering;
  }

  steer(text: string, blocked: boolean, steerMessageId?: string) {
    const safe = this.host.redactSecrets?.(text.trim()) ?? text.trim();
    if (this.lifetime.aborted || this.abort?.signal.aborted || !this.current || !safe)
      throw new Error('当前对话没有可插话的回合');
    if (blocked) throw new Error('请直接回答当前澄清卡');
    // 握手或准备阶段尚无活动回合，直接排到队首，本轮结束后作为下一条消息发出。
    if (this.steering) this.steering.add(safe, steerMessageId);
    else this.queue.steerBeforeStream(safe, steerMessageId);
  }

  cancel() {
    if (!this.current) return false;
    this.abort?.abort(new Error('用户已取消本轮生成'));
    return true;
  }

  finish(completed: boolean) {
    const cancelled = this.abort?.signal.aborted;
    const success = completed && !cancelled && !this.lifetime.aborted;
    const remaining = this.steering?.finish(success) ?? [];
    this.queue.finish(success, remaining, this.steering ? undefined : this.current);
    this.current = undefined;
    this.steering = undefined;
    // 停止后保留已取消信号，拒绝适配器迟到的工具请求。
    if (!cancelled) this.abort = undefined;
    this.host.log.setPrompting(false);
    this.next();
  }

  disconnect() {
    if (!this.queue.disconnect()) return;
    const text = '智能体未连接，请求卡已处理，结果未发送给导演。';
    this.host.log.add('system', { kind: 'text', text });
  }
}
