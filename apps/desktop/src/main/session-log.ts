import { randomUUID } from 'node:crypto';
import {
  ChatMessageSchema,
  type AcpSession,
  type ChatItem,
  type ChatMessage,
  type ModificationCard,
  type PlanItem,
  type ToolCallItem,
  type UserRequestCard,
} from '@linetest/contracts';
import type { WorkIndexDb } from './work-index-db.js';

/** 增量合并 ACP `tool_call` / `tool_call_update` 的输入补丁。 */
export interface ToolCallPatch {
  readonly toolCallId: string;
  readonly title?: string | undefined;
  readonly name?: string | undefined;
  readonly toolKind?: string | undefined;
  readonly status?: ToolCallItem['status'] | undefined;
  readonly inputText?: string | undefined;
  readonly outputText?: string | undefined;
  readonly locations?: readonly string[] | undefined;
}

const DEFAULT_CONVERSATION_TITLE = '新对话';
const MAX_TOOL_TEXT_CHARS = 8_000;
const TRUNCATION_PREFIX = '[较早输出已截断]\n\n';

function boundText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.length <= MAX_TOOL_TEXT_CHARS) return value;
  const tail = value.slice(-MAX_TOOL_TEXT_CHARS).replace(/^[\uDC00-\uDFFF]/u, '');
  return TRUNCATION_PREFIX + tail;
}

function titleFromPrompt(text: string): string {
  const single = text.trim().replace(/\s+/g, ' ');
  if (!single) return DEFAULT_CONVERSATION_TITLE;
  return single.length > 28 ? single.slice(0, 28) + '…' : single;
}

/** 会话管理当前作品的多条对话线程；逐消息持久化后再广播，重开作品自动恢复最近会话。 */
export class SessionLog {
  readonly state: AcpSession;
  private activeTurnId: string | undefined;

  constructor(
    private readonly db: WorkIndexDb,
    private readonly changed: () => void,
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
  }

  private refreshConversations() {
    this.state.conversations = this.db.listConversations();
  }

  private ensureConversation(titleHint?: string): string {
    if (this.state.activeConversationId) return this.state.activeConversationId;
    const id = randomUUID();
    const now = new Date().toISOString();
    const title = titleHint ? titleFromPrompt(titleHint) : DEFAULT_CONVERSATION_TITLE;
    this.db.createConversation(id, title, now);
    this.state.activeConversationId = id;
    this.refreshConversations();
    return id;
  }

  /** 保留历史对话，新建一条空白对话并切换为当前活跃会话。 */
  createConversation(): string {
    this.activeTurnId = undefined;
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.createConversation(id, DEFAULT_CONVERSATION_TITLE, now);
    this.state.activeConversationId = id;
    this.state.messages = [];
    this.refreshConversations();
    this.changed();
    return id;
  }

  /** 切换到指定历史对话，加载其消息流并更新当前活跃指针。 */
  selectConversation(conversationId: string) {
    const exists = this.db.listConversations().some((c) => c.id === conversationId);
    if (!exists) throw new Error('会话不存在');
    if (this.state.activeConversationId === conversationId) return;
    this.activeTurnId = undefined;
    this.state.activeConversationId = conversationId;
    this.state.messages = this.db.messages(conversationId);
    this.refreshConversations();
    this.changed();
  }

  /** 删除指定历史对话；若删的是当前会话则自动切到最近一条，无剩余则回到空态。 */
  deleteConversation(conversationId: string) {
    this.db.deleteConversation(conversationId);
    const remaining = this.db.listConversations();
    this.state.conversations = remaining;
    if (this.state.activeConversationId === conversationId) {
      this.activeTurnId = undefined;
      const next = remaining[0];
      if (next) {
        this.state.activeConversationId = next.id;
        this.state.messages = this.db.messages(next.id);
      } else {
        delete this.state.activeConversationId;
        this.state.messages = [];
      }
    }
    this.changed();
  }

