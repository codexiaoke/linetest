import {
  ToolDispatcher,
  type DirectorWorkPort,
  type DirectorPromptOptions,
} from '../../runtime/index.js';
import { StreamChunkCoalescer } from '../../session/chunk-coalescer.js';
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
  redact: Redactor;
}
type ToolEvent = Extract<WorkerTurnEvent, { type: 'tool_call' }>;

/** 每轮捕获启动时的对话与路由。事件和异步工具回执绝不能查询当前选中的对话。 */
export class DirectorTurn {
  private readonly controller = new AbortController();
  // 正常回合结束只清理在途 RPC，已交给作品队列的导出仅随显式取消停止。
  private readonly exportController = new AbortController();
  private queued = 0;
  private running = false;
  private pendingSteers: string[] = [];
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
        this.receive(event);
      } catch {
        this.fail();
      }
    });
    try {
      const userMessage = await this.vision.userMessage(input.text, input.images);
      this.controller.signal.throwIfAborted();
      const result = await worker.startTurn({
        turnId,
        conversationId: this.id,
        config: this.route.main.config,
        systemPrompt: context.systemPrompt,
        tools: this.dispatcher.tools,
        transcript,
        userMessage,
        maxAutoFixRounds: 2,
      });
      this.chunks.flush();
      if (this.failure) throw this.failure;
      if (result.turnId !== turnId) throw new Error('导演回合响应不匹配');
      context.save(this.id, version, result.finalTranscript);
      this.usage(result.usage);
      if (result.stopReason === 'error') {
        this.reportUndelivered(this.drainUndelivered(result.undeliveredSteers));
        throw new Error('模型响应失败，请检查网络、模型或账号配置。');
      }
      if (result.stopReason === 'length') this.status('模型输出仍被截断，已达自动续写上限。');
      if (result.stopReason === 'aborted' || this.controller.signal.aborted) {
        this.reportUndelivered(this.drainUndelivered(result.undeliveredSteers));
        return { outcome: 'interrupted' as const, undeliveredSteers: [] };
      }
      input.commit();
      return {
        outcome: 'completed' as const,
        undeliveredSteers: this.drainUndelivered(result.undeliveredSteers),
      };
    } catch (error) {
      this.chunks.flush();
      if (this.failure) throw this.failure;
      if (this.controller.signal.aborted) {
        this.reportUndelivered(this.drainUndelivered());
        return { outcome: 'interrupted' as const, undeliveredSteers: [] };
      }
      throw error;
    } finally {
      this.chunks.dispose();
      this.running = false;
      this.onTurnStarted = undefined;
      unsubscribe();
      this.controller.abort();
      if (this.queued) this.count(0);
    }
  }

  private drainUndelivered(steers?: readonly string[]): string[] {
    const remaining = [...this.pendingSteers, ...(steers ?? [])];
    this.pendingSteers = [];
    return remaining;
  }

  private flushPendingSteers() {
    if (!this.pendingSteers.length) return;
    const queued = this.pendingSteers;
    this.pendingSteers = [];
    for (const item of queued) {
      void this.connection.worker.steerTurn(this.turnId, item).catch(() => {
        this.count(Math.max(0, this.queued - 1));
      });
    }
  }

  private recordSteer(safeText: string) {
    this.chunks.flush();
    // 持久化插话正文（仅 user 消息，不覆盖当前活跃 turnId），重开作品后完整可查。
    this.log.addToConversation(this.id, 'user', { kind: 'text', text: `[插话] ${safeText}` });
  }

  private reportUndelivered(steers?: readonly string[]) {
    if (!steers?.length) return;
    const summary = steers.map((item) => `「${item.slice(0, 80)}」`).join('、');
    this.status(`本轮已提前结束，以下插话未送达：${summary}`);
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
        this.running = true;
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
        this.count(Math.max(0, this.queued - event.count));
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
  private count(value: number) {
    this.chunks.flush();
    this.queued = value;
    this.log.setQueuedSteerCount(value, this.id);
  }
  async steer(text: string) {
    if (this.controller.signal.aborted) throw new Error('导演已停止生成');
    const safe = this.session.redact.text(text.trim());
    if (!safe) throw new Error('当前对话没有可插话的回合');
    this.count(this.queued + 1);
    if (!this.running) {
      this.pendingSteers.push(safe);
      this.recordSteer(safe);
      return;
    }
    try {
      await this.connection.worker.steerTurn(this.turnId, safe);
      this.recordSteer(safe);
    } catch (error) {
      this.count(Math.max(0, this.queued - 1));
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

export function beginInput(session: Session, text: string, options: DirectorPromptOptions) {
  const { work, conversationId, context, redact } = session;
  const safe = redact.text(text);
  const input = context.prepare({ text: safe, options, conversationId });
  const turnId = work.log.beginConversationTurn(
    conversationId,
    safe,
    input.references,
    input.extra,
  );
  return { input, turnId };
}
