import { randomUUID } from 'node:crypto';
import {
  AcpSessionSchema,
  type AssistantTask,
  ChatMessageSchema,
  type AcpSession,
  type ChatItem,
  type ChatMessage,
  type DirectorUsageStats,
  type ModificationCard,
  type PlanItem,
  type UserRequestCard,
} from '@linetest/contracts';
import type { WorkIndexDb } from './work-index-db.js';
import {
  DEFAULT_CONVERSATION_TITLE,
  exactSessionCard,
  withSessionCard,
  resolveSessionCard,
  type ToolCallPatch,
} from './session-log-helpers.js';
import {
  SessionMessages,
  type ActiveTurn,
  type TurnExtra,
  type TurnOutcome,
  type PersistMessage,
} from './session-messages.js';

export type { ToolCallPatch };
type ConversationStats = Pick<AcpSession, 'usage' | 'queuedSteerCount'>;

/** 会话管理当前作品的多条对话线程；逐消息持久化后再广播，重开作品自动恢复最近会话。 */
export class SessionLog {
  readonly state: AcpSession;
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly promptingConversations = new Set<string>();
  private readonly stats = new Map<string, ConversationStats>();
  private readonly messages: SessionMessages;

  constructor(
    private readonly db: WorkIndexDb,
    private readonly changed: () => void,
    private onCardAdded = changed,
  ) {
    const conversations = db.listConversations();
    const activeId = conversations[0]?.id;
    this.state = {
      messages: activeId ? db.messages(activeId) : [],
      configOptions: [],
      connection: { status: 'disconnected' },
      prompting: false,
      ...(activeId ? { activeConversationId: activeId } : {}),
      conversations,
    };
    // 制卡和撤销提案在持久化回调中可能退出试看，插入完成后只发一次作品变更通知。
    this.messages = new SessionMessages(db, this.state, this.activeTurns, (kind) =>
      kind === 'modification' ? this.onCardAdded() : changed(),
    );
  }

  /** 末尾提前展示的下轮引导尚未重发，不能当作本轮工具之后的新答复。 */
  get sentMessages(): readonly ChatMessage[] {
    const { activeConversationId, messages } = this.state;
    if (!activeConversationId) return [];
    const queued = this.activeTurns.get(activeConversationId)?.queuedSteerIds;
    return queued?.length ? messages.filter((m) => !queued.includes(m.id)) : messages;
  }

  /** 制卡与自动接受同步执行，分别落盘。仅合并这次插卡和编辑器的通知，异常时也要展示最终状态。 */
  notifyAfterProposal(
    propose: (changed: () => void) => ModificationCard,
    editorChanged: () => void,
  ) {
    const added = this.onCardAdded;
    let notify: (() => void) | undefined;
    this.onCardAdded = () => {
      notify = added;
    };
    try {
      return propose(() => {
        notify = editorChanged;
      });
    } finally {
      this.onCardAdded = added;
      notify?.();
    }
  }

  /** 同时生成时优先显示当前对话，否则保留仍在运行的后台对话标识，并同步完整运行集合。 */
  private syncPrompting() {
    const id = this.state.activeConversationId;
    this.state.prompting = !!id && this.promptingConversations.has(id);
    const runningIds = [...this.promptingConversations];
    const running = this.state.prompting ? id : runningIds[0];
    if (running) this.state.runningConversationId = running;
    else delete this.state.runningConversationId;
    if (runningIds.length) this.state.runningConversationIds = runningIds;
    else delete this.state.runningConversationIds;
  }

  private activate(id: string | undefined, conversations = this.db.listConversations()) {
    const messages = id ? this.db.messages(id) : [];
    const stats = id ? this.stats.get(id) : undefined;
    this.state.usage = stats?.usage;
    this.state.queuedSteerCount = stats?.queuedSteerCount;
    if (id) this.state.activeConversationId = id;
    else delete this.state.activeConversationId;
    this.state.messages = messages;
    this.state.conversations = conversations;
    this.syncPrompting();
  }

  private newConversation(prompting = false) {
    const id = randomUUID();
    this.db.createConversation(id, DEFAULT_CONVERSATION_TITLE, new Date().toISOString());
    if (prompting) this.promptingConversations.add(id);
    this.activate(id);
    return id;
  }

  private ensureConversation() {
    // 旧 ACP 入口先握手再创建首条消息，握手失败时不提前插入空对话。
    return this.state.activeConversationId ?? this.newConversation(this.state.prompting);
  }

  /** 读取指定对话当前正在生成的回合 ID，用于将委派子智能体绑定到发起回合。 */
  activeTurnId(conversationId = this.state.activeConversationId) {
    return conversationId ? this.activeTurns.get(conversationId)?.turnId : undefined;
  }

