import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  PlanTitleSchema,
  formatShortCardId,
  type ModificationCard,
  type WorkDocument,
} from '@linetest/contracts';
import {
  blockedProposalDraft,
  cardLockMessage,
  pendingPlanCards,
  reconcilePendingCards,
} from '@linetest/core';
import { readReviewedSource } from '../../../infra/media/scene-files.js';
import { readNarrationDraft } from '../../speech/index.js';
import { cardChange } from '../cards/card-history.js';
import { checkPlanCard, sessionCards, type ProposalBase } from '../cards/card-plans.js';
import {
  audioPackageDraftId,
  cardAudioIds,
  pendingAudioPath,
  voiceExtractDraftId,
} from '../storage/work-index-db.js';
import { applyPreparedCard, verifyCardConditions } from './card-conditions.js';
import { prepareAudio, readExtractFile } from './pending-audio.js';
import { projectSessionUndo, recheckCardProposal, resolveOpenCardEntry } from './review-guard.js';
import {
  proposalOf,
  type EditorRuntime,
  type PreviewAudioResolver,
  type PreviewState,
} from './work-editor-types.js';

/** 调参后投影和正式作品的片段范围可能不同，时间轴必须来自实际展示的文档。 */
export function resolveEditorView(
  { repo, domain }: Pick<EditorRuntime, 'repo' | 'domain'>,
  preview: PreviewState | undefined,
) {
  const work = preview?.work ?? repo.work;
  const view = { workDirectory: repo.directory, work, timeline: domain.resolve(work) };
  return preview
    ? { status: 'preview' as const, ...preview.target, ...view }
    : { status: 'base' as const, ...view };
}

const RECHECK_COMMAND_TYPES = new Set([
  'edit_take',
  'set_cut',
  'remove_cut',
  'set_variable',
  'remove_variable',
  'add_take',
  'add_clip',
]);

function filterCardDependencyChain(
  cards: readonly ModificationCard[],
  targetCard: ModificationCard,
): ModificationCard[] {
  // 依赖只指向更早的卡。倒序展开传递依赖，跳过无关的受锁或过期前卡。
  const needed = new Set([targetCard.cardId]);
  for (const item of cards.toReversed()) {
    if (!needed.has(item.cardId)) continue;
    for (const dependency of item.plan?.dependsOn ?? []) needed.add(dependency);
  }
  return cards.filter((item) => needed.has(item.cardId));
}

function resolveTargetPreviewCard(
  host: Pick<EditorRuntime, 'repo' | 'log'>,
  cardId: string | undefined,
): ModificationCard | undefined {
  if (!cardId) return undefined;
  const { card } = host.log.resolveCard(cardId);
  if (card.status === 'blocked_by_lock') throw new Error(cardLockMessage(host.repo.work, card));
  if (card.status !== 'pending') throw new Error('只能抽取未受定稿锁阻挡的待审修改卡');
  return card;
}

export function selectPreviewCards(
  host: Pick<EditorRuntime, 'repo' | 'log'>,
  target: { cardId?: string | undefined; planId?: string | undefined },
): ModificationCard[] {
  const card = resolveTargetPreviewCard(host, target.cardId);
  if (card && !card.plan) return [card];
  const id = target.planId ?? card?.plan?.id;
  if (!id) throw new Error('未指定要试看的修改卡或方案');
  const maxIndex = card?.plan?.index;
  const cards = pendingPlanCards(sessionCards(host.log.state.messages), id).filter(
    (c) => maxIndex === undefined || (c.plan?.index ?? 0) <= maxIndex,
  );
  if (!cards.length) throw new Error('当前会话没有该方案的待审卡');
  return card ? filterCardDependencyChain(cards, card) : cards;
}

export function projectSingleCard(
  host: Pick<EditorRuntime, 'repo' | 'domain' | 'speechProfile'>,
  work: WorkDocument,
  card: ModificationCard,
): WorkDocument {
  const conditions = host.repo.index.cardConditions(card.cardId) ?? {};
  verifyCardConditions({
    domain: host.domain,
    speechProfile: host.speechProfile,
    work,
    card,
    conditions,
  });
  const audio = prepareAudio(host.repo, work, proposalOf(card), { conditions });
  if (card.plan || card.commands.some((c) => RECHECK_COMMAND_TYPES.has(c.type))) {
    const checked = recheckCardProposal(host.repo.directory, host.domain, card, audio);
    if (checked.status === 'blocked_by_lock') throw new Error(cardLockMessage(work, checked));
  }
  return applyPreparedCard(host.domain, audio, conditions);
}

