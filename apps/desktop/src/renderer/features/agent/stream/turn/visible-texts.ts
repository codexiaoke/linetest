import type { ChatItemViewData } from '../timeline-types';

/** 回合内按时间顺序铺平的条目。 */
export interface FlatItem {
  readonly msgId: string;
  readonly index: number;
  readonly item: ChatItemViewData;
  readonly msgTime?: string;
}

function resolveTerminalTextIndex(flatItems: readonly FlatItem[], active: boolean): number {
  const lastTool = flatItems.findLastIndex(
    ({ item }) => item.kind === 'tool_call' || item.kind === 'plan',
  );
  const lastText = flatItems.findLastIndex(({ item }) => item.kind === 'text');
  return active && lastTool > lastText ? -1 : lastText;
}

/**
 * 请用户点头的回合，被确认的内容必须和确认卡一起看得见，不能收进折叠的工作日志。
 * 开工前的稿子和方案可能分几段写，全部保留；返工回合有大量进度说明，只留出卡前最后一段。
 */
export function visibleTextIndexes(
  flatItems: readonly FlatItem[],
  active: boolean,
): ReadonlySet<number> {
  const visible = new Set([resolveTerminalTextIndex(flatItems, active)]);
  if (active) return visible;
  const cardIndex = flatItems.findLastIndex(
    ({ item }) => item.kind === 'user_request' && item.request.type === 'confirm',
  );
  const card = flatItems[cardIndex]?.item;
  if (card?.kind !== 'user_request' || card.request.type !== 'confirm') return visible;
  const texts = flatItems.flatMap(({ item }, i) =>
    item.kind === 'text' && i < cardIndex ? [i] : [],
  );
  for (const i of card.request.purpose === 'start' ? texts : texts.slice(-1)) visible.add(i);
  return visible;
}
