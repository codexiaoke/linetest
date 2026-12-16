import type { ChatMessage, ModificationCard, ToolCallItem } from '@linetest/contracts';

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

export const DEFAULT_CONVERSATION_TITLE = '新对话';
const MAX_TOOL_TEXT_CHARS = 8_000;
const TRUNCATION_PREFIX = '[较早输出已截断]\n\n';

export function boundToolText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.length <= MAX_TOOL_TEXT_CHARS) return value;
  const tail = value.slice(-MAX_TOOL_TEXT_CHARS).replace(/^[\uDC00-\uDFFF]/u, '');
  return TRUNCATION_PREFIX + tail;
}

export function titleFromPrompt(text: string): string {
  const single = text.trim().replace(/\s+/g, ' ');
  if (!single) return DEFAULT_CONVERSATION_TITLE;
  return single.length > 28 ? single.slice(0, 28) + '…' : single;
}

function pickToolCallFields(fields: {
  name?: string | undefined;
  toolKind?: string | undefined;
  inputText?: string | undefined;
  outputText?: string | undefined;
  locations?: readonly string[] | undefined;
  completedAt?: string | undefined;
}): Partial<ToolCallItem> {
  return {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.toolKind ? { toolKind: fields.toolKind } : {}),
    ...(fields.inputText ? { inputText: fields.inputText } : {}),
    ...(fields.outputText ? { outputText: fields.outputText } : {}),
    ...(fields.locations ? { locations: [...fields.locations] } : {}),
    ...(fields.completedAt ? { completedAt: fields.completedAt } : {}),
  };
}

export function mergeToolCallItem(
  prev: ToolCallItem,
  patch: ToolCallPatch,
  now: string,
): ToolCallItem {
  const status = patch.status ?? prev.status;
  const isTerminal = status === 'completed' || status === 'failed';
  return {
    kind: 'tool_call',
    toolCallId: prev.toolCallId,
    title: patch.title?.trim() || prev.title,
    status,
    startedAt: prev.startedAt ?? now,
    ...pickToolCallFields({
      name: patch.name ?? prev.name,
      toolKind: patch.toolKind ?? prev.toolKind,
      inputText: boundToolText(patch.inputText) ?? prev.inputText,
      outputText: boundToolText(patch.outputText) ?? prev.outputText,
      locations: patch.locations?.length ? patch.locations : prev.locations,
      completedAt: isTerminal ? (prev.completedAt ?? now) : undefined,
    }),
  };
}

export function createToolCallItem(patch: ToolCallPatch, now: string): ToolCallItem {
  const status = patch.status ?? 'in_progress';
  const isTerminal = status === 'completed' || status === 'failed';
  return {
    kind: 'tool_call',
    toolCallId: patch.toolCallId,
    title: patch.title?.trim() || patch.name?.trim() || '调用工具',
    status,
    startedAt: now,
    ...pickToolCallFields({
      name: patch.name,
      toolKind: patch.toolKind,
      inputText: boundToolText(patch.inputText),
      outputText: boundToolText(patch.outputText),
      locations: patch.locations?.length ? patch.locations : undefined,
      completedAt: isTerminal ? now : undefined,
    }),
  };
}

export function settleTurnItems(
  items: ChatMessage['items'],
  status: 'completed' | 'interrupted' | 'failed',
  now: string,
): { items: ChatMessage['items']; changed: boolean } {
  let changed = false;
  const next = items.map((item) => {
    if (item.kind === 'tool_call' && (item.status === 'pending' || item.status === 'in_progress')) {
      changed = true;
      return {
        ...item,
        status: status === 'completed' ? ('completed' as const) : ('failed' as const),
        completedAt: item.completedAt ?? now,
      };
    }
    return item;
  });
  return { items: next, changed };
}

export function findToolCallMatch(
  messages: readonly ChatMessage[],
  activeTurnId: string | undefined,
  toolCallId: string,
): { message: ChatMessage; itemIndex: number; item: ToolCallItem } | undefined {
  for (let mIdx = messages.length - 1; mIdx >= 0; mIdx--) {
    const msg = messages[mIdx];
    if (!msg) continue;
    if (activeTurnId && msg.turnId && msg.turnId !== activeTurnId) break;
    if (msg.role !== 'agent') continue;
    const itemIndex = msg.items.findIndex(
      (it): it is ToolCallItem => it.kind === 'tool_call' && it.toolCallId === toolCallId,
    );
    const existing = itemIndex >= 0 ? msg.items[itemIndex] : undefined;
    if (existing?.kind === 'tool_call') return { message: msg, itemIndex, item: existing };
  }
  return undefined;
}

/**
 * 按完整 cardId 或 8 位短 ID（可带 `#` 前缀）定位指定会话中的修改卡。
 * 当 8 位短 ID 在当前会话中匹配到多张卡时直接拒绝，防止误操作到其他卡。
 */
export function resolveSessionCard(
  messages: readonly ChatMessage[],
  ref: string,
  onMissing?: (normalized: string) => void,
): { message: ChatMessage; card: ModificationCard } {
  const normalized = ref.trim().replace(/^#/, '');
  if (!normalized) throw new Error('修改卡 ID 不能为空');

  const entries: { message: ChatMessage; card: ModificationCard }[] = [];
  for (const message of messages) {
    for (const item of message.items) {
      if (item.kind === 'modification') entries.push({ message, card: item.card });
    }
  }

  if (normalized.length === 8) {
    const prefix = normalized.toLowerCase();
    const matches = entries.filter(({ card }) => card.cardId.slice(0, 8).toLowerCase() === prefix);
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

/** 内部精确寻址不能将八位完整 ID 当成另一张卡的前缀。 */
export function exactSessionCard(messages: readonly ChatMessage[], id: string) {
  for (const message of messages)
    for (const item of message.items)
      if (item.kind === 'modification' && item.card.cardId === id)
        return { message, card: item.card };
  throw new Error('修改卡不存在');
}

/** 同一条消息中的其他活动保持原样。 */
export function withSessionCard(message: ChatMessage, card: ModificationCard): ChatMessage {
  return {
    ...message,
    items: message.items.map((item) =>
      item.kind === 'modification' && item.card.cardId === card.cardId
        ? { kind: 'modification', card }
        : item,
    ),
  };
}
