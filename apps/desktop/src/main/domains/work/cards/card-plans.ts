import { isDeepStrictEqual } from 'node:util';
import {
  formatShortCardId,
  type ChatMessage,
  type ModificationCard,
  type WorkDocument,
} from '@linetest/contracts';
import { pendingPlanCards, reconcilePendingCards, withdrawModificationCard } from '@linetest/core';
import type { ProposalBasePort } from '../../../infra/editor-ports.js';
import { cardChange, dependsOnChange } from './card-history.js';

type Card = ModificationCard;
type Plan = NonNullable<Card['plan']>;
type Change = { id: string; change: ReturnType<typeof cardChange> };
type Project = (
  work: WorkDocument,
  card: Card,
) => { work: WorkDocument; card: Card; readsDictionary?: boolean | undefined };

/** 每次工具调用只持有自己的方案前缀。异步任务返回时核对同一会话、正式作品和未决前缀。 */
export interface ProposalBase extends ProposalBasePort {
  accepted: WorkDocument;
  work: WorkDocument;
  plan: Plan | undefined;
  changes: Change[];
  assertCurrent(): void;
  /** 外部合成、识别和抽音不能使用定稿锁阻挡的假设状态。 */
  assertCanGenerate(): void;
}

/** 限定在传入会话内。只传卡片引用，不复制消息中的其他内容。 */
export function sessionCards(messages: readonly ChatMessage[]) {
  return messages.flatMap((m) =>
    m.items.flatMap((i) => (i.kind === 'modification' ? [i.card] : [])),
  );
}

/** 同一消息可能还有工具活动或其他卡；合并后只写一次，避免覆盖其他更新。 */
export function cardMessages(messages: readonly ChatMessage[], updates: Map<string, Card>) {
  return messages.flatMap((message) => {
    if (
      !message.items.some((item) => item.kind === 'modification' && updates.has(item.card.cardId))
    )
      return [];
    return [
      {
        ...message,
        items: message.items.map((item) => {
          if (item.kind !== 'modification') return item;
          const card = updates.get(item.card.cardId);
          return card ? { ...item, card } : item;
        }),
      },
    ];
  });
}

/** 整片预检和提交都点名出错的卡，便于展开返修。 */
export function checkPlanCard<T>(card: Card, run: () => T): T {
  if (!card.plan) return run();
  try {
    return run();
  } catch (error) {
    throw new Error(
      formatShortCardId(card.cardId) + ' ' + card.summary + '：' + errorReason(error),
      { cause: error },
    );
  }
}

function errorReason(error: unknown) {
  if (!(error instanceof Error)) return '无法核验修改卡，请重新制卡';
  if ('code' in error)
    return error.code === 'EEXIST' ? '正式文件名已被占用' : '无法读写待审文件，请检查文件后重试';
  return error.message.slice(0, 400);
}

export interface RecordChangeInput {
  readonly changes: Change[];
  readonly card: Card;
  readonly before: WorkDocument;
  readonly after: WorkDocument;
  readonly retained?: readonly string[] | undefined;
  readonly readsDictionary?: boolean | undefined;
}

/** 用实际变化计算依赖，已接受的前置卡保留原号以便后续检查撤销。 */
export function recordChange(input: RecordChangeInput): Card {
  const { changes, card, before, after, retained = [], readsDictionary } = input;
  if (!card.plan) return card;
  const change = cardChange(before, after, readsDictionary);
  // 删轨后仍有正式主轨时无需借助前卡。只依赖一条能满足约束的新增主轨。
  if (change.removedMain) {
    const added = new Set(changes.flatMap((c) => c.change.addedMain));
    const remaining = after.tracks.filter((t) => t.kind === 'main');
    if (remaining[0] && remaining.every((t) => added.has(t.id)))
      change.depends.add('tracks:' + remaining[0].id);
  }
  const dependsOn = [
    ...new Set([
      ...retained,
      ...changes.filter((c) => dependsOnChange(c.change, change, true)).map((c) => c.id),
    ]),
  ];
  changes.push({ id: card.cardId, change });
  return { ...card, plan: { ...card.plan, dependsOn } };
}

export interface RefreshPlanInput {
  readonly cards: readonly Card[];
  readonly planId: string;
  readonly initial: WorkDocument;
  readonly project: Project;
  readonly updates: Map<string, Card>;
  readonly revision?:
    { target: Card; prefix?: { work: WorkDocument; changes: Change[] } } | undefined;
}

