import type { ReviewView } from '../../review/review-labels';
import type {
  ChatMessageView,
  TimelineBlock,
  ToolCallView,
  ToolWorkEntry,
} from '../timeline-types';
import { formatToolCallDisplay } from '../tool-call-format';

const messages = new WeakMap<ChatMessageView, TimelineBlock>();
const tools = new WeakMap<ToolCallView, { view: ReviewView; entry: ToolWorkEntry }>();

/** 用户和系统行只取决于不可变消息本身。 */
export function messageBlock(msg: ChatMessageView): TimelineBlock | undefined {
  const cached = messages.get(msg);
  if (cached) return cached;
  const text = msg.items
    .flatMap((it) => (it.kind === 'text' ? [it.text] : []))
    .join('\n')
    .trim();
  if (msg.role !== 'user' && !text) return;
  const base = { id: msg.id, text, createdAt: msg.createdAt };
  if (msg.role === 'user' && msg.subagentWake) {
    const block: TimelineBlock = {
      id: msg.id,
      kind: 'subagent_wake',
      taskIds: msg.subagentWake.taskIds,
      summary: msg.subagentWake.summary ?? '子智能体已完成',
      createdAt: msg.createdAt,
    };
    messages.set(msg, block);
    return block;
  }
  const block: TimelineBlock =
    msg.role === 'user'
      ? {
          ...base,
          kind: 'user',
          ...(msg.references && { references: msg.references }),
          ...(msg.skills && { skills: msg.skills }),
          ...(msg.attachments && { attachments: msg.attachments }),
        }
      : { ...base, kind: 'system' };
  messages.set(msg, block);
  return block;
}

/** 活跃回合内的已结束工具也可复用。授权提示、消息归属与作品投影变化时必须重新构造。 */
export function toToolWorkEntry(
  { msgId, msgTime }: { msgId: string; msgTime?: string },
  item: ToolCallView,
  pendingCalls: ReadonlySet<string>,
  view: ReviewView,
): ToolWorkEntry {
  const awaitingPermission = pendingCalls.has(item.toolCallId);
  const createdAt = item.completedAt ?? item.startedAt ?? msgTime;
  const id = `${msgId}:${item.toolCallId}`;
  const cached = tools.get(item);
  if (
    cached &&
    cached.view === view &&
    cached.entry.id === id &&
    cached.entry.createdAt === createdAt &&
    cached.entry.awaitingPermission === awaitingPermission
  ) {
    return cached.entry;
  }
  const display = formatToolCallDisplay(item, view);
  // 直接为新建的展示对象补齐行字段。展开 display 会提前读取两个 JSON getter。
  const entry: ToolWorkEntry = Object.assign(display, {
    id,
    kind: 'tool_call' as const,
    tool: item,
    awaitingPermission,
    label: awaitingPermission ? '等你确认' : display.label,
    failed: item.status === 'failed',
    active: item.status === 'pending' || item.status === 'in_progress',
    createdAt,
  });
  if (!entry.active) tools.set(item, { view, entry });
  return entry;
}
