import { randomUUID } from 'node:crypto';
import type { PromptReference, QueuedPromptSummary, SubagentWakeMeta } from '@linetest/contracts';
import type { AcpPromptOptions } from '../acp/acp-stream-utils.js';

/** 仅保留原始输入，发送前再经普通回合入口解析作品引用。请求卡与子智能体唤醒回复不进入界面队列。 */
export interface PendingPrompt extends PendingSteer {
  options: AcpPromptOptions;
  summary?: QueuedPromptSummary;
  prepare?: () => Promise<void>;
  reply?: boolean;
  subagentWake?: SubagentWakeMeta | undefined;
}

/** 握手中的引导尚未写入聊天记录。已经写入的引导只凭消息 ID 关联，允许多次发送同一句话。 */
export interface PendingSteer {
  text: string;
  steerMessageId?: string | undefined;
}

function queued(input: PendingPrompt): PendingPrompt & { summary: QueuedPromptSummary } {
  const { text, options } = input;
  const hasAttachments = Boolean(options.attachments?.length);
  const skillCount = options.skills?.length ?? 0;
  const textOnly = Boolean(
    text.trim() &&
    !hasAttachments &&
    !skillCount &&
    !options.selection &&
    !options.voiceNote &&
    !options.references?.length,
  );
  return {
    ...input,
    summary: {
      id: randomUUID(),
      text,
      hasAttachments,
      skillCount,
      textOnly,
      createdAt: new Date().toISOString(),
    },
  };
}

/** 一个实例只属于一条对话。暂停只约束待发消息，已处理请求卡的回执仍按原顺序发送。 */
export class PromptQueue {
  private readonly items: ReturnType<typeof queued>[] = [];
  private readonly replies: PendingPrompt[] = [];
  private readonly preparing = new Set<string>();
  private readonly delivering = new Set<string>();
  private isPaused = false;
  private disposed = false;

  /** 在途项保留原槽位，但不可再次操作或自动发送。并行拒收时不依赖已经失效的数组下标。 */
  private get waiting() {
    return this.delivering.size
      ? this.items.filter((item) => !this.delivering.has(item.summary.id))
      : this.items;
  }

  snapshot() {
    return {
      queuedPrompts: this.waiting.map((entry) => entry.summary),
      queuePaused: this.isPaused,
    };
  }

  /** 排队摘要只给界面展示，原消息 ID 与子智能体唤醒标记只在宿主内部随回合传递。 */
  turnHistory(input: PendingPrompt) {
    if (!input.steerMessageId && !input.subagentWake) return;
    return {
      ...(input.steerMessageId
        ? {
            steerMessageId: input.steerMessageId,
            queuedSteerIds: this.waiting.flatMap(({ steerMessageId }) =>
              steerMessageId ? [steerMessageId] : [],
            ),
          }
        : {}),
      ...(input.subagentWake ? { subagentWake: input.subagentWake } : {}),
    };
  }

  enqueue(input: PendingPrompt) {
    if (this.disposed) throw new Error('导演已关闭');
    this.items.push(queued(input));
  }

  reply(text: string, references: PromptReference[]) {
    this.replies.push({ text, options: { references }, reply: true });
  }

  /** 异步委派子智能体完成后入队自动唤醒主导演，与请求卡回执共用高优通道且不打断用户排队。 */
  wake(text: string, subagentWake: SubagentWakeMeta) {
    if (this.disposed) return false;
    this.replies.push({ text, options: {}, reply: true, subagentWake });
    return true;
  }

  get(id: string) {
    const item = this.waiting.find((entry) => entry.summary.id === id);
    if (!item) throw new Error('这条排队消息已发送或已移除');
    return item;
  }

  remove(id: string) {
    const item = this.get(id);
    this.items.splice(this.items.indexOf(item), 1);
    return item;
  }

  /** 等待 Worker 确认期间先占用该条，避免回合同时结束时又自动发送一次。 */
  async steer(id: string, deliver: (text: string, steerMessageId?: string) => Promise<void>) {
    const item = this.get(id);
    if (!item.summary.textOnly) {
      throw new Error('只有纯文字消息可以改为引导，请移除附件、技能、语音备注、引用或选区');
    }
    this.delivering.add(id);
    try {
      await deliver(item.text, item.steerMessageId);
      if (!this.disposed) this.items.splice(this.items.indexOf(item), 1);
    } finally {
      this.delivering.delete(id);
    }
  }

  /** 只在手动发送通过运行态检查后恢复，自动回复不能解除暂停。 */
  manual(text: string, options: AcpPromptOptions, id?: string): PendingPrompt {
    const input = id ? this.remove(id) : { text, options };
    this.isPaused = false;
    return input;
  }

  next(): PendingPrompt | undefined {
    const reply = this.replies.shift();
    if (reply || this.isPaused) return reply;
    const next = this.waiting[0];
    if (next) return this.items.splice(this.items.indexOf(next), 1)[0];
  }

  /** 未进入聊天记录的消息（如引用解析失败）仍可重试；已开始的回合不重复执行。 */
  finish(completed: boolean, steers: readonly PendingSteer[], unsent?: PendingPrompt) {
    if (this.disposed) return;
    if (!completed) this.isPaused = true;
    if (unsent?.summary) this.items.unshift({ ...unsent, summary: unsent.summary });
    this.items.splice(
      this.afterPreparing(),
      0,
      ...steers.map((steer) => queued({ ...steer, options: {} })),
    );
    this.preparing.clear();
  }

  private afterPreparing() {
    return this.items.findLastIndex((entry) => this.preparing.has(entry.summary.id)) + 1;
  }

  /** 握手时连续插话都在普通消息前，保留原顺序，即使期间移除了队列项。 */
  steerBeforeStream(text: string, steerMessageId?: string) {
    if (this.disposed) return;
    const item = queued({ text, steerMessageId, options: {} });
    this.items.splice(this.afterPreparing(), 0, item);
    this.preparing.add(item.summary.id);
  }

  get paused() {
    return this.isPaused;
  }

  /** ACP 握手或连接失效时原对话仍在。仅请求卡回执绑定旧连接，用户消息留给手动重试。 */
  disconnect() {
    const discarded = this.replies.length;
    this.replies.length = 0;
    this.isPaused = true;
    return discarded;
  }

  /** 同一对话重连才可接管，切换通道、对话或作品直接销毁。 */
  retryIn(target: PromptQueue) {
    target.items.push(...this.waiting);
    target.isPaused = this.isPaused;
    this.dispose();
  }

  dispose() {
    this.disposed = true;
    this.preparing.clear();
    this.items.length = 0;
    this.replies.length = 0;
    this.isPaused = false;
  }
}