interface RefreshPlanState {
  readonly byId: ReadonlyMap<string, Card>;
  readonly changes: Change[];
  work: WorkDocument;
  readonly failed: Map<string, string>;
  readonly affected: Set<string>;
  readonly withdrawn: Set<string>;
  readonly project: Project;
}

function projectPlanCard(state: RefreshPlanState, card: Card, missing: string | undefined): Card {
  if (missing)
    throw new Error('依赖的 ' + formatShortCardId(missing) + ' ' + state.failed.get(missing));
  const deps = card.plan?.dependsOn ?? [];
  const retained = deps.filter(
    (id) => state.byId.get(id)?.status === 'accepted' || state.byId.get(id)?.status === 'undone',
  );
  const undone = retained.find((id) => state.byId.get(id)?.status === 'undone');
  if (undone) throw new Error('依赖的 ' + formatShortCardId(undone) + ' 已撤销');
  const next = state.project(state.work, card);
  const refreshed = recordChange({
    changes: state.changes,
    card: next.card.planError ? { ...next.card, planError: undefined } : next.card,
    before: state.work,
    after: next.work,
    retained,
    readsDictionary: next.readsDictionary,
  });
  state.work = next.work;
  return refreshed;
}

function handleRefreshError(
  state: RefreshPlanState,
  card: Card,
  context: { error: unknown; missing: string | undefined; changed: boolean },
): Card {
  const reason = errorReason(context.error);
  // 即使基线过期，仍用可重放的方案前缀复核元素锁，绝不改写原基线。
  const permanent = context.missing
    ? state.withdrawn.has(context.missing)
    : context.changed && !card.planError;
  if (permanent) state.withdrawn.add(card.cardId);
  state.failed.set(card.cardId, '已失效');
  return permanent
    ? withdrawModificationCard(card, reason)
    : { ...(reconcilePendingCards(state.work, [card])[0] ?? card), planError: reason };
}

function createRefreshState(input: RefreshPlanInput): RefreshPlanState {
  const { cards, initial, project, revision } = input;
  const state: RefreshPlanState = {
    byId: new Map(cards.map((c) => [c.cardId, c])),
    changes: revision?.prefix?.changes ?? [],
    work: revision?.prefix?.work ?? initial,
    failed: new Map<string, string>(),
    // 位置靠后并不等于受影响。只沿本次修改前的依赖链传播，区分外部过期与永久失效。
    affected: new Set(revision ? [revision.target.cardId] : []),
    withdrawn: new Set<string>(),
    project,
  };
  if (revision && !revision.prefix) {
    state.withdrawn.add(revision.target.cardId);
    state.failed.set(
      revision.target.cardId,
      revision.target.status === 'rejected' ? '已被拒绝' : '已被撤回',
    );
  }
  return state;
}

function refreshSingleCard(state: RefreshPlanState, card: Card, updates: Map<string, Card>) {
  const deps = card.plan?.dependsOn ?? [];
  const changed = deps.some((id) => state.affected.has(id));
  if (changed) state.affected.add(card.cardId);
  const missing =
    deps.find((id) => state.withdrawn.has(id)) ?? deps.find((id) => state.failed.has(id));
  let refreshed: Card;
  try {
    refreshed = projectPlanCard(state, card, missing);
  } catch (error) {
    refreshed = handleRefreshError(state, card, { error, missing, changed });
  }
  if (!isDeepStrictEqual(card, refreshed)) updates.set(card.cardId, refreshed);
}

/**
 * 拒绝和撤回沿原有依赖级联；取代和调参则按新内容重算。外部修改可能撤销，
 * 此时只标出过期原因，绝不把最新正文或精华版当作原本审阅过的内容。
 */
export function refreshPlan(input: RefreshPlanInput) {
  const { cards, planId, updates, revision } = input;
  const state = createRefreshState(input);
  const targetIndex = revision?.target.plan?.index ?? 0;
  for (const card of pendingPlanCards(cards, planId)) {
    const { plan } = card;
    // 取代和调参带入已经投影的前缀。拒绝和撤回只跳过目标本身，仍须回放更早的未决卡。
    if (!plan || card.cardId === revision?.target.cardId) continue;
    if (revision?.prefix && plan.index <= targetIndex) continue;
    refreshSingleCard(state, card, updates);
  }
}