  /** 开启新一轮对话：持久化用户消息、自动命名新对话并记录本轮 `turnId` 与起始时间戳。 */
  startTurn(
    text: string,
    references?: ChatMessage['references'],
    extra?: {
      skills?: ChatMessage['skills'];
      attachments?: ChatMessage['attachments'];
    },
  ): string {
    const turnId = randomUUID();
    const now = new Date().toISOString();
    const convId = this.ensureConversation(text);
    const current = this.state.conversations.find((c) => c.id === convId);
    this.db.updateConversation(convId, {
      ...(current && current.title === DEFAULT_CONVERSATION_TITLE
        ? { title: titleFromPrompt(text) }
        : {}),
      updatedAt: now,
    });
    this.activeTurnId = turnId;
    const message = ChatMessageSchema.parse({
      id: randomUUID(),
      role: 'user',
      ...(references?.length ? { references } : {}),
      ...(extra?.skills?.length ? { skills: extra.skills } : {}),
      ...(extra?.attachments?.length ? { attachments: extra.attachments } : {}),
      items: [{ kind: 'text', text, createdAt: now }],
      createdAt: now,
      turnId,
    });
    this.db.saveMessage(message, convId);
    this.state.messages.push(message);
    this.refreshConversations();
    this.changed();
    return turnId;
  }

  /** 结束当前对话回合：固化完成时刻与回合终态，供时间线展示“工作了 X 秒”。 */
  finishTurn(status: 'completed' | 'interrupted' | 'failed') {
    const turnId = this.activeTurnId;
    this.activeTurnId = undefined;
    if (!turnId) return;
    const now = new Date().toISOString();
    const msg =
      this.state.messages.findLast(
        (message) => message.role === 'agent' && message.turnId === turnId,
      ) ??
      // 首个回复前失败或停止时，将终态保留在本轮用户消息。
      (status !== 'completed'
        ? this.state.messages.findLast(
            (message) => message.role === 'user' && message.turnId === turnId,
          )
        : undefined);
    if (!msg) return;
    let changedItems = false;
    const items = msg.items.map((item) => {
      if (
        item.kind === 'tool_call' &&
        (item.status === 'pending' || item.status === 'in_progress')
      ) {
        changedItems = true;
        return {
          ...item,
          status: status === 'completed' ? ('completed' as const) : ('failed' as const),
          completedAt: item.completedAt ?? now,
        };
      }
      return item;
    });
    if (msg.completedAt === undefined || msg.status !== status || changedItems) {
      this.replace({ ...msg, items, completedAt: now, status });
    }
  }

  add(
    role: ChatMessage['role'],
    item: ChatItem,
    persist?: (message: ChatMessage, conversationId: string) => void,
  ) {
    const now = new Date().toISOString();
    const convId = this.ensureConversation();
    const stampedItem =
      item.kind === 'text' || item.kind === 'thought'
        ? { ...item, createdAt: item.createdAt ?? now }
        : item;
    const turnId = role === 'agent' ? this.activeTurnId : undefined;
    const message = ChatMessageSchema.parse({
      id: randomUUID(),
      role,
      items: [stampedItem],
      createdAt: now,
      ...(turnId ? { turnId, status: 'running' as const } : {}),
    });
    if (persist) {
      persist(message, convId);
    } else {
      this.db.saveMessage(message, convId);
    }
    this.db.updateConversation(convId, { updatedAt: now });
    this.state.messages.push(message);
    this.refreshConversations();
    this.changed();
    return message.id;
  }

  replace(message: ChatMessage) {
    const i = this.state.messages.findIndex((m) => m.id === message.id);
    if (i < 0) throw new Error('消息不存在');
    const parsed = ChatMessageSchema.parse(message);
    this.db.saveMessage(parsed, this.state.activeConversationId);
    this.state.messages[i] = parsed;
    this.changed();
  }

  private currentAgentMessage(): ChatMessage | undefined {
    const last = this.state.messages.at(-1);
    if (!last || last.role !== 'agent') return undefined;
    // 绝不向已终结的历史回合尾追加流式碎片，彻底隔绝跨回合/空闲横幅污染。
    if (last.status === 'completed' || last.status === 'interrupted' || last.status === 'failed') {
      return undefined;
    }
    if (this.activeTurnId && last.turnId !== this.activeTurnId) return undefined;
    return last;
  }

