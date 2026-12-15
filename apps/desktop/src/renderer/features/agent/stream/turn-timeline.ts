import type { ReviewView } from '../review/review-labels';
import {
  computeElapsedMs,
  isInternalNoiseTool,
  singleLinePreview,
  stripDirectorDirectives,
  type ChatItemViewData,
  type ChatMessageView,
  type InteractiveCardView,
  type TimelineBlock,
  type ToolCallView,
  type ToolWorkEntry,
  type WorkLogEntry,
} from './timeline-types';
import { formatToolCallDisplay } from './tool-call-format';
import { buildWorkSections, summarizeWorkEntries } from './tool-group-summary';

export * from './timeline-types';
export { formatToolCallDisplay } from './tool-call-format';
export {
  buildWorkSections,
  summarizeToolGroup,
  summarizeToolGroupPresentation,
  summarizeWorkEntries,
} from './tool-group-summary';
export {
  buildTurnCardSections,
  groupPlans,
  supersededChains,
  type TurnCardSection,
} from './turn-card-sections';

interface FlatItem {
  readonly msgId: string;
  readonly index: number;
  readonly item: ChatItemViewData;
  readonly msgTime?: string;
}

function collectPendingPermissionCall(item: ChatItemViewData, pendingCalls: Set<string>): void {
  if (item.kind === 'permission' && item.response.status === 'pending' && item.toolCallId) {
    pendingCalls.add(item.toolCallId);
  }
}

function flattenAgentMessages(group: readonly ChatMessageView[]) {
  const flatItems: FlatItem[] = [];
  const pendingCalls = new Set<string>();
  for (const msg of group) {
    msg.items.forEach((rawItem, index) => {
      collectPendingPermissionCall(rawItem, pendingCalls);
      // 先过滤再定位最终回复，避免末尾的自审或指令把正文挤入工作日志。
      if (rawItem.kind === 'tool_call' && isInternalNoiseTool(rawItem)) return;
      let item = rawItem;
      if (item.kind === 'text' || item.kind === 'thought') {
        const text = stripDirectorDirectives(item.text);
        if (!text.trim()) return;
        item = { ...item, text };
      }
      flatItems.push({
        msgId: msg.id,
        index,
        item,
        ...(msg.createdAt ? { msgTime: msg.createdAt } : {}),
      });
    });
  }
  return { flatItems, pendingCalls };
}

function resolveTerminalTextIndex(flatItems: readonly FlatItem[], active: boolean): number {
  const lastTool = flatItems.reduce(
    (acc, e, i) => (e.item.kind === 'tool_call' || e.item.kind === 'plan' ? i : acc),
    -1,
  );
  const lastText = flatItems.reduce(
    (acc, e, i) => (e.item.kind === 'text' && e.item.text.trim() ? i : acc),
    -1,
  );
  return active && lastTool > lastText ? -1 : lastText;
}

function toToolWorkEntry(
  entry: FlatItem,
  item: ToolCallView,
  pendingCalls: ReadonlySet<string>,
  view: ReviewView,
): ToolWorkEntry {
  const display = formatToolCallDisplay(item, view);
  const awaitingPermission = pendingCalls.has(item.toolCallId);
  return {
    id: `${entry.msgId}:${item.toolCallId}`,
    kind: 'tool_call',
    tool: item,
    toolKey: display.toolKey,
    awaitingPermission,
    label: awaitingPermission ? '等你确认' : display.label,
    ...(display.targetName ? { targetName: display.targetName } : {}),
    icon: display.icon,
    displayInput: display.displayInput,
    displayOutput: display.displayOutput,
    failed: item.status === 'failed',
    active: item.status === 'pending' || item.status === 'in_progress',
    createdAt: item.completedAt ?? item.startedAt ?? entry.msgTime,
  };
}

function collectTurnContent(
  flatItems: readonly FlatItem[],
  pendingCalls: ReadonlySet<string>,
  terminalTextIndex: number,
  view: ReviewView,
) {
  const workEntries: WorkLogEntry[] = [];
  const cards: InteractiveCardView[] = [];
  let finalText = '';
  const pushNote = (
    kind: 'thought' | 'commentary',
    id: string,
    text: string,
    createdAt?: string,
  ) => {
    if (!text.trim()) return;
    workEntries.push({
      id,
      kind,
      text,
      preview: singleLinePreview(text, kind === 'thought' ? '思考过程' : '过程说明'),
      createdAt,
    });
  };
  flatItems.forEach((entry, i) => {
    const { msgId, index, item, msgTime } = entry;
    const id = `${msgId}:${index}`;
    if (item.kind === 'thought')
      return pushNote('thought', id, item.text, item.createdAt ?? msgTime);
    if (item.kind === 'tool_call') {
      workEntries.push(toToolWorkEntry(entry, item, pendingCalls, view));
      return;
    }
    if (item.kind === 'plan') {
      if (item.entries.length > 0) {
        workEntries.push({ id, kind: 'plan', plan: item, createdAt: item.updatedAt ?? msgTime });
      }
      return;
    }
    if (item.kind === 'text') {
      if (i === terminalTextIndex) finalText = item.text;
      else pushNote('commentary', id, item.text, item.createdAt ?? msgTime);
      return;
    }
    cards.push(item);
  });
  return { workEntries, cards, finalText };
}

