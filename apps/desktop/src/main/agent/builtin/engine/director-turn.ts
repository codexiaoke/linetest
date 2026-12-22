import { ToolDispatcher, type DirectorWorkPort } from '../../runtime/index.js';
import { StreamChunkCoalescer } from '../../session/chunk-coalescer.js';
import type { PendingPrompt, PendingSteer, PromptQueue } from '../../session/prompt-queue.js';
import type { BuiltinWorkerHost } from '../worker-host.js';
import type { WorkerTurnEvent } from '../worker-protocol.js';
import type { ContextManager } from './context-manager.js';
import type { ProviderRegistry } from './provider-registry.js';
import type { Redactor } from './redaction.js';
import { VisionHelper } from './vision-helper.js';

export type DirectorWorker = Pick<
  BuiltinWorkerHost,
  | 'start'
  | 'dispose'
  | 'startTurn'
  | 'cancelTurn'
  | 'steerTurn'
  | 'compactTurn'
  | 'visionAnalyze'
  | 'sendToolResult'
  | 'subscribeTurnEvents'
>;
export interface Connection {
  worker: DirectorWorker;
  version: string;
}
interface Session {
  work: DirectorWorkPort;
  conversationId: string;
  registry: ProviderRegistry;
  context: ContextManager;
  queue: PromptQueue;
  redact: Redactor;
}
type OutstandingSteer = PendingSteer & { state: 'buffered' | 'pending' | 'confirmed' };
type ToolEvent = Extract<WorkerTurnEvent, { type: 'tool_call' }>;

/** 每轮捕获启动时的对话与路由。事件和异步工具回执绝不能查询当前选中的对话。 */
export class DirectorTurn {
  private readonly controller = new AbortController();
  // 正常回合结束只清理在途 RPC，已交给作品队列的导出仅随显式取消停止。
  private readonly exportController = new AbortController();
  // RPC 并发发出，按发送顺序记账。消费事件可能比确认先到，后面的回复必须等插话落盘。
  private outstanding: OutstandingSteer[] = [];
  private receipts = Promise.resolve();
  private readonly deferred: WorkerTurnEvent[] = [];
  private phase: 'preparing' | 'running' | 'ended' = 'preparing';

  private onTurnStarted: (() => void) | undefined;
  private failure?: Error;
  private readonly turnId: string;
  private readonly dispatcher: ToolDispatcher;
  private readonly vision: VisionHelper;
  private readonly id;
  private readonly log;
  private readonly chunks: StreamChunkCoalescer;
  private readonly route;
  constructor(
    private readonly session: Session,
    private readonly connection: Connection,
    turnId: string,
  ) {
    const { work, conversationId, registry, redact, context } = session;
    this.id = conversationId;
    this.log = work.log;
    this.chunks = new StreamChunkCoalescer(
      (kind, text) => this.log.appendChunk(conversationId, kind, text, redact.text),
      () => this.fail(),
    );
    this.turnId = turnId;
    this.route = { main: registry.main, vision: registry.vision };
    this.vision = new VisionHelper(connection.worker, this.route, turnId, redact.text);
    const withoutImages = this.vision.withoutImages;
    this.dispatcher = new ToolDispatcher(work, conversationId, redact.text, {
      tools: context.tools,
      ...(withoutImages && { withoutImages }),
    });
  }

  async run(
    input: ReturnType<ContextManager['prepare']>,
    transcript: Parameters<ContextManager['save']>[2],
  ) {
    const { context } = this.session;
    const { worker, version } = this.connection;
    const turnId = this.turnId;
    this.onTurnStarted = input.commit;
    const unsubscribe = worker.subscribeTurnEvents((event) => {
      if (event.turnId !== turnId) return;
      try {
        this.handleEvent(event);
      } catch {
        this.fail();
      }
    });
    try {
      const userMessage = await this.vision.userMessage(input.text, input.images);
      this.controller.signal.throwIfAborted();
      const result = await worker
        .startTurn({
          turnId,
          conversationId: this.id,
          config: this.route.main.config,
          systemPrompt: context.systemPrompt,
          tools: this.dispatcher.tools,
          transcript,
          userMessage,
          maxAutoFixRounds: 2,
        })
        .finally(() => {
          // 结束时停止接单，等在途 RPC 各自确认或退回。进程退出同样会拒绝全部请求。
          this.phase = 'ended';
          return this.receipts;
        });
      this.chunks.flush();
      if (result.turnId !== turnId) throw new Error('导演回合响应不匹配');
      this.reconcileSteers(result);
      if (this.failure) throw this.failure;
      context.save(this.id, version, result.finalTranscript);
      this.usage(result.usage);
      if (result.stopReason === 'error') {
        throw new Error('模型响应失败，请检查网络、模型或账号配置。');
      }
      if (result.stopReason === 'length') this.status('模型输出仍被截断，已达自动续写上限。');
      if (result.stopReason === 'aborted' || this.controller.signal.aborted) {
        return 'interrupted' as const;
      }
      input.commit();
      return 'completed' as const;
    } catch (error) {
      this.chunks.flush();
      if (this.failure) throw this.failure;
      if (this.controller.signal.aborted) {
        return 'interrupted' as const;
      }
      throw error;
    } finally {
      this.chunks.dispose();
      this.phase = 'ended';
      this.onTurnStarted = undefined;
      unsubscribe();
      this.controller.abort();
      if (this.outstanding.length) this.log.setQueuedSteerCount(0, this.id);
    }
  }

