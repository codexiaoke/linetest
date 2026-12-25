import { randomUUID } from 'node:crypto';
import type { PromptReference, SubagentWakeMeta } from '@linetest/contracts';
import type {
  DirectorRuntime,
  DirectorWorkPort,
  DirectorPromptOptions,
} from '../../runtime/index.js';
import { PromptQueue, type PendingPrompt } from '../../session/prompt-queue.js';
import type { BuiltinCatalog } from '../builtin-provider-catalog.js';
import { BuiltinWorkerHost, type WorkerState } from '../worker-host.js';
import { ProviderRegistry, type DirectorSettings } from './provider-registry.js';
import { createRedactor } from './redaction.js';
import { ContextManager } from './context-manager.js';
import { beginInput, DirectorTurn, type Connection, type DirectorWorker } from './director-turn.js';

export interface BuiltinDirectorOptions extends DirectorSettings {
  catalog?: BuiltinCatalog;
  createWorker?: (onStateChange: (state: WorkerState) => void) => DirectorWorker;
}
interface Active {
  cancelled: boolean;
  turn?: DirectorTurn;
  done: Promise<void>;
  finish: () => void;
}

/** 每个作品拥有一个按需启动的隔离进程；单条对话同时只允许一个活动回合。 */
export class BuiltinDirectorHost implements DirectorRuntime {
  private readonly sessions = new Map<
    string,
    { registry: ProviderRegistry; context: ContextManager; queue: PromptQueue }
  >();
  private readonly active = new Map<string, Active>();
  private readonly redact;
  private worker: DirectorWorker | undefined;
  private starting: Promise<Connection> | undefined;
  private closing?: Promise<void>;
  private onIdleReload: (() => void) | undefined;
  private readonly defaults;
  constructor(
    private readonly work: DirectorWorkPort,
    private readonly options: BuiltinDirectorOptions,
  ) {
    this.redact = createRedactor(options, (text) => work.redactExtraSecrets?.(text) ?? text);
    this.defaults = new ProviderRegistry(options, options.catalog);
  }

  private session(id: string) {
    const current = this.sessions.get(id);
    if (current) return current;
    const registry = new ProviderRegistry(this.options, this.options.catalog);
    for (const item of this.defaults.configs()) registry.configure(item.id, item.value);
    const created = {
      queue: new PromptQueue(),
      context: new ContextManager(this.work, this.redact),
      registry,
    };
    this.sessions.set(id, created);
    return created;
  }
  get promptQueue() {
    const id = this.work.getActiveConversationId();
    return id && !this.closing ? this.session(id).queue : undefined;
  }

  private selected() {
    const id = this.work.getActiveConversationId();
    return id ? this.session(id).registry : this.defaults;
  }
  private flushActiveChunks() {
    for (const active of this.active.values()) active.turn?.flushChunks();
  }
  /** 切换对话只刷新选择，不触发新连接或改变其他对话的路由。 */
  refreshConfigs() {
    this.flushActiveChunks();
    const configs = this.selected().configs();
    const raw = JSON.stringify(configs);
    if (this.redact.text(raw) !== raw) throw new Error('请从公开模型配置中移除密钥');
    this.work.log.configure(configs);
    this.work.onConfigs?.(configs);
  }
  private connect() {
    if (this.closing) throw new Error('导演已关闭');
    // 工厂也可能在握手前同步拒绝（例如安装包资源缺失），不缓存失败的连接。
    return (this.starting ??= this.start().catch((error: unknown) => {
      this.starting = undefined;
      if (!this.closing && this.work.log.state.connection.status === 'connecting') {
        this.work.log.connect({ status: 'failed', message: this.redact.error(error).message });
      }
      throw error;
    }));
  }
  private async start(): Promise<Connection> {
    this.work.log.connect({ status: 'connecting' });
    const onStateChange = (state: WorkerState) => {
      if (state !== 'failed' || this.worker !== worker || this.closing) return;
      this.flushActiveChunks();
      this.worker = undefined;
      this.starting = undefined;
      this.work.log.connect({
        status: 'failed',
        message: '导演进程意外退出，下次发送时将重新连接。',
      });
    };
    const worker =
      this.options.createWorker?.(onStateChange) ?? new BuiltinWorkerHost({ onStateChange });
    this.worker = worker;
    try {
      const { piAiVersion } = await worker.start();
      if (this.closing || worker !== this.worker) throw new Error('导演已断开');
      this.refreshConfigs();
      this.work.log.connect({ status: 'ready', agentId: 'builtin', sessionId: randomUUID() });
      return { worker, version: piAiVersion };
    } catch {
      onStateChange('failed');
      await worker.dispose();
      throw new Error('内置导演启动失败');
    }
  }
  async warmup() {
    if (this.closing) return;
    if (!this.selected().hasModels) {
      this.work.log.configure([]);
      return;
    }
    await this.connect();
    this.refreshConfigs();
  }

