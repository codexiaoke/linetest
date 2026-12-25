import { existsSync } from 'node:fs';
import type { ClientConnection, SessionConfigOption } from '@agentclientprotocol/sdk';
import type {
  AcpAvailableCommand,
  AgentPermissionMode,
  PreferredAgent,
  PromptReference,
  SubagentWakeMeta,
  VideoToolName,
} from '@linetest/contracts';
import type { DirectorRuntime } from '../runtime/index.js';
import { AcpTurns } from '../session/acp-turns.js';
import type { PendingPrompt } from '../session/prompt-queue.js';
import { StreamChunkCoalescer } from '../session/chunk-coalescer.js';
import { AcpInteractions } from './acp-interactions.js';
import { createAcpClientHandlers, type AcpRouterHooks } from './acp-permission-router.js';
import { runManagedPromptTurn } from './acp-prompt-builder.js';
import {
  applySessionConfigOption,
  establishAcpSession,
  isKnownSessionConfigChoice,
  requestCodexReadOnlyMode,
} from './acp-session-connect.js';
import {
  formatAcpError,
  stripToolOutputImages,
  type AcpHostOptions,
  type AcpPromptOptions,
} from './acp-stream-utils.js';
import { teardownAcpTransport } from './acp-launch-setup.js';
import { normalizeSessionConfigs } from './agent-catalog-probe.js';
import type { launchAgent } from './agent-process.js';
import type { ToolBridgeServer } from './tool-bridge-server.js';

export type { AcpHostOptions, AcpPromptOptions };

/** 单个作品会话的生命周期。支持后台预热连接、单回合停止与会话恢复；关闭及握手失败共用回收路径。 */
export class AcpHostManager implements DirectorRuntime {
  private readonly interactions: AcpInteractions;
  private readonly chunks: StreamChunkCoalescer;
  private streamFailure?: Error;
  private readonly lifetime = new AbortController();
  /** 宿主主动释放（销毁作品或重建连接）时为 true；与智能体意外断开区分，进行中的回合按中断收尾而不报失败。 */
  private released = false;
  private bridge?: ToolBridgeServer;
  private listening?: Promise<void>;
  private child?: ReturnType<typeof launchAgent>;
  private connection?: ClientConnection;
  private sessionId?: string;
  private resolvedAgent?: PreferredAgent;
  private isCodex = false;
  private readonly files: AcpRouterHooks['files'] = new Map();
  private codexModeRequest: Promise<SessionConfigOption[]> | undefined;
  private images = false;
  private nativeSteering = false;
  private options: SessionConfigOption[] = [];
  private availableCommands: AcpAvailableCommand[] = [];
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private readonly turns: AcpTurns;
  private acceptStreamUpdates = false;
  private replayingLoad = false;
  private primedGuide = false;
  private lastInformedPermissionMode?: AgentPermissionMode;
  private readonly nativeWrites = new Map<string, string[]>();

  constructor(private readonly host: AcpHostOptions) {
    this.turns = new AcpTurns(host, this.lifetime.signal, (input) => this.run(input));
    this.interactions = new AcpInteractions(host.log);
    // 外部 ACP 一次只绑定一条对话，切换前会先关闭连接；每轮结束单独刷清缓冲。
    this.chunks = new StreamChunkCoalescer(
      (kind, text) => {
        if (!this.bridge?.steering?.writeNativeChunk(kind, text, host.redactSecrets))
          host.log.chunk(kind, text, host.redactSecrets);
      },
      () => {
        this.streamFailure = new Error('智能体回复写入失败');
        this.connection?.close(this.streamFailure);
      },
    );
  }

  private assertSession(id: string) {
    if (this.lifetime.signal.aborted || !this.sessionId || this.sessionId !== id)
      throw new Error('ACP 会话已失效');
  }

  private acpError(error: unknown, fallback: string) {
    const formatted = formatAcpError(error, fallback);
    return this.host.redactSecrets
      ? new Error(this.host.redactSecrets(formatted.message))
      : formatted;
  }

  /** Codex 的沙箱独立于修改卡审批档位。适配器会在设置回包前通知配置变化，避免递归设置。 */
  private ensureCodexReadOnly(options: SessionConfigOption[]) {
    const { connection, sessionId } = this;
    const needsSwitch = options.some((o) => o.id === 'mode' && o.currentValue !== 'read-only');
    if (!this.isCodex || !connection || !sessionId || !needsSwitch) return options;
    if (this.codexModeRequest) return this.codexModeRequest;
    this.codexModeRequest = requestCodexReadOnlyMode({
      connection,
      sessionId,
      options,
      lifetime: this.lifetime.signal,
      onWarn: (text) => {
        this.chunks.flush();
        this.host.log.add('system', { kind: 'text', text });
      },
    }).finally(() => {
      this.codexModeRequest = undefined;
    });
    return this.codexModeRequest;
  }

  private configs(options: SessionConfigOption[]) {
    this.chunks.flush();
    const cleaned = this.isCodex ? options.filter((o) => o.id !== 'mode') : options;
    this.options = cleaned;
    const normalized = normalizeSessionConfigs(this.options);
    this.host.log.configure(normalized);
    if (this.resolvedAgent && normalized.length > 0)
      this.host.onConfigs?.(this.resolvedAgent, normalized);
  }

