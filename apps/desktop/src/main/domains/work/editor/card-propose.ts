import {
  EditProposalSchema,
  ModificationCardSchema,
  type ChatMessage,
  type EditProposal,
  type ModificationCard,
  type WorkDocument,
} from '@linetest/contracts';
import { blockedProposalDraft, resolvedCardAnchors } from '@linetest/core';
import { assertNarrationAnchorsPreserved, draftNarrationTargets } from '../../speech/index.js';
import { assertTemplateSources } from '../../templates/index.js';
import {
  cardMessages,
  recordChange,
  refreshPlan,
  sessionCards,
  type ProposalBase,
} from '../cards/card-plans.js';
import { cardAudioIds, type CardConditions } from '../storage/work-index-db.js';
import { acceptCardBatch, saveCardRevisions } from './card-commit.js';
import {
  applyPreparedCard,
  buildNarrationConditions,
  replacementHash,
  verifyCardConditions,
} from './card-conditions.js';
import { buildProposalBase, projectPlanDraft } from './card-projection.js';
import { prepareAudio } from './pending-audio.js';
import { removeAudioFiles, writePendingAudioDrafts } from './pending-audio-io.js';
import { assertNoStagingConflict, resolveOpenCardEntry } from './review-guard.js';
import type { EditorRuntime, PreparedAudio, ProposeCardInputOptions } from './work-editor-types.js';

function hasStoredConditions(conditions: CardConditions): boolean {
  return (
    conditions.narration !== undefined ||
    !!conditions.anchors ||
    !!conditions.exclusiveMainClipId ||
    !!conditions.talkingHead ||
    !!conditions.videoVoices ||
    !!conditions.htmlTarget
  );
}

function validateProposalAudioIds(
  work: WorkDocument,
  input: EditProposal,
  audioDrafts: ReadonlyMap<string, Buffer>,
): Set<string> {
  const ids = new Set(
    [...cardAudioIds(input)].filter((id) => !work.assets.some((asset) => asset.id === id)),
  );
  if (ids.size !== audioDrafts.size || [...ids].some((id) => !audioDrafts.has(id)))
    throw new Error('只能使用本次提案生成的暂存音频');
  return ids;
}

interface BuildProposedCardContext {
  readonly host: EditorRuntime;
  readonly input: EditProposal;
  readonly options: ProposeCardInputOptions;
  readonly prefix: ProposalBase;
  readonly audioIds: ReadonlySet<string>;
  readonly supersedeCardId?: string | undefined;
}

function attachNarrationConditions(
  ctx: BuildProposedCardContext,
  card: ModificationCard,
  audio: PreparedAudio,
  conditions: CardConditions,
): WorkDocument | undefined {
  const { host, input, options, prefix } = ctx;
  const before = prefix.work;
  if (!options.narrationClipIds) {
    // 新提案可复用已经登记的旧录音；没有源稿基线的历史待审配音仍须重新生成。
    if (draftNarrationTargets(input.commands).size) conditions.narration = null;
    return undefined;
  }
  const projected =
    card.status === 'pending' ? applyPreparedCard(host.domain, audio, conditions) : undefined;
  conditions.narration = {
    ...buildNarrationConditions({
      domain: host.domain,
      before,
      card,
      targetIds: options.narrationClipIds,
      projected,
    }),
    generation: options.generation,
  };
  if (options.generation) {
    verifyCardConditions({
      domain: host.domain,
      speechProfile: host.speechProfile,
      work: before,
      card,
      conditions,
    });
  }
  if (projected) {
    assertNarrationAnchorsPreserved(
      host.domain,
      before,
      projected,
      new Set(options.narrationClipIds),
    );
  }
  return projected;
}

function finalizePlanProposal(
  ctx: BuildProposedCardContext,
  card: ModificationCard,
  audio: PreparedAudio,
  state: { conditions: CardConditions; projected: WorkDocument | undefined },
) {
  const { options, prefix } = ctx;
  const projected = state.projected ?? blockedProposalDraft(audio.work, audio.proposal);
  const anchors = resolvedCardAnchors(projected, card);
  if (anchors.length) state.conditions.anchors = anchors;
  const recorded = recordChange({
    changes: prefix.changes,
    card,
    before: prefix.work,
    after: projected,
    retained: prefix.plan?.dependsOn,
    readsDictionary: options.generation?.usesWorkDictionary,
  });
  return { card: recorded, projected };
}