  async prompt(text: string, options: DirectorPromptOptions = {}, queuedId?: string) {
    if (this.closing) throw new Error('导演已关闭');
    if (!this.selected().hasModels) {
      throw new Error('尚未配置可用的导演模型，请前往「设置 → AI 导演」配置厂商与 Key');
    }
    if (!this.work.isDisclosureAccepted()) throw new Error('请先确认内置导演的数据发送说明');
    if (text.trim() === '/compact' && !this.work.getActiveConversationId())
      return this.compactSession();
    const id = this.work.getActiveConversationId() ?? this.work.log.createConversation();
    if (this.active.has(id)) throw new Error('请等待本对话的当前回合结束');
    const input = this.session(id).queue.manual(text, options, queuedId);
    return this.run(id, input);
  }
  private begin(id: string): Active {
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const active = { cancelled: false, done, finish };
    this.active.set(id, active);
    return active;
  }

  private async prepare(prompt: PendingPrompt, active: Active) {
    if (!this.work.isDisclosureAccepted()) throw new Error('请先确认内置导演的数据发送说明');
    if (prompt.prepare) await prompt.prepare();
    if (active.cancelled || this.closing) return;
    return this.connect();
  }

  private async run(id: string, prompt: PendingPrompt) {
    if (prompt.text.trim() === '/compact' && !prompt.reply) return this.compactSession(id);
    const active = this.begin(id);
    const { queue } = this.session(id);
    const { log } = this.work;
    let started = false;
    let outcome: 'completed' | 'interrupted' | 'failed' = 'failed';
    try {
      log.setConversationPrompting(id, true);
      const connection = await this.prepare(prompt, active);
      if (!connection || active.cancelled) return;
      if (this.work.getActiveConversationId() === id) this.refreshConfigs();
      const session = {
        ...this.session(id),
        work: this.work,
        conversationId: id,
        redact: this.redact,
      };
      const transcript = session.context.restore(id, connection.version);
      const { turnId, input } = beginInput(session, prompt);
      started = true;
      active.turn = new DirectorTurn(session, connection, turnId);
      outcome = await active.turn.run(input, transcript);
    } catch (error) {
      if (active.cancelled || this.closing) {
        outcome = 'interrupted';
        return;
      }
      const failure = this.redact.error(error);
      log.addToConversation(id, 'system', { kind: 'text', text: failure.message });
      throw failure;
    } finally {
      this.active.delete(id);
      active.finish();
      if (log.state.conversations.some((c) => c.id === id)) {
        if (active.cancelled) outcome = 'interrupted';
        queue.finish(
          outcome === 'completed',
          active.turn?.undeliveredSteers ?? [],
          started ? undefined : prompt,
        );
        if (started) log.finishConversationTurn(id, outcome);
        log.setConversationPrompting(id, false);
        this.next(id);
      }
      this.flushIdleReload();
    }
  }

