import { randomUUID } from 'node:crypto';
import {
  ChatMessageSchema,
  type AcpSession,
  type ChatItem,
  type ChatMessage,
  type PlanItem,
  type UserRequestCard,
} from '@linetest/contracts';
import type { WorkIndexDb } from './work-index-db.js';
import {
  DEFAULT_CONVERSATION_TITLE,
  createToolCallItem,
  findToolCallMatch,
  mergeToolCallItem,
  settleTurnItems,
  titleFromPrompt,
  type ToolCallPatch,
} from './session-log-helpers.js';

/** 队列仅在本轮有效，ID 用于定位原消息，不作为聊天内容持久化。 */
export type TurnExtra = Pick<ChatMessage, 'skills' | 'attachments'> & {
  steerMessageId?: string | undefined;
  queuedSteerIds?: readonly string[];
};
/** 记录本轮后方提前展示的引导，实时插话仍按本轮的送达状态处理。 */
export interface ActiveTurn {
  turnId: string;
  queuedSteerIds: readonly string[];
}
/** 已结束的回合不再接受流式追加。 */
export type TurnOutcome = 'completed' | 'interrupted' | 'failed';
/** 交由外部制卡事务保存时，消息和关联记录必须归属同一对话。 */
export type PersistMessage = (message: ChatMessage, conversationId: string) => void;

/** 写入始终显式绑定对话。只有当前对话拥有内存消息列表，后台只读写 SQLite。 */
export class SessionMessages {
  /** 插话已送达、导演尚未写出新消息的对话。此后的文字是对插话的回应，不能接回插话前的段落。 */
  private readonly steerDelivered = new Set<string>();

  constructor(
    private readonly db: WorkIndexDb,
    private readonly state: AcpSession,
    private readonly activeTurns: Map<string, ActiveTurn>,
    private readonly changed: (addedKind?: ChatItem['kind']) => void,
  ) {}

  private messages(id: string) {
    return id === this.state.activeConversationId ? this.state.messages : this.db.messages(id);
  }

  /** 删掉的对话不能被迟到的回包重新写出孤立消息。仅首轮正文可以替换默认标题。 */
  private conversationTitle(id: string, message: ChatMessage) {
    const current = this.state.conversations.find((c) => c.id === id);
    if (!current) throw new Error('会话不存在');
    const first = message.items[0];
    if (
      current.title === DEFAULT_CONVERSATION_TITLE &&
      message.role === 'user' &&
      message.turnId &&
      first?.kind === 'text'
    )
      return titleFromPrompt(first.text);
    return current.title;
  }

  /** 制卡回调自行管理原子事务。普通回合在同一事务内关联原消息并调整顺序，提交后才同步视图。 */
  private insert(id: string, message: ChatMessage, persist?: PersistMessage, extra?: TurnExtra) {
    const title = this.conversationTitle(id, message);
    const newTurn = message.role === 'user' ? message.turnId : undefined;
    const updatedAt = new Date().toISOString();
    const queued = (newTurn ? extra : this.activeTurns.get(id))?.queuedSteerIds ?? [];
    // 旧回复（包括引导后的工具、尾句）留在本轮前面；仍在队列中的引导始终排在本轮回复之后。
    const tail = extra?.steerMessageId === message.id ? [message.id, ...queued] : queued;
    if (persist) {
      persist(message, id);
      if (tail.length) this.db.transaction(() => this.db.moveMessagesToEnd(id, tail));
      this.db.updateConversation(id, { updatedAt });
    } else {
      this.db.transaction(() => {
        this.db.saveMessage(message, id);
        this.db.moveMessagesToEnd(id, tail);
        this.db.updateConversation(id, { title, updatedAt });
      });
    }
    if (newTurn) this.activeTurns.set(id, { turnId: newTurn, queuedSteerIds: queued });
    if (newTurn || message.role === 'agent') this.steerDelivered.delete(id);
    if (id === this.state.activeConversationId) {
      if (tail.length) this.state.messages = this.db.messages(id);
      else this.state.messages.push(message);
    }
    this.state.conversations = this.db.listConversations();
    this.changed(message.items[0]?.kind);
    return message.id;
  }