  /** 正常终态以 Worker 的未消费列表为准。异常中断可能没有终态列表，保留未确认的部分。 */
  private reconcileSteers(result: Extract<WorkerTurnEvent, { type: 'turn_ended' }>) {
    if (
      !result.undeliveredSteers &&
      (result.stopReason === 'error' || result.stopReason === 'aborted')
    )
      return;
    const hadPending = this.outstanding.length > 0;
    // Worker 顺序消费，终态列表只含剩余后缀。按数量保留原对象和 ID，避免同文插话错配。
    const remaining = result.undeliveredSteers ?? [];
    const confirmed = this.confirmedCount();
    this.consumeSteers(confirmed - remaining.length);
    for (const text of remaining.slice(confirmed))
      this.outstanding.push({ text: this.session.redact.text(text), state: 'buffered' });
    if (hadPending && !this.outstanding.length) this.count();
  }

  get undeliveredSteers() {
    return this.outstanding.map(({ text, steerMessageId }) => ({ text, steerMessageId }));
  }

  private flushPendingSteers() {
    for (const item of this.outstanding) {
      if (item.state === 'buffered') void this.sendSteer(item);
    }
  }

  /** 准备期已向用户确认的插话即使被拒也要顺延；实时插话被拒只由调用方恢复原队列项。 */
  private async sendSteer(item: OutstandingSteer, originalId?: string) {
    const buffered = item.state === 'buffered';
    item.state = 'pending';
    const ack = this.connection.worker.steerTurn(this.turnId, item.text).then(
      () => undefined,
      (error: unknown) => this.session.redact.error(error),
    );
    const settled = Promise.all([this.receipts, ack])
      .then(([, error]) => {
        if (error && buffered) item.state = 'buffered';
        else if (error) this.outstanding = this.outstanding.filter((entry) => entry !== item);
        else {
          item.state = 'confirmed';
          if (!buffered) this.recordSteer(item, originalId);
        }
        for (const event of this.deferred.splice(0)) this.handleEvent(event);
      })
      // 已确认后写入日志失败属于本轮异常，不能再以拒收名义让调用方重发。
      .catch(() => this.fail());
    this.receipts = settled;
    if (buffered) return;
    const error = await ack;
    if (error) throw error;
    await settled;
  }

  private recordSteer(item: OutstandingSteer, originalId?: string) {
    this.chunks.flush();
    item.steerMessageId = this.log.recordSteer(item.text, originalId, this.id);
    this.count();
  }

  private confirmedCount() {
    return this.outstanding.filter((item) => item.state === 'confirmed').length;
  }

  /** 消费只涉及已确认前缀时立即处理，不因后续插话还在等待确认而阻塞当前回复。 */
  private handleEvent(event: WorkerTurnEvent) {
    const waiting =
      event.type === 'steer_drained' &&
      this.confirmedCount() < event.count &&
      this.outstanding.some((item) => item.state === 'pending');
    if (this.deferred.length || waiting) this.deferred.push(event);
    else this.receive(event);
  }