/** 只在制卡或刷新时保留被锁的草稿，供后续卡计算依赖。正式试看和提交都不会走此分支。 */
export function projectPlanDraft(
  host: Pick<EditorRuntime, 'repo' | 'domain' | 'speechProfile'>,
  before: WorkDocument,
  card: ModificationCard,
) {
  host.repo.verifyCard(card);
  const conditions = host.repo.index.cardConditions(card.cardId) ?? {};
  const audio = prepareAudio(host.repo, before, proposalOf(card), { conditions });
  const { status, commandContext, summary } = recheckCardProposal(
    host.repo.directory,
    host.domain,
    card,
    audio,
  );
  const checked = { ...card, status, ...(commandContext && { commandContext }), summary };
  const readsDictionary = conditions.narration?.generation?.usesWorkDictionary;
  if (status === 'blocked_by_lock')
    return {
      card: checked,
      work: blockedProposalDraft(audio.work, audio.proposal),
      readsDictionary,
    };
  verifyCardConditions({
    domain: host.domain,
    speechProfile: host.speechProfile,
    work: before,
    card,
    conditions,
  });
  return {
    card: checked,
    work: applyPreparedCard(host.domain, audio, conditions),
    readsDictionary,
  };
}

/** 更新锁、变量影响范围和改字提醒；目标已删除或正文过期时保留可拒绝的旧卡，接受时重新校验。 */
export function refreshPendingCard(
  host: Pick<EditorRuntime, 'repo' | 'domain'>,
  next: WorkDocument,
  card: ModificationCard,
): ModificationCard {
  try {
    const conditions = host.repo.index.cardConditions(card.cardId) ?? {};
    const audio = prepareAudio(host.repo, next, proposalOf(card), { conditions });
    const { status, commandContext, summary } = recheckCardProposal(
      host.repo.directory,
      host.domain,
      card,
      audio,
    );
    if (
      card.planError ||
      status !== card.status ||
      !isDeepStrictEqual(commandContext, card.commandContext)
    )
      return { ...card, status, commandContext, summary, planError: undefined };
  } catch {
    // 基线已过期仍需按当前作品重算锁，不能因重放失败沿用错误的待审状态。
    const [refreshed] = reconcilePendingCards(next, [card]);
    if (refreshed && !isDeepStrictEqual(refreshed, card)) return refreshed;
  }
  return card;
}

/** 只给本次实际投影的卡开放暂存源码和音频。异步编码读取时再次检查卡的归属与状态。 */
export function buildPreviewProjection(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'domain' | 'speechProfile' | 'undoStack'>,
  target: { cardId?: string | undefined; planId?: string | undefined },
) {
  const cards = selectPreviewCards(host, target);
  const base = host.repo.work;
  const work = cards.reduce(
    (draft, card) =>
      checkPlanCard(card, () => {
        if (card.undoOfCardId) return projectSessionUndo(host, card.undoOfCardId);
        if (card.status !== 'pending') throw new Error(cardLockMessage(draft, card));
        if (card.planError) throw new Error(card.planError);
        return projectSingleCard(host, draft, card);
      }),
    base,
  );
  const stagedSources = new Map<string, string>();
  for (const card of cards)
    checkPlanCard(card, () => {
      for (const file of host.repo.verifyCard(card))
        stagedSources.set(
          file.name,
          readReviewedSource(host.repo.directory, file).toString('utf8'),
        );
    });
  const resolvePreviewAudio: PreviewAudioResolver = (id) => {
    const path = pendingAudioPath(id);
    if (!path || audioPackageDraftId.test(id)) return;
    if (base.assets.some((asset) => asset.id === id)) return;
    const owner = cards.find((c) => cardAudioIds(c).has(id));
    if (!owner) throw new Error('音频草稿不属于当前待审卡');
    const current = host.log.card(owner.cardId).card;
    if (current.status !== 'pending') throw new Error('只能读取待审修改卡的音频');
    const asset = work.assets.find((item) => item.id === id);
    if (!cardAudioIds(current).has(id) || asset?.kind !== 'audio' || asset.sha256 !== id.slice(-64))
      throw new Error('音频草稿不属于当前待审卡');
    if (voiceExtractDraftId.test(id)) readExtractFile(host.repo.directory, path, asset.sha256);
    else readNarrationDraft(host.repo.directory, id);
    return path;
  };
  return { work, stagedSources, resolvePreviewAudio };
}