  /** 请求卡不挂起调用，直接追加到本轮消息，保留先前已收到的文本和工具活动。 */
  appendUserRequest(card: UserRequestCard) {
    const last = this.currentAgentMessage();
    if (last) this.replace({ ...last, items: [...last.items, card] });
    else this.add('agent', card);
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
    if (!text) return;
    const now = new Date().toISOString();
    const last = this.currentAgentMessage();
    const tail = last?.items.at(-1);
    // 合并后再脱敏，覆盖厂商将凭据拆成多个流式片段回显的情况。
    const joined = (tail?.kind === kind ? tail.text : '') + text;
    const safeText = redact ? redact(joined) : joined;
    if (last && tail?.kind === kind) {
      this.replace({
        ...last,
        items: [
          ...last.items.slice(0, -1),
          { kind, text: safeText, createdAt: tail.createdAt ?? now },
        ],
      });
      return;
    }
    if (last && this.activeTurnId && last.turnId === this.activeTurnId) {
      this.replace({
        ...last,
        items: [...last.items, { kind, text: safeText, createdAt: now }],
      });
      return;
    }
    this.add('agent', { kind, text: safeText, createdAt: now });
  }

  /** 原地创建或合并同 `toolCallId` 的工具调用状态，保留调用先后顺序。 */
  upsertToolCall(patch: ToolCallPatch) {
    const now = new Date().toISOString();
    const boundedInput = boundText(patch.inputText);
    const boundedOutput = boundText(patch.outputText);

    for (let mIdx = this.state.messages.length - 1; mIdx >= 0; mIdx--) {
      const msg = this.state.messages[mIdx];
      if (!msg) continue;
      if (this.activeTurnId && msg.turnId && msg.turnId !== this.activeTurnId) break;
      if (msg.role !== 'agent') continue;
      const itemIdx = msg.items.findIndex(
        (it): it is ToolCallItem => it.kind === 'tool_call' && it.toolCallId === patch.toolCallId,
      );
      if (itemIdx >= 0) {
        const prev = msg.items[itemIdx] as ToolCallItem;
        const nextStatus = patch.status ?? prev.status;
        const isTerminal = nextStatus === 'completed' || nextStatus === 'failed';
        const merged: ToolCallItem = {
          kind: 'tool_call',
          toolCallId: prev.toolCallId,
          title: patch.title?.trim() || prev.title,
          ...((patch.name ?? prev.name) ? { name: patch.name ?? prev.name } : {}),
          ...((patch.toolKind ?? prev.toolKind)
            ? { toolKind: patch.toolKind ?? prev.toolKind }
            : {}),
          status: nextStatus,
          ...((boundedInput ?? prev.inputText)
            ? { inputText: boundedInput ?? prev.inputText }
            : {}),
          ...((boundedOutput ?? prev.outputText)
            ? { outputText: boundedOutput ?? prev.outputText }
            : {}),
          ...((patch.locations?.length ? [...patch.locations] : prev.locations)
            ? { locations: patch.locations?.length ? [...patch.locations] : prev.locations }
            : {}),
          startedAt: prev.startedAt ?? now,
          ...(isTerminal ? { completedAt: prev.completedAt ?? now } : {}),
        };
        const items = [...msg.items];
        items[itemIdx] = merged;
        this.replace({ ...msg, items });
        return;
      }
    }

    const status = patch.status ?? 'in_progress';
    const isTerminal = status === 'completed' || status === 'failed';
    const created: ToolCallItem = {
      kind: 'tool_call',
      toolCallId: patch.toolCallId,
      title: patch.title?.trim() || patch.name?.trim() || '调用工具',
      ...(patch.name ? { name: patch.name } : {}),
      ...(patch.toolKind ? { toolKind: patch.toolKind } : {}),
      status,
      ...(boundedInput ? { inputText: boundedInput } : {}),
      ...(boundedOutput ? { outputText: boundedOutput } : {}),
      ...(patch.locations?.length ? { locations: [...patch.locations] } : {}),
      startedAt: now,
      ...(isTerminal ? { completedAt: now } : {}),
    };
    const last = this.currentAgentMessage();
    if (last && this.activeTurnId && last.turnId === this.activeTurnId) {
      this.replace({ ...last, items: [...last.items, created] });
    } else {
      this.add('agent', created);
    }
  }