  /** 前台替换须命中当前视图，后台只替换从目标对话中读出的消息。 */
  replace(id: string, message: ChatMessage) {
    const parsed = ChatMessageSchema.parse(message);
    if (id === this.state.activeConversationId) {
      const index = this.state.messages.findIndex((m) => m.id === message.id);
      if (index < 0) throw new Error('消息不存在');
      this.db.saveMessage(parsed, id);
      this.state.messages[index] = parsed;
    } else {
      this.db.transaction(() => {
        this.db.saveMessage(parsed, id);
        this.db.updateConversation(id, { updatedAt: new Date().toISOString() });
      });
      this.state.conversations = this.db.listConversations();
    }
    this.changed();
  }

  /** 落盘成功后才登记回合，引用和附件仍只保存历史消息所需字段。 */
  begin(id: string, text: string, references?: ChatMessage['references'], extra?: TurnExtra) {
    const turnId = randomUUID();
    // 只认目标对话尚未关联回合的用户消息。清空后仍可把队列里的正文作为普通输入发送。
    const original =
      extra?.steerMessageId &&
      this.messages(id).find(
        (m) => m.id === extra.steerMessageId && m.role === 'user' && !m.turnId,
      );
    const now = new Date().toISOString();
    this.insert(
      id,
      original
        ? // 界面以这条消息的时间为回合计时起点，等待上一轮的时间不能算进本轮耗时。原话时间留在正文项上。
          { ...original, turnId, createdAt: now }
        : ChatMessageSchema.parse({
            id: randomUUID(),
            role: 'user',
            ...(references?.length ? { references } : {}),
            ...(extra?.skills?.length ? { skills: extra.skills } : {}),
            ...(extra?.attachments?.length ? { attachments: extra.attachments } : {}),
            items: [{ kind: 'text', text, createdAt: now }],
            createdAt: now,
            turnId,
          }),
      undefined,
      extra,
    );
    return turnId;
  }

  /** 首个回复前失败或停止时，将终态保留在本轮用户消息。 */
  finish(id: string, status: TurnOutcome) {
    const turnId = this.activeTurns.get(id)?.turnId;
    if (!turnId) return;
    const messages = this.messages(id);
    const msg =
      messages.findLast((m) => m.role === 'agent' && m.turnId === turnId) ??
      (status !== 'completed'
        ? messages.findLast((m) => m.role === 'user' && m.turnId === turnId)
        : undefined);
    this.activeTurns.delete(id);
    if (!msg) return;
    const now = new Date().toISOString();
    const { items, changed } = settleTurnItems(msg.items, status, now);
    if (msg.completedAt === undefined || msg.status !== status || changed)
      this.replace(id, { ...msg, items, completedAt: now, status });
  }

  /** 仅导演回复归入正在生成的回合，系统消息保持独立。 */
  add(id: string, role: ChatMessage['role'], item: ChatItem, persist?: PersistMessage) {
    const now = new Date().toISOString();
    const stampedItem =
      item.kind === 'text' || item.kind === 'thought'
        ? { ...item, createdAt: item.createdAt ?? now }
        : item;
    const turnId = role === 'agent' ? this.activeTurns.get(id)?.turnId : undefined;
    return this.insert(
      id,
      ChatMessageSchema.parse({
        id: randomUUID(),
        role,
        items: [stampedItem],
        createdAt: now,
        ...(turnId ? { turnId, status: 'running' } : {}),
      }),
      persist,
    );
  }

  markSteerDelivered(id: string) {
    this.steerDelivered.add(id);
  }