  private stage(path: string) {
    this.host.staged(this.host.policy.stagedPath(path), this.turns.selection);
  }

  private finishNative(id: string) {
    const paths = this.nativeWrites.get(id) ?? [];
    this.nativeWrites.delete(id);
    for (const path of paths) if (existsSync(path)) this.stage(path);
  }

  private handlers() {
    return createAcpClientHandlers({
      host: this.host,
      chunks: this.chunks,
      interactions: this.interactions,
      lifetime: this.lifetime.signal,
      isCodex: () => this.isCodex,
      sessionId: () => this.sessionId,
      replayingLoad: () => this.replayingLoad,
      acceptStreamUpdates: () => this.acceptStreamUpdates,
      onSegment: (kind, id) => this.bridge?.steering?.observe(kind, id),
      redact: this.host.redactSecrets,
      files: this.files,
      reportDenial: (text) => this.bridge?.steering?.reportDenial(text),
      nativeWrites: this.nativeWrites,
      assertSession: (id) => this.assertSession(id),
      setDraftOptions: (options) => (this.options = options),
      applyConfigs: (options) => this.configs(options),
      setAvailableCommands: (commands) => (this.availableCommands = commands),
      ensureCodexReadOnly: (options) => this.ensureCodexReadOnly(options),
      stagePath: (path) => this.stage(path),
      finishNative: (id) => this.finishNative(id),
    });
  }

  private async callTool(name: VideoToolName, input: unknown, signal: AbortSignal) {
    // MCP 工具桥独立于 ACP 通知，适配器可能在 tool_call 之前直接请求制卡。
    this.chunks.flush();
    const result = await this.host.tool(name, input, signal);
    if ((name !== 'inspect_media' && name !== 'preview_canvas') || this.images) return result;
    return stripToolOutputImages(name, result);
  }

  private async connect() {
    this.host.log.connect({ status: 'connecting' });
    try {
      const { sessionId, agentId } = await establishAcpSession({
        host: this.host,
        lifetime: this.lifetime.signal,
        callTool: this.callTool.bind(this),
        turnSignal: () => this.turns.signal,
        connectStream: (stream) => this.handlers().connect(stream),
        currentDraftOptions: () => this.options,
        onResolvedAgent: (spec) => (this.resolvedAgent = spec),
        onBridgeCreated: (bridge, listening) => {
          this.bridge = bridge;
          this.listening = listening;
        },
        onProcessLaunched: (child, connection) => {
          this.child = child;
          this.connection = connection;
        },
        onLaunchSetup: (isCodex) => (this.isCodex = isCodex),
        onReplayChange: (flag) => (this.replayingLoad = flag),
        onLoadFallback: () => {
          if (this.isCodex) this.options = [];
        },
        onSessionNegotiated: ({ sessionId: id, images, primedGuide, nativeSteering }) => {
          this.sessionId = id;
          this.images = images;
          this.nativeSteering = nativeSteering;
          this.primedGuide = primedGuide;
        },
        ensureCodexReadOnly: (opts) => this.ensureCodexReadOnly(opts),
        onConfigsReady: (opts) => this.configs(opts),
        onUnexpectedClose: () => void this.close(new Error('智能体连接已断开')),
      });
      if (this.availableCommands.length > 0)
        this.host.log.setAvailableCommands(this.availableCommands);
      this.host.log.connect({ status: 'ready', sessionId, agentId });
    } catch (e) {
      const err = this.acpError(e, 'ACP 握手失败');
      await this.close(err);
      throw err;
    }
  }