  /** 原地更新当前回合的 ACP 任务计划条目。 */
  setPlan(entries: PlanItem['entries']) {
    const now = new Date().toISOString();
    const nextPlan: PlanItem = { kind: 'plan', entries: [...entries], updatedAt: now };
    const last = this.currentAgentMessage();
    if (last && this.activeTurnId && last.turnId === this.activeTurnId) {
      const idx = last.items.findIndex((it) => it.kind === 'plan');
      const items =
        idx >= 0
          ? last.items.map((it, i) => (i === idx ? nextPlan : it))
          : [...last.items, nextPlan];
      this.replace({ ...last, items });
      return;
    }
    this.add('agent', nextPlan);
  }

  /**
   * 仅更新内存中已由外层事务落盘的消息，供原子多消息持久化在广播前同步视图。
   */
  applyMessageInMemory(message: ChatMessage) {
    const i = this.state.messages.findIndex((m) => m.id === message.id);
    if (i < 0) throw new Error('消息不存在');
    this.state.messages[i] = ChatMessageSchema.parse(message);
  }

  card(id: string) {
    for (const message of this.state.messages)
      for (const item of message.items)
        if (item.kind === 'modification' && item.card.cardId === id)
          return { message, card: item.card };
    throw new Error('修改卡不存在');
  }

  /**
   * 按完整 cardId 或 8 位短 ID（可带 `#` 前缀）定位当前活跃会话中的修改卡。
   * 当 8 位短 ID 在当前会话中匹配到多张卡时直接拒绝，防止误操作到其他卡。
   */
  resolveCard(
    ref: string,
    onMissing?: (normalized: string) => void,
  ): { message: ChatMessage; card: ModificationCard } {
    const normalized = ref.trim().replace(/^#/, '');
    if (!normalized) throw new Error('修改卡 ID 不能为空');

    const entries: { message: ChatMessage; card: ModificationCard }[] = [];
    for (const message of this.state.messages) {
      for (const item of message.items) {
        if (item.kind === 'modification') entries.push({ message, card: item.card });
      }
    }

    if (normalized.length === 8) {
      const prefix = normalized.toLowerCase();
      const matches = entries.filter(
        ({ card }) => card.cardId.slice(0, 8).toLowerCase() === prefix,
      );
      if (matches.length === 1 && matches[0]) return matches[0];
      if (matches.length > 1) {
        throw new Error(`短 ID #${normalized} 匹配到多张修改卡，请提供完整 cardId`);
      }
    }

    const exact = entries.find(({ card }) => card.cardId === normalized);
    if (exact) return exact;

    onMissing?.(normalized);
    throw new Error(`修改卡不存在：${ref}`);
  }

  withCard(message: ChatMessage, card: ModificationCard): ChatMessage {
    return {
      ...message,
      items: message.items.map((item) =>
        item.kind === 'modification' && item.card.cardId === card.cardId
          ? { kind: 'modification', card }
          : item,
      ),
    };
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
    if (this.state.prompting === prompting) return;
    this.state.prompting = prompting;
    this.changed();
  }

  /** 清空当前活跃会话消息（保留其他历史会话）。 */
  clearMessages() {
    this.activeTurnId = undefined;
    const convId = this.state.activeConversationId;
    if (convId) {
      this.db.clearMessages(convId);
      this.db.updateConversation(convId, {
        title: DEFAULT_CONVERSATION_TITLE,
        updatedAt: new Date().toISOString(),
      });
    } else {
      this.db.clearMessages();
    }
    this.state.messages = [];
    this.refreshConversations();
    this.changed();
  }

  savedSession() {
    if (this.state.activeConversationId) {
      return this.db.conversationSessionMeta(this.state.activeConversationId);
    }
    return this.db.sessionMeta();
  }

  saveSession(sessionId: string, agentKey: string, agentId?: string) {
    if (this.state.activeConversationId) {
      this.db.saveConversationSessionMeta(this.state.activeConversationId, {
        sessionId,
        agentKey,
        ...(agentId ? { agentId } : {}),
      });
      this.refreshConversations();
    }
    this.db.saveSessionMeta({ sessionId, agentKey });
  }

  clearSavedSession() {
    if (this.state.activeConversationId) {
      this.db.clearConversationSessionMeta(this.state.activeConversationId);
    }
    this.db.clearSessionMeta();
  }
}