function buildProposedCardAndConditions(ctx: BuildProposedCardContext) {
  const { host, input, options, prefix, audioIds, supersedeCardId } = ctx;
  const before = prefix.work;
  const conditions: CardConditions = {
    exclusiveMainClipId: options.exclusiveMainClipId,
    talkingHead:
      options.talkingHead && input.commands.some((c) => c.type === 'remove_clip')
        ? {
            ...options.talkingHead,
            replacementHash: replacementHash(before, input.commands, !!prefix.plan),
          }
        : options.talkingHead,
    videoVoices: options.videoVoices,
    htmlTarget: options.htmlTarget,
  };
  const audio: PreparedAudio = prepareAudio(host.repo, before, input, { conditions });
  const card = ModificationCardSchema.parse({
    ...host.domain.propose(audio.work, audio.proposal),
    commands: input.commands,
    ...(prefix.plan && { plan: prefix.plan }),
    ...(supersedeCardId ? { supersedesCardId: supersedeCardId } : {}),
  });
  if (card.status !== 'pending' && card.status !== 'blocked_by_lock')
    throw new Error('内核返回了无效审阅状态');
  let projected = attachNarrationConditions(ctx, card, audio, conditions);
  const needsProjection =
    card.status === 'pending' &&
    !options.narrationClipIds &&
    Boolean(card.plan || audioIds.size || options.exclusiveMainClipId || options.talkingHead);
  if (needsProjection) projected = applyPreparedCard(host.domain, audio, conditions);
  if (!card.plan) return { card, conditions, projected };
  const finalized = finalizePlanProposal(ctx, card, audio, { conditions, projected });
  return { card: finalized.card, conditions, projected: finalized.projected };
}

function saveProposalToIndex(
  host: EditorRuntime,
  input: {
    card: ModificationCard;
    conditions: CardConditions;
    message: ChatMessage;
    conversationId: string;
    extraMessages: readonly ChatMessage[];
  },
) {
  const { card, conditions, message, conversationId, extraMessages } = input;
  const storeConditions = hasStoredConditions(conditions);
  if (!card.stagingScenePaths.length) {
    if (storeConditions || extraMessages.length > 0) {
      host.repo.index.transaction(() => {
        if (storeConditions) host.repo.index.saveCardConditions(card.cardId, conditions);
        host.repo.saveProposal(card, message, conversationId, extraMessages);
      });
    } else {
      host.repo.saveProposal(card, message, conversationId);
    }
    return;
  }
  if (storeConditions) host.repo.index.saveCardConditions(card.cardId, conditions);
  try {
    host.repo.saveProposal(card, message, conversationId, extraMessages);
  } catch (error) {
    if (storeConditions) host.repo.index.clearCardConditions(card.cardId);
    throw error;
  }
}

function collectSupersedeUpdates(
  host: EditorRuntime,
  input: {
    supersedeCard: ModificationCard | undefined;
    newCardId: string;
    projected: WorkDocument | undefined;
    changes: ProposalBase['changes'];
  },
) {
  const updates = new Map<string, ModificationCard>();
  const { supersedeCard, newCardId, projected, changes } = input;
  if (!supersedeCard) return { supersededCard: undefined, updates };
  const supersededCard = ModificationCardSchema.parse({
    ...supersedeCard,
    status: 'superseded',
    supersededByCardId: newCardId,
  });
  updates.set(supersededCard.cardId, supersededCard);
  if (supersededCard.plan && projected) {
    refreshPlan({
      cards: sessionCards(host.log.state.messages),
      planId: supersededCard.plan.id,
      initial: host.repo.work,
      project: (before, item) => projectPlanDraft(host, before, item),
      updates,
      revision: { target: supersededCard, prefix: { work: projected, changes } },
    });
  }
  return { supersededCard, updates };
}

