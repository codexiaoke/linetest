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
  type WorkLogEntry,
} from './timeline-types';
import { messageBlock, toToolWorkEntry } from './turn/entries';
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

function flattenAgentMessages(group: readonly ChatMessageView[]) {
  const flatItems: FlatItem[] = [];
  const pendingCalls = new Set<string>();
  for (const msg of group) {
    msg.items.forEach((rawItem, index) => {
      if (
        rawItem.kind === 'permission' &&
        rawItem.response.status === 'pending' &&
        rawItem.toolCallId
      )
        pendingCalls.add(rawItem.toolCallId);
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
  const lastTool = flatItems.findLastIndex(
    ({ item }) => item.kind === 'tool_call' || item.kind === 'plan',
  );
  const lastText = flatItems.findLastIndex(({ item }) => item.kind === 'text');
  return active && lastTool > lastText ? -1 : lastText;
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

/** 被引导分开的前半段没有完成时间，按段内最后一次活动结算，不能只看消息创建的那一刻。 */
function lastActivity(group: readonly ChatMessageView[]): string | undefined {
  const last = group.at(-1);
  if (last?.completedAt) return last.completedAt;
  return group
    .flatMap(({ createdAt, items }) => [
      createdAt,
      ...items.map((item) => {
        if (item.kind === 'tool_call') return item.completedAt ?? item.startedAt;
        return item.kind === 'text' || item.kind === 'thought' ? item.createdAt : undefined;
      }),
    ])
    .reduce((latest, time) => (time && (!latest || time > latest) ? time : latest), undefined);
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
  const lastMsg = group.at(-1);
  const startedAt = lastUserCreatedAt ?? firstMsg?.createdAt;
  const completedAt = active ? undefined : lastActivity(group);
  return {
    // 插话会把同一回合分成多行。每段首消息 ID 在续写和追加工具时不变，切换对话也不会遗留同键的旧行。
    id: firstMsg?.id ?? 'turn',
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

// 每个首消息至多保留一版非活跃回合。跨消息合并时须核对全部成员及计时起点。
const history = new WeakMap<
  ChatMessageView,
  {
    group: readonly ChatMessageView[];
    lastUserCreatedAt: string | undefined;
    view: ReviewView;
    block: TimelineBlock;
  }
>();

function agentTurn(
  group: ChatMessageView[],
  active: boolean,
  lastUserCreatedAt: string | undefined,
  view: ReviewView,
) {
  const first = group[0];
  const cached = first && !active ? history.get(first) : undefined;
  if (
    cached &&
    cached.view === view &&
    cached.lastUserCreatedAt === lastUserCreatedAt &&
    cached.group.length === group.length &&
    group.every((m, i) => m === cached.group[i])
  )
    return cached.block;
  const block = buildAgentTurnBlock({ group, active, lastUserCreatedAt, view });
  if (first && !active) history.set(first, { group, lastUserCreatedAt, view, block });
  return block;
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
  // 插话不带回合 ID。送达前导演仍在续写插话上方的段落，那一段要保持生成中的状态。
  const live = messages.findLast((m) => m.role !== 'user' || m.turnId);

  const flushAgentTurn = (isTailTurn: boolean) => {
    if (pendingAgent.length === 0) return;
    const group = pendingAgent;
    pendingAgent = [];
    const beforeSteer = live?.status === 'running' && group.at(-1) === live;
    blocks.push(
      agentTurn(group, (isTailTurn || beforeSteer) && prompting, lastUserCreatedAt, view),
    );
  };

  for (const msg of messages) {
    if (msg.role === 'agent') {
      pendingAgent.push(msg);
      continue;
    }
    flushAgentTurn(false);
    if (msg.role === 'user') lastUserCreatedAt = msg.createdAt;
    const block = messageBlock(msg);
    if (block) blocks.push(block);
  }
  flushAgentTurn(true);
  return blocks;
}
