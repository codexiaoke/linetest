import type { InteractiveCardView, ModificationCardData } from './timeline-types';

/** 会话中返修可以跨回合；只沿宿主记录的取代关系串联旧卡，不按标题或相邻位置猜测。 */
export function supersededChains(cards: readonly ModificationCardData[]) {
  const chains = new Map<string, ModificationCardData[]>();
  for (const card of cards) {
    if (card.status !== 'superseded' || !card.supersededByCardId) continue;
    const chain = chains.get(card.cardId) ?? [];
    chain.push(card);
    chains.set(card.cardId, chain);
    chains.set(card.supersededByCardId, chain);
  }
  return chains;
}

/** 单回合内交互卡的保序分段：折叠连续相邻的已接受/已拒绝修改卡，同链旧版共用一行。 */
export type TurnCardSection =
  | {
      readonly kind: 'whole_plan';
      readonly key: string;
      readonly cards: readonly ModificationCardData[];
    }
  | {
      readonly kind: 'settled_group';
      readonly key: string;
      readonly cards: readonly ModificationCardData[];
    }
  | {
      readonly kind: 'card';
      readonly key: string;
      readonly item: InteractiveCardView;
    };

/** 方案可跨回合追加，在最后一条成员消息处展示一次。展开顺序与主进程投影顺序一致。 */
export function groupPlans(cards: readonly ModificationCardData[]) {
  const groups = new Map<string, ModificationCardData[]>();
  for (const card of cards) {
    if (!card.plan) continue;
    const members = groups.get(card.plan.id) ?? [];
    members.push(card);
    groups.set(card.plan.id, members);
  }
  return groups;
}

function isHiddenAutoAcceptedCard(card: ModificationCardData, hideAutoAccepted: boolean): boolean {
  if (card.status !== 'accepted') return false;
  // 只有未记录接受方式的旧卡，才按当前档位和撤销例外推断。
  return card.autoAccepted ?? (hideAutoAccepted && !card.undoOfCardId);
}

function appendPlanSection(
  sections: TurnCardSection[],
  plan: NonNullable<ModificationCardData['plan']>,
  members: readonly ModificationCardData[],
  hideAutoAccepted: boolean,
): void {
  const visible = members.filter((c) => !isHiddenAutoAcceptedCard(c, hideAutoAccepted));
  if (visible.length === 0) return;
  const ended = visible.every((c) => c.status !== 'pending' && c.status !== 'blocked_by_lock');
  const sorted = [...visible].sort((a, b) => (a.plan?.index ?? 0) - (b.plan?.index ?? 0));
  const prev = sections.at(-1);
  // 自动接受模式下，同一轮同标题方案每张卡都会立即结案并分到独立 plan.id；
  // 渲染层将连续相邻且已结案的同标题方案合并为一条历史折叠项，避免满屏刷重复“1 张”。
  if (
    ended &&
    prev?.kind === 'whole_plan' &&
    prev.key.startsWith('history:') &&
    prev.cards[0]?.plan?.title === plan.title
  ) {
    sections[sections.length - 1] = { ...prev, cards: [...prev.cards, ...sorted] };
    return;
  }
  sections.push({
    kind: 'whole_plan',
    key: (ended ? 'history:' : 'plan:') + plan.id,
    cards: sorted,
  });
}

function cardSectionKey(item: InteractiveCardView, index: number): string {
  if ('requestId' in item) return item.requestId;
  return item.kind === 'modification' ? item.card.cardId : `item:${index}`;
}

function handleSupersededChain(
  card: ModificationCardData,
  chains: ReadonlyMap<string, readonly ModificationCardData[]>,
  sections: TurnCardSection[],
): boolean {
  if (card.status !== 'superseded') return false;
  const chain = chains.get(card.cardId);
  if (!chain || chain.length <= 1) return false;
  if (chain.at(-1)?.cardId === card.cardId) {
    sections.push({ kind: 'settled_group', key: 'versions:' + card.cardId, cards: chain });
  }
  return true;
}

/**
 * 将单回合内的交互卡按原创建顺序切分为展示分段：
 * - 仅将连续相邻的 `accepted` / `rejected` 修改卡合并为一个 `settled_group`；
 * - 同一取代链至少两张旧卡时在最后一张旧卡处显示折叠行，最新卡仍按自身状态展示；
 * - 绝不把后创建的已处理卡提到早先创建的 `superseded` / `withdrawn` / `pending` 卡之前。
 */
export function buildTurnCardSections(
  cards: readonly InteractiveCardView[],
  chains: ReadonlyMap<string, readonly ModificationCardData[]>,
  plans: ReadonlyMap<string, readonly ModificationCardData[]> = groupPlans(
    cards.flatMap((i) => (i.kind === 'modification' ? [i.card] : [])),
  ),
  hideAutoAccepted = false,
): TurnCardSection[] {
  const sections: TurnCardSection[] = [];
  let pendingSettled: ModificationCardData[] = [];

  const flushSettled = () => {
    if (pendingSettled.length === 0) return;
    const batch = pendingSettled;
    pendingSettled = [];
    sections.push({
      kind: 'settled_group',
      key: `settled:${batch[0]?.cardId ?? sections.length}`,
      cards: batch,
    });
  };

  cards.forEach((item, index) => {
    if (item.kind === 'modification' && item.card.plan) {
      const members = plans.get(item.card.plan.id);
      if (members?.at(-1)?.cardId === item.card.cardId) {
        const hasVisible = members.some((c) => !isHiddenAutoAcceptedCard(c, hideAutoAccepted));
        if (hasVisible) flushSettled();
        appendPlanSection(sections, item.card.plan, members, hideAutoAccepted);
      }
      return;
    }
    if (item.kind === 'modification' && isHiddenAutoAcceptedCard(item.card, hideAutoAccepted)) {
      return;
    }
    if (
      item.kind === 'modification' &&
      (item.card.status === 'accepted' || item.card.status === 'rejected')
    ) {
      pendingSettled.push(item.card);
      return;
    }
    flushSettled();
    if (item.kind === 'modification' && handleSupersededChain(item.card, chains, sections)) return;
    sections.push({ kind: 'card', key: cardSectionKey(item, index), item });
  });
  flushSettled();
  return sections;
}