  /** 子智能体任务随所属对话落盘并刷新会话时间戳，不覆盖对话标题或切断主回合。 */
  recordAssistantTask(conversationId: string, task: AssistantTask) {
    if (!this.state.conversations.some((c) => c.id === conversationId))
      throw new Error('会话不存在');
    this.db.transaction(() => {
      this.db.assistants.add(conversationId, task);
      this.db.updateConversation(conversationId, { updatedAt: new Date().toISOString() });
    });
    this.state.conversations = this.db.listConversations();
  }

  /** 新建空白对话只切换视图，原对话的回合继续有效。 */
  createConversation(): string {
    const id = this.newConversation();
    this.changed();
    return id;
  }

  /** 切回时从 SQLite 加载后台写入的消息，保留其他对话的回合。 */
  selectConversation(conversationId: string) {
    const conversations = this.db.listConversations();
    if (!conversations.some((c) => c.id === conversationId)) throw new Error('会话不存在');
    if (this.state.activeConversationId === conversationId) return;
    this.activate(conversationId, conversations);
    this.changed();
  }

  private clearConversationState(id: string) {
    this.stats.delete(id);
    this.activeTurns.delete(id);
    this.promptingConversations.delete(id);
  }

  /** 删除当前会话后切到最近一条，删除后台会话不重载前台消息。 */
  deleteConversation(conversationId: string) {
    this.db.deleteConversation(conversationId);
    this.clearConversationState(conversationId);
    this.state.conversations = this.db.listConversations();
    if (this.state.activeConversationId === conversationId)
      this.activate(this.state.conversations[0]?.id, this.state.conversations);
    else this.syncPrompting();
    this.changed();
  }

  startTurn(text: string, references?: ChatMessage['references'], extra?: TurnExtra): string {
    return this.beginConversationTurn(this.ensureConversation(), text, references, extra);
  }

  /** 回合 ID 归属于发起对话，此后写入无需依赖当前视图。 */
  beginConversationTurn(
    conversationId: string,
    text: string,
    references?: ChatMessage['references'],
    extra?: TurnExtra,
  ): string {
    return this.messages.begin(conversationId, text, references, extra);
  }

  finishTurn(status: TurnOutcome) {
    const id = this.state.activeConversationId;
    if (id) this.finishConversationTurn(id, status);
  }

  /** 仅结算指定对话的活动回合，无回合时忽略迟到的结束通知。 */
  finishConversationTurn(conversationId: string, status: TurnOutcome) {
    this.messages.finish(conversationId, status);
  }

  add(role: ChatMessage['role'], item: ChatItem, persist?: PersistMessage) {
    return this.addToConversation(this.ensureConversation(), role, item, persist);
  }

  /** 持久化回调也收到目标对话 ID，方便外层事务同时提交关联记录。 */
  addToConversation(
    conversationId: string,
    role: ChatMessage['role'],
    item: ChatItem,
    persist?: PersistMessage,
  ) {
    return this.messages.add(conversationId, role, item, persist);
  }

  /** 外接导演绑定当前对话，内置导演必须传入发起对话，避免迟到的确认写入另一对话。 */
  recordSteer(text: string, originalId?: string, id = this.ensureConversation()) {
    return this.messages.steer(id, text, originalId);
  }

  replace(message: ChatMessage) {
    const id = this.state.activeConversationId;
    if (!id) throw new Error('消息不存在');
    this.messages.replace(id, message);
  }

  appendUserRequest(card: UserRequestCard) {
    this.appendConversationUserRequest(this.ensureConversation(), card);
  }

  /** 请求卡只追加到发起对话，其他对话不展示或答复这张卡。 */
  appendConversationUserRequest(conversationId: string, card: UserRequestCard) {
    this.messages.appendUserRequest(conversationId, card);
  }

  /** 仅允许处理当前作品、当前对话中的请求，异步选择完成后也须重新定位最新消息。 */
  userRequest(requestId: string) {
    for (const message of this.state.messages) {
      if (message.role !== 'agent') continue;
      for (const item of message.items)
        if (item.kind === 'user_request' && item.requestId === requestId)
          return { message, card: item };
    }
    throw new Error('请求卡不存在或已失效');
  }

  chunk(kind: 'text' | 'thought', text: string, redact?: (value: string) => string) {
    if (text) this.appendChunk(this.ensureConversation(), kind, text, redact);
  }

  /** 只合并同一对话的相邻片段，合并后再执行脱敏。 */
  appendChunk(
    conversationId: string,
    kind: 'text' | 'thought',
    text: string,
    redact?: (value: string) => string,
  ) {
    this.messages.chunk(conversationId, kind, text, redact);
  }

  upsertToolCall(patch: ToolCallPatch) {
    this.upsertConversationToolCall(this.ensureConversation(), patch);
  }

  /** 异步工具回包必须携带发起对话的 ID。 */
  upsertConversationToolCall(conversationId: string, patch: ToolCallPatch) {
    this.messages.upsertToolCall(conversationId, patch);
  }