function filterRedundantPermissions(
  cards: readonly InteractiveCardView[],
  workEntries: readonly WorkLogEntry[],
): InteractiveCardView[] {
  // 等本轮工具行生成后再匹配，避免请求先到或内部工具被过滤时丢失提示。
  const awaitingIds = new Set(
    workEntries.flatMap((e) =>
      e.kind === 'tool_call' && e.awaitingPermission ? [e.tool.toolCallId] : [],
    ),
  );
  return cards.filter(
    (card) =>
      card.kind !== 'permission' ||
      card.response.status !== 'pending' ||
      !card.toolCallId ||
      !awaitingIds.has(card.toolCallId),
  );
}

function resolveTurnStatus(active: boolean, raw?: ChatMessageView['status']) {
  if (active) return 'running' as const;
  return raw === 'interrupted' || raw === 'failed' ? raw : ('completed' as const);
}

function buildAgentTurnBlock(input: {
  group: readonly ChatMessageView[];
  active: boolean;
  lastUserCreatedAt: string | undefined;
  view: ReviewView;
}): Extract<TimelineBlock, { kind: 'agent_turn' }> {
  const { group, active, lastUserCreatedAt, view } = input;
  const { flatItems, pendingCalls } = flattenAgentMessages(group);
  const terminalTextIndex = resolveTerminalTextIndex(flatItems, active);
  const { workEntries, cards, finalText } = collectTurnContent(
    flatItems,
    pendingCalls,
    terminalTextIndex,
    view,
  );
  const firstMsg = group[0];
  const lastMsg = group[group.length - 1];
  const startedAt = lastUserCreatedAt ?? firstMsg?.createdAt;
  const completedAt = active ? undefined : (lastMsg?.completedAt ?? lastMsg?.createdAt);
  return {
    id: firstMsg?.turnId ?? firstMsg?.id ?? 'turn',
    kind: 'agent_turn',
    workEntries,
    workSections: buildWorkSections(workEntries),
    finalText,
    cards: filterRedundantPermissions(cards, workEntries),
    startedAt,
    completedAt,
    elapsedMs: computeElapsedMs(startedAt, completedAt),
    status: resolveTurnStatus(active, lastMsg?.status),
    summaryText: summarizeWorkEntries(workEntries),
    hasFailure: workEntries.some((e) => e.kind === 'tool_call' && e.failed),
  };
}

/**
 * 将平铺的会话消息按回合归组（兼容无 turnId/时间戳的历史消息）：
 * - 已完成回合里，最终回复之前的思考、工具调用与中间过渡句统一收进可折叠工作日志；
 * - 过滤 Codex 内部自动审核噪音（Guardian Review）；
 * - 交互卡留在工作日志外层，待确认权限仅在本轮已有对应工具行时省去重复提示。
 */
export function groupTimelineBlocks(
  messages: readonly ChatMessageView[],
  prompting: boolean,
  view?: ReviewView,
): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let pendingAgent: ChatMessageView[] = [];
  let lastUserCreatedAt: string | undefined;

  const flushAgentTurn = (isTailTurn: boolean) => {
    if (pendingAgent.length === 0) return;
    const group = pendingAgent;
    pendingAgent = [];
    blocks.push(
      buildAgentTurnBlock({ group, active: isTailTurn && prompting, lastUserCreatedAt, view }),
    );
  };

  for (const msg of messages) {
    if (msg.role === 'agent') {
      pendingAgent.push(msg);
      continue;
    }
    flushAgentTurn(false);
    const text = msg.items
      .flatMap((it) => (it.kind === 'text' ? [it.text] : []))
      .join('\n')
      .trim();
    if (msg.role === 'user') {
      lastUserCreatedAt = msg.createdAt;
      blocks.push({
        id: msg.id,
        kind: 'user',
        text,
        createdAt: msg.createdAt,
        ...(msg.references && { references: msg.references }),
        ...(msg.skills && { skills: msg.skills }),
        ...(msg.attachments && { attachments: msg.attachments }),
      });
    } else if (text) {
      blocks.push({ id: msg.id, kind: 'system', text, createdAt: msg.createdAt });
    }
  }
  flushAgentTurn(true);
  return blocks;
}