  /** 插话不带回合 ID。送达前导演仍在写原来那段，跳过末尾的插话才能接上，避免一句话被切成两段。 */
  private messageBeforeSteers(id: string, kind: 'text' | 'thought') {
    const turnId = this.activeTurns.get(id)?.turnId;
    if (!turnId || this.steerDelivered.has(id)) return undefined;
    const previous = this.messages(id).findLast((m) => m.role !== 'user' || m.turnId);
    return previous?.turnId === turnId && previous.items.at(-1)?.kind === kind
      ? this.runningAgentMessage(id, previous)
      : undefined;
  }

  private currentAgentMessage(id: string) {
    // 后续回合的引导只是提前显示，不应隔开本轮工具、思考与正文。新到的本轮插话仍由送达状态判断。
    const queued = this.activeTurns.get(id)?.queuedSteerIds;
    const last =
      id === this.state.activeConversationId
        ? this.state.messages.findLast((m) => !queued?.includes(m.id))
        : this.db.lastMessage(id, queued);
    return this.runningAgentMessage(id, last);
  }

  private runningAgentMessage(id: string, last: ChatMessage | undefined) {
    if (last?.role !== 'agent') return undefined;
    // 绝不向已终结的历史回合尾追加流式碎片。
    if (last.status && last.status !== 'running') return undefined;
    const turnId = this.activeTurns.get(id)?.turnId;
    if (turnId && last.turnId !== turnId) return undefined;
    return last;
  }

  appendUserRequest(id: string, card: UserRequestCard) {
    const last = this.currentAgentMessage(id);
    if (last) this.replace(id, { ...last, items: [...last.items, card] });
    else this.add(id, 'agent', card);
  }

  chunk(id: string, kind: 'text' | 'thought', text: string, redact?: (value: string) => string) {
    if (!text) return;
    const last = this.currentAgentMessage(id) ?? this.messageBeforeSteers(id, kind);
    const lastItem = last?.items.at(-1);
    const tail = lastItem?.kind === kind ? lastItem : undefined;
    // 合并后再脱敏，覆盖厂商将凭据拆成多个流式片段回显的情况。
    const joined = (tail?.text ?? '') + text;
    const createdAt = tail?.createdAt ?? new Date().toISOString();
    const item = { kind, text: redact ? redact(joined) : joined, createdAt };
    if (last && (tail || this.activeTurns.has(id))) {
      const items = tail ? last.items.slice(0, -1) : last.items;
      this.replace(id, { ...last, items: [...items, item] });
    } else this.add(id, 'agent', item);
  }

  /** 工具 ID 仅在目标对话的回合内匹配，两个对话可以复用相同的调用 ID。 */
  upsertToolCall(id: string, patch: ToolCallPatch) {
    const now = new Date().toISOString();
    const turnId = this.activeTurns.get(id)?.turnId;
    const match = findToolCallMatch(this.messages(id), turnId, patch.toolCallId);
    if (match) {
      const items = [...match.message.items];
      items[match.itemIndex] = mergeToolCallItem(match.item, patch, now);
      this.replace(id, { ...match.message, items });
      return;
    }
    const created = createToolCallItem(patch, now);
    const last = this.currentAgentMessage(id);
    if (last && turnId) this.replace(id, { ...last, items: [...last.items, created] });
    else this.add(id, 'agent', created);
  }

  /** 更新当前回合的同一份计划，保留先前到达的工具调用和文字。 */
  setPlan(id: string, entries: PlanItem['entries']) {
    const nextPlan: PlanItem = { kind: 'plan', entries, updatedAt: new Date().toISOString() };
    const last = this.currentAgentMessage(id);
    if (last && this.activeTurns.has(id)) {
      const items = [...last.items];
      const index = items.findIndex((it) => it.kind === 'plan');
      items[index < 0 ? items.length : index] = nextPlan;
      this.replace(id, { ...last, items });
    } else this.add(id, 'agent', nextPlan);
  }
}