  async steer(text: string, steerMessageId?: string) {
    const id = this.work.getActiveConversationId();
    const turn = id && this.active.get(id)?.turn;
    if (!turn || !text.trim()) throw new Error('当前对话没有可插话的回合');
    if (this.work.hasPendingBlockingClarification?.(id)) throw new Error('请直接回答当前澄清卡');
    await turn.steer(text, steerMessageId);
  }
  async cancelPrompt() {
    const id = this.work.getActiveConversationId();
    const active = id && this.active.get(id);
    if (!active) return;
    active.cancelled = true;
    await active.turn?.cancel();
  }
  async compactSession(id = this.work.getActiveConversationId()) {
    if (!id) throw new Error('尚无可压缩的对话');
    if (this.active.has(id)) throw new Error('请等待当前回合结束再压缩');
    const active = this.begin(id);
    try {
      const { worker, version } = await this.connect();
      const { context, registry } = this.session(id);
      const transcript = context.restore(id, version);
      if (!transcript.length) throw new Error('尚无可压缩的对话');
      const result = await worker.compactTurn({
        turnId: randomUUID(),
        transcript,
        contextWindow: registry.main.contextWindow,
        config: registry.main.config,
      });
      context.save(id, version, result.transcript);
      // 手动压缩后直接上报压缩后的真实估算用量，避免上下文条跳回 0% 后下轮又突增。
      this.work.log.setUsage(
        result.usage ? { ...result.usage, providerId: registry.main.providerId } : undefined,
        id,
      );
      const fallbackLabels: Record<string, string> = {
        truncated: '摘要超长截断',
        empty: '摘要返回为空',
        stream_error: '摘要请求异常',
        no_history: '无更早历史可归纳',
        no_config: '未提供摘要模型',
      };
      const detail =
        result.mode === 'fallback' && result.fallbackReason
          ? `（已降级为规则摘要：${fallbackLabels[result.fallbackReason] ?? result.fallbackReason}）`
          : '';
      this.work.log.addToConversation(id, 'system', {
        kind: 'text',
        text: `已压缩导演上下文${detail}，原聊天记录保留。`,
      });
    } catch (error) {
      this.session(id).queue.finish(false, []);
      throw error;
    } finally {
      this.active.delete(id);
      active.finish();
      this.next(id);
      this.flushIdleReload();
    }
  }
  async configure(id: string, value: string) {
    if (this.closing) throw new Error('导演已关闭');
    this.selected().configure(id, value);
    this.refreshConfigs();
  }
  respondPermission(id: string, option: string | null) {
    if (!this.work.respondPermission) throw new Error('权限请求不存在或已失效');
    this.flushActiveChunks();
    this.work.respondPermission(id, option);
  }
  respondClarification(id: string, answers: Record<string, string | string[]> | null) {
    if (!this.work.respondClarification) throw new Error('澄清请求不存在或已失效');
    this.flushActiveChunks();
    this.work.respondClarification(id, answers);
  }
  /** 卡片回复只属于接收时的对话，切换视图不会重定向排队内容。 */
  replyToUserRequest(text: string, references: PromptReference[]) {
    const id = this.work.getActiveConversationId();
    if (!id || this.closing) throw new Error('请求对话已失效');
    this.session(id).queue.reply(text, references);
    this.next(id);
  }
  /** 异步子智能体完成后按原对话 ID 自动唤醒主导演，即使视图已切到别的对话也精准归位。 */
  wakeFromSubagents(conversationId: string, text: string, meta: SubagentWakeMeta): boolean {
    if (
      this.closing ||
      !this.work.log.state.conversations.some((conv) => conv.id === conversationId)
    ) {
      return false;
    }
    if (!this.session(conversationId).queue.wake(text, meta)) return false;
    this.next(conversationId);
    return true;
  }
  private next(id: string) {
    if (this.closing || this.active.has(id)) return;
    const next = this.sessions.get(id)?.queue.next();
    if (!next) return;
    void this.run(id, next).catch(() => {
      if (!this.closing && next.reply)
        this.work.log.addToConversation(id, 'system', {
          kind: 'text',
          text: '请求卡已处理，回复导演失败。',
        });
    });
  }

  /** 取消只针对被删除的对话，等待最后的回执和历史写入后才允许删除 SQLite 行。 */
  async forgetConversation(id: string) {
    this.sessions.get(id)?.queue.dispose();
    const active = this.active.get(id);
    if (active) {
      active.cancelled = true;
      await active.turn?.cancel();
      await active.done;
    }
    this.sessions.delete(id);
  }
  /** 有活动回合时延后到全部空闲再重建宿主，避免保存路由或账号时误打断运行中的制作。 */
  deferReload(onIdle: () => void): boolean {
    if (this.closing || this.active.size === 0) return false;
    this.onIdleReload = onIdle;
    return true;
  }
  private flushIdleReload() {
    if (this.closing || this.active.size > 0 || !this.onIdleReload) return;
    const reload = this.onIdleReload;
    this.onIdleReload = undefined;
    reload();
  }
  close(failure?: Error): Promise<void> {
    return (this.closing ??= this.shutdown(failure));
  }
  private async shutdown(failure?: Error) {
    this.onIdleReload = undefined;
    for (const session of this.sessions.values()) session.queue.dispose();
    const pending = [...this.active.values()].map((active) => {
      active.cancelled = true;
      return active.turn?.cancel();
    });
    await Promise.allSettled(pending);
    await this.worker?.dispose();
    await Promise.all([...this.active.values()].map((active) => active.done));
    this.sessions.clear();
    this.work.log.configure([]);
    this.work.log.connect(
      failure
        ? { status: 'failed', message: this.redact.text(failure.message) }
        : { status: 'disconnected' },
    );
  }
}