  setPlan(entries: PlanItem['entries']) {
    this.setConversationPlan(this.ensureConversation(), entries);
  }

  /** 计划随原对话的回合更新，切换视图不会新建计划。 */
  setConversationPlan(conversationId: string, entries: PlanItem['entries']) {
    this.messages.setPlan(conversationId, entries);
  }

  /** 仅更新内存中已由外层事务落盘的消息，供原子多消息持久化在广播前同步视图。 */
  applyMessageInMemory(message: ChatMessage) {
    const i = this.state.messages.findIndex((m) => m.id === message.id);
    if (i < 0) throw new Error('消息不存在');
    this.state.messages[i] = ChatMessageSchema.parse(message);
  }

  card(id: string) {
    return exactSessionCard(this.state.messages, id);
  }

  /** 仅供输入纠错。无匹配、短号歧义或日志不可读时保留原参数，由正式操作报错。 */
  findConversationCard(id: string, ref: string) {
    try {
      const messages =
        id === this.state.activeConversationId ? this.state.messages : this.db.messages(id);
      return resolveSessionCard(messages, ref).card;
    } catch {
      return undefined;
    }
  }

  resolveCard(
    ref: string,
    onMissing?: (normalized: string) => void,
  ): { message: ChatMessage; card: ModificationCard } {
    return resolveSessionCard(this.state.messages, ref, onMissing);
  }

  withCard(message: ChatMessage, card: ModificationCard): ChatMessage {
    return withSessionCard(message, card);
  }

  connect(connection: AcpSession['connection']) {
    this.state.connection = connection;
    this.changed();
  }

  configure(options: AcpSession['configOptions']) {
    this.state.configOptions = options;
    this.changed();
  }

  setAvailableCommands(commands: AcpSession['availableCommands']) {
    this.state.availableCommands = commands && commands.length > 0 ? commands : undefined;
    this.changed();
  }

  setPrompting(prompting: boolean) {
    const id = this.state.activeConversationId;
    if (id) return this.setConversationPrompting(id, prompting);
    if (this.state.prompting === prompting) return;
    this.state.prompting = prompting;
    this.changed();
  }

  /** 握手与生成可能先后发生，独立于消息回合维护运行状态。 */
  setConversationPrompting(conversationId: string, prompting: boolean) {
    if (this.promptingConversations.has(conversationId) === prompting) return;
    if (!this.state.conversations.some((c) => c.id === conversationId))
      throw new Error('会话不存在');
    if (prompting) this.promptingConversations.add(conversationId);
    else this.promptingConversations.delete(conversationId);
    this.syncPrompting();
    this.changed();
  }

  private updateStats(id: string | undefined, patch: ConversationStats) {
    if (id !== undefined) {
      if (!this.state.conversations.some((c) => c.id === id)) throw new Error('会话不存在');
      this.stats.set(id, { ...this.stats.get(id), ...patch });
    }
    if (id !== this.state.activeConversationId) return;
    Object.assign(this.state, patch);
    this.changed();
  }

  /** 用量只保存在会话内存中，后台上报时传入发起对话的 ID。 */
  setUsage(usage: DirectorUsageStats | undefined, id = this.state.activeConversationId) {
    this.updateStats(id, { usage: AcpSessionSchema.shape.usage.parse(usage) });
  }

  /** 仅展示等待发送的补充指令数量，正文不进入快照。计数减少说明有插话已送达，之后的回复另起一段。 */
  setQueuedSteerCount(count: number, id = this.state.activeConversationId) {
    if (id && count < (this.stats.get(id)?.queuedSteerCount ?? 0))
      this.messages.markSteerDelivered(id);
    this.updateStats(id, {
      queuedSteerCount: AcpSessionSchema.shape.queuedSteerCount.parse(count),
    });
  }

  /** 清空当前对话不影响其他对话的生成状态。 */
  clearMessages() {
    const id = this.state.activeConversationId;
    this.db.clearMessages(id);
    if (id) {
      this.clearConversationState(id);
      this.db.updateConversation(id, {
        title: DEFAULT_CONVERSATION_TITLE,
        updatedAt: new Date().toISOString(),
      });
    }
    this.activate(id);
    this.changed();
  }

  savedSession() {
    return this.state.activeConversationId
      ? this.db.conversationSessionMeta(this.state.activeConversationId)
      : this.db.sessionMeta();
  }

  saveSession(sessionId: string, agentKey: string, agentId?: string) {
    if (this.state.activeConversationId) {
      this.db.saveConversationSessionMeta(this.state.activeConversationId, {
        sessionId,
        agentKey,
        ...(agentId ? { agentId } : {}),
      });
      this.state.conversations = this.db.listConversations();
    }
    this.db.saveSessionMeta({ sessionId, agentKey });
  }

  clearSavedSession() {
    if (this.state.activeConversationId)
      this.db.clearConversationSessionMeta(this.state.activeConversationId);
    this.db.clearSessionMeta();
  }
}