  /** 后台预热会话连接，提前拉取模型与配置，与后续 prompt/configure 共享同一次握手。 */
  warmup(): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.resolve();
    return (this.starting ??= this.connect()).catch(() => {});
  }

  /** 回执在卡片落库后入队。只向本连接发送，每轮收尾时取出下一条，绝不跨会话重发。 */
  replyToUserRequest(text: string, references: PromptReference[]) {
    this.turns.reply(text, references);
  }

  /** 外接 ACP 连接只绑定当前对话；若对话未切换且连接存活则自动唤醒主导演消化子任务结果。 */
  wakeFromSubagents(conversationId: string, text: string, meta: SubagentWakeMeta): boolean {
    if (this.host.log.state.activeConversationId !== conversationId) return false;
    return this.turns.wake(text, meta);
  }

  get promptQueue() {
    return this.turns.queue;
  }

  private async ensurePromptReady() {
    await (this.starting ??= this.connect());
    if (this.codexModeRequest) await this.codexModeRequest;
    if (!this.connection || !this.sessionId) throw new Error('ACP 尚未连接');
    return {
      connection: this.connection,
      sessionId: this.sessionId,
      nativeSteering: this.nativeSteering,
    };
  }

  /** 连接就绪后再按当前作品解析引用，避免握手期间已删除的对象进入本轮消息。 */
  async prompt(text: string, options: AcpPromptOptions = {}, queuedId?: string) {
    return this.turns.prompt(text, options, queuedId);
  }

  private async run(input: PendingPrompt) {
    const { text, options } = input;
    const safeText = this.host.redactSecrets?.(text) ?? text;
    const turnAbort = this.turns.begin(input);
    let completed = false;
    await runManagedPromptTurn({
      host: this.host,
      history: this.turns.queue.turnHistory(input),
      text: safeText,
      options,
      turnAbort,
      lifetime: this.lifetime.signal,
      ensureConnected: async () => {
        if (input.prepare) await input.prepare();
        turnAbort.signal.throwIfAborted();
        return this.ensurePromptReady();
      },
      canReceiveImages: () => this.images,
      redact: this.host.redactSecrets,
      primedGuide: () => this.primedGuide,
      lastPermissionMode: () => this.lastInformedPermissionMode,
      setPermissionMode: (mode) => (this.lastInformedPermissionMode = mode),
      isReleased: () => this.released,
      recoveryNotice: () => this.bridge?.steering?.recoveryNotice(),
      onStartStream: (native) => {
        this.acceptStreamUpdates = true;
        const steering = this.turns.startStream(native, this.chunks);
        if (this.bridge) this.bridge.steering = steering;
        this.primedGuide = true;
      },
      onEndStream: async (outcome) => {
        this.chunks.flush();
        this.acceptStreamUpdates = false;
        // prompt 可能先于插话回包。只等已发出的那条，取消或断线会解除等待。
        await this.bridge?.steering?.endStream();
        this.files.clear();
        if (turnAbort.signal.aborted || this.released) outcome = 'interrupted';
        else if (this.lifetime.signal.aborted) outcome = 'failed';
        this.host.log.finishTurn(this.streamFailure ? 'failed' : outcome);
        if (this.streamFailure) throw this.streamFailure;
        completed = outcome === 'completed';
      },
      formatError: (err, fallback) => this.acpError(err, fallback),
      onCleanup: () => this.cleanupPromptTurn(completed),
    });
  }

  private cleanupPromptTurn(completed: boolean) {
    if (this.bridge) this.bridge.steering = undefined;
    try {
      if (!this.lifetime.signal.aborted) {
        for (const id of this.nativeWrites.keys()) this.finishNative(id);
      }
    } catch (error) {
      this.turns.finish(false);
      throw error;
    }
    this.turns.finish(completed);
  }

  async steer(text: string, steerMessageId?: string) {
    this.chunks.flush();
    this.turns.steer(text, this.interactions.awaitingClarification, steerMessageId);
  }

  /** 停止当前进行中的生成回合：向 ACP 发送标准 session/cancel 通知并解除挂起确认。 */
  async cancelPrompt(): Promise<void> {
    this.chunks.flush();
    if (!this.turns.cancel()) return;
    this.acceptStreamUpdates = false;
    this.interactions.close();
    if (this.connection && this.sessionId) {
      try {
        await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
      } catch {
        // 适配器已关闭或拒绝取消通知时仍需立即解除本地等待。
      }
    }
  }

  async configure(id: string, value: string) {
    this.lifetime.signal.throwIfAborted();
    const known = () => isKnownSessionConfigChoice(this.host.log.state.configOptions, id, value);
    if ((!this.connection || !this.sessionId) && (this.starting || known())) {
      await (this.starting ??= this.connect());
    }
    const option = this.options.find((o) => o.id === id);
    if (!this.connection || !this.sessionId || !option || !known()) {
      throw new Error('无效的会话配置');
    }
    const nextOptions = await applySessionConfigOption({
      connection: this.connection,
      sessionId: this.sessionId,
      option,
      value,
    });
    this.lifetime.signal.throwIfAborted();
    this.configs(await this.ensureCodexReadOnly(nextOptions));
  }

  /** 旧记录仍能展示权限卡，外接会话已不再挂起此类请求。 */
  respondPermission() {
    throw new Error('权限请求已失效');
  }

  respondClarification(id: string, answers: Record<string, string | string[]> | null) {
    this.chunks.flush();
    this.interactions.respondClarification(id, answers);
  }

  close(failure?: Error): Promise<void> {
    // 传输断开后保留原对话等待手动重连，只有显式释放运行时才销毁排队内容。
    const closing = (this.closing ??= this.shutdown(failure));
    if (!failure) this.promptQueue.dispose();
    return closing;
  }

  private async shutdown(failure?: Error) {
    this.chunks.dispose();
    if (!failure) this.released = true;
    this.acceptStreamUpdates = false;
    this.lifetime.abort();
    this.files.clear();
    try {
      this.turns.disconnect();
      this.interactions.close();
    } finally {
      const { connection, listening, child, bridge } = this;
      await teardownAcpTransport({ connection, listening, child, bridge });
      for (const id of this.nativeWrites.keys()) this.finishNative(id);
    }
    this.availableCommands = [];
    this.host.log.configure([]);
    this.host.log.setAvailableCommands([]);
    this.host.log.connect(
      failure ? { status: 'failed', message: failure.message } : { status: 'disconnected' },
    );
    this.host.log.setPrompting(false);
  }
}
