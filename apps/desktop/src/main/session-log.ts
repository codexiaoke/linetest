import { randomUUID } from 'node:crypto';
import {
  ChatMessageSchema,
  type AcpSession,
  type ChatItem,
  type ChatMessage,
  type ModificationCard,
} from '@linetest/contracts';
import type { WorkIndexDb } from './work-index-db.js';

/** 会话只持有本次连接状态；逐消息持久化后再广播，重开作品从原顺序恢复。 */
export class SessionLog {
  readonly state: AcpSession;
  constructor(
    private readonly db: WorkIndexDb,
    private readonly changed: () => void,
  ) {
    this.state = {
      messages: db.messages(),
      configOptions: [],
      connection: { status: 'disconnected' },
      prompting: false,
    };
  }
  add(
    role: ChatMessage['role'],
    item: ChatItem,
    persist = (message: ChatMessage) => this.db.saveMessage(message),
  ) {
    const message = ChatMessageSchema.parse({ id: randomUUID(), role, items: [item] });
    persist(message);
    this.state.messages.push(message);
    this.changed();
    return message.id;
  }
  replace(message: ChatMessage) {
    const i = this.state.messages.findIndex((m) => m.id === message.id);
    if (i < 0) throw new Error('消息不存在');
    this.db.saveMessage(message);
    this.state.messages[i] = message;
    this.changed();
  }
  chunk(kind: 'text' | 'thought', text: string) {
    const last = this.state.messages.at(-1);
    const tail = last?.items.at(-1);
    if (last && last.role === 'agent' && tail?.kind === kind) {
      this.replace({
        ...last,
        items: [...last.items.slice(0, -1), { kind, text: tail.text + text }],
      });
    } else this.add('agent', { kind, text });
  }
  card(id: string) {
    for (const message of this.state.messages)
      for (const item of message.items)
        if (item.kind === 'modification' && item.card.cardId === id)
          return { message, card: item.card };
    throw new Error('修改卡不存在');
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
  setPrompting(prompting: boolean) {
    if (this.state.prompting === prompting) return;
    this.state.prompting = prompting;
    this.changed();
  }
  clearMessages() {
    this.db.clearMessages();
    this.state.messages = [];
    this.changed();
  }
  savedSession() {
    return this.db.sessionMeta();
  }
  saveSession(sessionId: string, agentKey: string) {
    this.db.saveSessionMeta({ sessionId, agentKey });
  }
  clearSavedSession() {
    this.db.clearSessionMeta();
  }
}