function collectAcceptedDependencies(
  host: Pick<EditorRuntime, 'log' | 'undoStack'>,
  dependsOn: readonly string[],
) {
  const changes: ProposalBase['changes'] = [];
  // 用本次打开期间的写入集合核对取代或调参后仍在使用的依赖。重开后没有撤销栈，保留原记录。
  const retained: string[] = [];
  for (const dep of dependsOn) {
    if (host.log.card(dep).card.status !== 'accepted') continue;
    const change = host.undoStack.findLast((step) => step.cardId === dep)?.change;
    if (change) changes.push({ id: dep, change });
    else retained.push(dep);
  }
  return { changes, retained };
}

function projectPlanPrefix(
  host: Pick<EditorRuntime, 'repo' | 'domain' | 'speechProfile'>,
  initial: WorkDocument,
  prefix: { members: readonly ModificationCard[]; planId: string; index: number },
  changes: ProposalBase['changes'],
) {
  let work = initial;
  let blocked: ModificationCard | undefined;
  for (const previous of pendingPlanCards(prefix.members, prefix.planId)) {
    if ((previous.plan?.index ?? 0) >= prefix.index) break;
    const { card, work: next } = checkPlanCard(previous, () =>
      projectPlanDraft(host, work, previous),
    );
    if (card.status === 'blocked_by_lock' || card.planError) blocked ??= card;
    changes.push({ id: previous.cardId, change: cardChange(work, next) });
    work = next;
  }
  return { work, blocked };
}

function resolvePlanSlot(
  members: readonly ModificationCard[],
  original: ModificationCard['plan'] | undefined,
) {
  const active =
    original ?? members.find((c) => c.status === 'pending' || c.status === 'blocked_by_lock')?.plan;
  const id = active?.id ?? randomUUID();
  const index =
    original?.index ??
    1 + members.reduce((last, c) => (c.plan?.id === id ? Math.max(last, c.plan.index) : last), 0);
  return { id, index };
}

/** 先固定本轮位置，再交给模板、配音等规划器；取代不包含被取代卡及其后缀。 */
export function buildProposalBase(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'domain' | 'speechProfile' | 'undoStack'>,
  options: { plan?: string | undefined; supersedesCardId?: string | undefined } = {},
): ProposalBase {
  const { plan: title, supersedesCardId } = options;
  const accepted = host.repo.work;
  const target = supersedesCardId
    ? resolveOpenCardEntry(host.repo, host.log, supersedesCardId, 'supersede').card
    : undefined;
  if (!target?.plan && title === undefined) {
    return {
      accepted,
      work: accepted,
      changes: [],
      plan: undefined,
      assertCurrent: () => undefined,
      assertCanGenerate: () => undefined,
    };
  }
  const original = target?.plan;
  if (original && title && title !== original.title) throw new Error('取代方案卡时不能改换方案');
  const name = original?.title ?? PlanTitleSchema.parse(title);
  const conversation = host.log.state.activeConversationId;
  const list = () => sessionCards(host.log.state.messages).filter((c) => c.plan?.title === name);
  const members = list();
  const { id, index } = resolvePlanSlot(members, original);
  const { changes, retained } = collectAcceptedDependencies(host, original?.dependsOn ?? []);
  const { work, blocked } = projectPlanPrefix(
    host,
    accepted,
    { members, planId: id, index },
    changes,
  );
  return {
    accepted,
    work,
    changes,
    plan: { title: name, id, index, dependsOn: retained },
    assertCanGenerate() {
      this.assertCurrent();
      if (blocked)
        throw new Error(
          '方案前卡 ' +
            formatShortCardId(blocked.cardId) +
            ' 受定稿锁阻挡或已过期，请先返修或撤回该卡，再重新生成',
        );
    },
    assertCurrent: () => {
      if (
        conversation !== host.log.state.activeConversationId ||
        accepted !== host.repo.work ||
        !isDeepStrictEqual(list(), members)
      )
        throw new Error('制卡期间作品或整片方案已变化，请重新制卡');
    },
  };
}