  private status(text: string) {
    this.log.addToConversation(this.id, 'system', {
      kind: 'text',
      text: this.session.redact.text(text),
    });
  }
  private usage(usage: Extract<WorkerTurnEvent, { type: 'usage_update' }>['usage']) {
    this.log.setUsage({ ...usage, providerId: this.route.main.providerId }, this.id);
  }
  private receive(event: WorkerTurnEvent) {
    if (event.type === 'stream_event' && (event.event === 'thinking' || event.event === 'text')) {
      this.chunks.push(event.event === 'thinking' ? 'thought' : 'text', event.delta);
      return;
    }
    // 状态、工具、历史快照、用量和结束通知都不能越过前面的正文。
    this.chunks.flush();
    switch (event.type) {
      case 'turn_started':
        this.phase = 'running';
        // Worker 已接收包含状态增量的用户输入，立即提交基准状态避免中断回合后重复注入。
        this.onTurnStarted?.();
        this.onTurnStarted = undefined;
        this.flushPendingSteers();
        break;
      case 'stream_event':
        if (event.event === 'status') this.status(event.delta);
        break;
      case 'transcript_snapshot':
        this.session.context.save(this.id, this.connection.version, event.transcript);
        break;
      case 'usage_update':
        this.usage(event.usage);
        break;
      case 'steer_drained':
        this.consumeSteers(event.count);
        this.count();
        break;
      case 'tool_call':
        void this.tool(event).catch(() => this.fail());
        break;
    }
  }
  private async tool(call: ToolEvent) {
    const signal = this.controller.signal;
    if (signal.aborted) return;
    const { redact } = this.session;
    const toolCallId = redact.text(call.callId);
    this.log.upsertConversationToolCall(this.id, {
      toolCallId,
      title: redact.text(call.name),
      name: redact.text(call.name),
      status: 'in_progress',
      inputText: JSON.stringify(redact.tree(call.args)),
    });
    const receipt = await this.dispatcher.dispatch(
      { ...call, args: redact.tree(call.args) },
      call.name === 'export_work' ? this.exportController.signal : signal,
    );
    if (signal.aborted) return;
    const content = await this.vision.result(call.name, receipt.content);
    if (signal.aborted) return;
    const outputText = content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
    this.chunks.flush();
    this.log.upsertConversationToolCall(this.id, {
      toolCallId,
      status: receipt.isError ? 'failed' : 'completed',
      outputText: redact.text(outputText),
    });
    await this.connection.worker.sendToolResult({ ...receipt, turnId: call.turnId, content });
  }
  private consumeSteers(count: number) {
    // 尚未转交给 Worker 的插话不参与它的消费计数。
    this.outstanding = this.outstanding.filter(
      (item) => item.state !== 'confirmed' || count-- <= 0,
    );
  }
  private count() {
    // 准备期已落盘的消息等待确认时仍然可见，实时插话仅在确认后计入，拒收不会误触发送达。
    const count = this.outstanding.filter((item) => item.steerMessageId).length;
    this.log.setQueuedSteerCount(count, this.id);
  }
  async steer(text: string, steerMessageId?: string) {
    if (this.phase === 'ended' || this.controller.signal.aborted) throw new Error('导演已停止生成');
    const safe = this.session.redact.text(text.trim());
    if (!safe) throw new Error('当前对话没有可插话的回合');
    const state = this.phase === 'preparing' ? 'buffered' : 'pending';
    const item: OutstandingSteer = { text: safe, state };
    this.outstanding.push(item);
    if (state === 'pending') return this.sendSteer(item, steerMessageId);
    try {
      this.recordSteer(item, steerMessageId);
    } catch (error) {
      this.outstanding = this.outstanding.filter((entry) => entry !== item);
      throw this.session.redact.error(error);
    }
  }
  private fail() {
    this.chunks.flush();
    if (this.controller.signal.aborted) return;
    this.failure = new Error('导演回执处理失败，请检查作品和连接。');
    void this.cancel().catch(() => this.connection.worker.dispose());
  }
  async cancel() {
    this.chunks.flush();
    this.controller.abort();
    this.exportController.abort();
    await this.connection.worker.cancelTurn(this.turnId);
  }

  /** 进程意外退出时，连接状态先于在途 RPC 的拒绝到达，宿主须先保存最后的增量。 */
  flushChunks() {
    this.chunks.flush();
  }
}

export function beginInput(session: Session, prompt: PendingPrompt) {
  const { text, options } = prompt;
  const { work, conversationId, context, redact } = session;
  const safe = redact.text(text);
  const input = context.prepare({ text: safe, options, conversationId });
  const turnId = work.log.beginConversationTurn(conversationId, safe, input.references, {
    ...input.extra,
    ...session.queue.turnHistory(prompt),
  });
  return { input, turnId };
}