function tryAutoAcceptCard(
  host: EditorRuntime,
  card: ModificationCard,
  context: {
    requireReview: boolean;
    acceptedWork: WorkDocument;
    previousCards: Map<string, ModificationCard>;
  },
): ModificationCard {
  const missingDep = card.plan?.dependsOn.find(
    (id) => host.log.card(id).card.status !== 'accepted',
  );
  if (card.status !== 'pending' || context.requireReview || !host.shouldAutoAccept() || missingDep)
    return card;
  try {
    acceptCardBatch(host, [card], true);
  } catch (error) {
    // 自动提交在清单替换前失败，不能留下界面上仍可接受的半成品；已提交的卡由审阅日志恢复。
    if (host.repo.work === context.acceptedWork) {
      const failed = {
        ...card,
        status: 'withdrawn' as const,
        withdrawnReason: '自动接受失败，请重新制卡',
      };
      context.previousCards.set(card.cardId, failed);
      saveCardRevisions(host, context.previousCards);
      host.repo.index.releaseCardFiles([failed]);
      host.changed();
    }
    throw error;
  }
  return host.log.card(card.cardId).card;
}

function persistProposedCard(
  host: EditorRuntime,
  params: {
    card: ModificationCard;
    conditions: CardConditions;
    superseded: ReturnType<typeof collectSupersedeUpdates>;
  },
) {
  const { card, conditions, superseded } = params;
  const extraMessages = cardMessages(host.log.state.messages, superseded.updates);
  host.log.add('agent', { kind: 'modification', card }, (message, conversationId) => {
    saveProposalToIndex(host, { card, conditions, message, conversationId, extraMessages });
    // 新旧两张卡已在同一事务落盘：在广播前同步旧卡内存状态，并退出对旧卡的试看。
    for (const updated of extraMessages) host.log.applyMessageInMemory(updated);
    if (superseded.supersededCard) host.endAffectedPreview(superseded.supersededCard);
    if (card.plan && host.preview?.target.planId === card.plan.id) host.endPreview();
  });
}

export function executePropose(
  host: EditorRuntime,
  value: EditProposal,
  options: ProposeCardInputOptions = {},
): ModificationCard {
  const input = EditProposalSchema.parse(value);
  const {
    requireReview = false,
    base,
    plan,
    audioDrafts = new Map<string, Buffer>(),
    supersedesCardId,
  } = options;
  // 取代校验前置：被取代卡必须存在于当前作品当前会话且仍待审，否则拒绝本次提案且不触碰磁盘。
  const supersedeTarget =
    supersedesCardId !== undefined
      ? resolveOpenCardEntry(host.repo, host.log, supersedesCardId, 'supersede')
      : undefined;
  if (host.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const prefix = base ?? buildProposalBase(host, { plan, supersedesCardId });
  prefix.assertCurrent();
  assertNoStagingConflict(
    host.repo,
    host.log,
    input.stagingScenePaths,
    supersedeTarget?.card.cardId,
  );
  assertTemplateSources(host.repo.directory, prefix.work, input);
  const audioIds = validateProposalAudioIds(host.repo.work, input, audioDrafts);
  const created: string[] = [];
  let saved = false;
  let card: ModificationCard;
  let updates: Map<string, ModificationCard> | undefined;
  const previousCards = new Map<string, ModificationCard>();
  try {
    created.push(...writePendingAudioDrafts(host.repo.directory, audioDrafts));
    const built = buildProposedCardAndConditions({
      host,
      input,
      options,
      prefix,
      audioIds,
      supersedeCardId: supersedeTarget?.card.cardId,
    });
    card = built.card;
    const superseded = collectSupersedeUpdates(host, {
      supersedeCard: supersedeTarget?.card,
      newCardId: card.cardId,
      projected: built.projected,
      changes: prefix.changes,
    });
    updates = superseded.updates;
    for (const id of updates.keys()) previousCards.set(id, host.log.card(id).card);
    persistProposedCard(host, { card, conditions: built.conditions, superseded });
    saved = true;
  } catch (error) {
    if (!saved) removeAudioFiles(host.repo.directory, created);
    throw error;
  }
  card = tryAutoAcceptCard(host, card, {
    requireReview,
    acceptedWork: prefix.accepted,
    previousCards,
  });
  // 自动接受有可能回滚取代。确定新卡生效或留待审阅后，才释放被取代卡与失效后卡的草稿。
  if (updates?.size) {
    host.repo.index.releaseCardFiles(
      [...updates.values()].filter((c) => c.status === 'withdrawn' || c.status === 'superseded'),
    );
  }
  return card;
}
