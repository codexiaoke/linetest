import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  WorkDocumentSchema,
  formatShortCardId,
  type ChatMessage,
  type ModificationCard,
  type WorkDocument,
} from '@linetest/contracts';
import { cardLockMessage } from '@linetest/core';
import { publishedName } from '../../../infra/media/scene-files.js';
import { VOICE_EXTRACT_PREFIX } from '../../speech/index.js';
import { cardChange, type HistoryStep } from '../cards/card-history.js';
import {
  cardMessages,
  checkPlanCard,
  refreshPlan,
  sessionCards,
  type ProposalBase,
} from '../cards/card-plans.js';
import { cardAudioIds } from '../storage/work-index-db.js';
import { settleAudio, type ReviewAudio } from '../storage/work-repository.js';
import { applyPreparedCard, verifyCardConditions } from './card-conditions.js';
import { projectPlanDraft, refreshPendingCard } from './card-projection.js';
import { prepareAudio } from './pending-audio.js';
import { archiveCardAudio } from './pending-audio-io.js';
import { recheckCardProposal } from './review-guard.js';
import {
  proposalOf,
  type CommitWorkInput,
  type EditorRuntime,
  type PreparedAcceptance,
} from './work-editor-types.js';

export function checkCardForReview(
  host: Pick<EditorRuntime, 'repo' | 'domain' | 'speechProfile'>,
  before: WorkDocument,
  card: ModificationCard,
  accepting: boolean,
) {
  if (card.planError) throw new Error(card.planError);
  const conditions = host.repo.index.cardConditions(card.cardId) ?? {};
  verifyCardConditions({
    domain: host.domain,
    speechProfile: host.speechProfile,
    work: before,
    card,
    conditions,
  });
  const audio = prepareAudio(host.repo, before, proposalOf(card), { conditions, accepting });
  const checked = recheckCardProposal(host.repo.directory, host.domain, card, audio);
  if (checked.status !== 'pending') throw new Error(cardLockMessage(before, checked));
  if (!isDeepStrictEqual(checked.commandContext, card.commandContext))
    throw new Error('待修改的文字或轨道已变化，请重新制卡');
  const next = applyPreparedCard(host.domain, audio, conditions);
  host.domain.resolve(next);
  host.repo.verifyCard(card);
  return { next, audio, conditions };
}

function rewritePublishedScenePaths(next: WorkDocument, stagedFiles: ReadonlySet<string>) {
  if (!stagedFiles.size) return;
  for (const clip of next.tracks.flatMap((t) => t.clips)) {
    for (const { payload } of clip.takes) {
      if (payload.kind === 'custom_scene' && stagedFiles.has(payload.path))
        payload.path = publishedName(payload.path);
    }
  }
}

/** 先在内存中逐张转成可提交的正式作品。每步都保留独立的撤销快照，预检不创建正式文件。 */
function prepareCardAcceptance(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'domain' | 'speechProfile'>,
  before: WorkDocument,
  card: ModificationCard,
  autoAccepted = false,
): PreparedAcceptance {
  const { next, audio, conditions } = checkCardForReview(host, before, card, true);
  rewritePublishedScenePaths(next, new Set(card.stagingScenePaths));
  for (const asset of next.assets) {
    if (audio.staged.has(asset.id) && !asset.location.path.startsWith(VOICE_EXTRACT_PREFIX)) {
      asset.location = {
        kind: 'archived',
        path: `assets/generated/audio-package-${asset.sha256}.wav`,
      };
    }
  }
  const work = WorkDocumentSchema.parse(next);
  const accepted: ModificationCard = {
    ...card,
    ...((conditions.talkingHead || conditions.videoVoices) && {
      commands: audio.proposal.commands,
    }),
    // 只在接受时记录实际方式；撤销、恢复和重开不补写历史卡的缺失值。
    autoAccepted,
    status: 'accepted',
  };
  const step: HistoryStep = {
    work: before,
    cardId: card.cardId,
    conversationId: host.log.state.activeConversationId,
    change: cardChange(before, work, conditions.narration?.generation?.usesWorkDictionary),
  };
  return { work, step, accepted, staged: audio.staged, card };
}

function collectCommitMessages(
  host: EditorRuntime,
  input: CommitWorkInput,
  terminal: ReadonlyMap<string, 'accepted' | 'undone'>,
) {
  const { next, step, reviewed = [] } = input;
  const active = host.log.state;
  const other =
    terminal.size && step.conversationId && step.conversationId !== active.activeConversationId
      ? host.repo.index.messages(step.conversationId)
      : [];
  const messages = [...active.messages, ...other];
  const changed = new Map(reviewed.map((card) => [card.cardId, card]));
  const plans = new Set<string>();
  const cards = sessionCards(messages).map((original) => {
    const status = terminal.get(original.cardId);
    let card = changed.get(original.cardId) ?? original;
    if (status && card.status !== status) card = { ...card, status };
    if (
      card.undoOfCardId &&
      card.status === 'pending' &&
      terminal.get(card.undoOfCardId) === 'undone'
    ) {
      card = { ...card, status: 'withdrawn', withdrawnReason: '原修改已被撤销' };
    } else if (
      !card.undoOfCardId &&
      (card.status === 'pending' || card.status === 'blocked_by_lock')
    ) {
      if (card.plan) plans.add(card.plan.id);
      else card = refreshPendingCard(host, next, card);
    }
    if (card !== original) changed.set(card.cardId, card);
    return card;
  });
  const planDraft = (before: WorkDocument, card: ModificationCard) =>
    projectPlanDraft(host, before, card);
  for (const id of plans)
    refreshPlan({ cards, planId: id, initial: next, project: planDraft, updates: changed });
  return cardMessages(messages, changed);
}

function buildCommitNotice(
  step: HistoryStep,
  direction: CommitWorkInput['direction'],
  terminal: ReadonlyMap<string, 'accepted' | 'undone'>,
  updates: readonly ChatMessage[],
): { conversationId: string; message: ChatMessage } | undefined {
  // 新记录随审阅意图一起恢复。已删除或清空的会话不因快捷键操作被重建。
  const target = step.undoOfCardId ?? (direction !== 'edit' ? step.cardId : undefined);
  const { conversationId } = step;
  if (
    !conversationId ||
    !target ||
    !updates.some((m) => m.items.some((i) => i.kind === 'modification' && i.card.cardId === target))
  )
    return undefined;
  const label = terminal.get(target) === 'undone' ? '已撤销' : '已恢复';
  return {
    conversationId,
    message: {
      id: randomUUID(),
      role: 'system',
      createdAt: new Date().toISOString(),
      items: [{ kind: 'text', text: label + ' ' + formatShortCardId(target) }],
    },
  };
}

function syncCommittedMessagesOnError(host: EditorRuntime, updates: readonly ChatMessage[]) {
  const active = host.log.state;
  host.endPreview();
  for (const message of updates) {
    if (active.messages.some((m) => m.id === message.id)) host.log.applyMessageInMemory(message);
  }
  host.undoReasons.clear();
  host.changed();
}

/** 同一提交点保存作品、卡状态和会话记录。切换对话后用快捷键也要更新原对话的卡。 */
export function commitWorkDocument(host: EditorRuntime, input: CommitWorkInput) {
  const { next, step, direction, reviewed = [], audio } = input;
  host.domain.resolve(next);
  const forward = direction !== 'undo';
  const terminal = new Map<string, 'accepted' | 'undone'>();
  if (step.cardId) terminal.set(step.cardId, forward ? 'accepted' : 'undone');
  if (step.undoOfCardId) terminal.set(step.undoOfCardId, forward ? 'undone' : 'accepted');
  const updates = collectCommitMessages(host, input, terminal);
  const notice = buildCommitNotice(step, direction, terminal, updates);
  const active = host.log.state;
  const before = host.repo.work;
  try {
    host.repo.save(next, {
      messages: updates,
      card: reviewed.length ? reviewed : undefined,
      notice,
      audio,
    });
  } catch (error) {
    // 清单已替换时不能再往新作品上重放旧试看。挂起后续写入，快照仍可供工作台安全读取。
    if (host.repo.work !== before) syncCommittedMessagesOnError(host, updates);
    throw error;
  }
  for (const message of updates) {
    const i = active.messages.findIndex((m) => m.id === message.id);
    if (i >= 0) active.messages[i] = message;
  }
  if (notice && step.conversationId === active.activeConversationId)
    active.messages.push(notice.message);
  host.undoReasons.clear();
  host.endPreview();
}

/** 每张走同一套预检，整组只提交一次。原子替换前失败则回收新建音频，之后由审阅意图恢复全部卡。 */
export function acceptCardBatch(
  host: EditorRuntime,
  cards: ModificationCard[],
  autoAccepted = false,
) {
  const before = host.repo.work;
  let next = before;
  const completed = new Set<string>();
  const batch = cards.map((card) =>
    checkPlanCard(card, () => {
      const missing = card.plan?.dependsOn.find(
        (id) => !completed.has(id) && host.log.card(id).card.status !== 'accepted',
      );
      if (missing) throw new Error('需先接受 ' + formatShortCardId(missing));
      const prepared = prepareCardAcceptance(host, next, card, autoAccepted);
      next = prepared.work;
      completed.add(card.cardId);
      return prepared;
    }),
  );
  const first = batch[0];
  if (!first) throw new Error('方案没有待审卡');
  const archives: ReviewAudio['archives'] = [];
  try {
    for (const item of batch)
      checkPlanCard(item.card, () => archiveCardAudio(host.repo.directory, item, archives));
    commitWorkDocument(host, {
      next,
      step: first.step,
      direction: 'edit',
      reviewed: batch.map((item) => item.accepted),
      audio: { archives, drafts: cards.flatMap((c) => [...cardAudioIds(c)]) },
    });
  } catch (error) {
    if (host.repo.work === before) settleAudio(host.repo.directory, archives, true);
    throw error;
  }
  host.undoStack.push(...batch.map((item) => item.step));
  host.redoStack = [];
  host.changed();
}

export function saveCardRevisions(host: EditorRuntime, updates: Map<string, ModificationCard>) {
  const { messages, activeConversationId } = host.log.state;
  const changed = cardMessages(messages, updates);
  host.repo.index.transaction(() => {
    for (const msg of changed) host.repo.index.saveMessage(msg, activeConversationId);
  });
  for (const msg of changed) host.log.applyMessageInMemory(msg);
}

/** 级联失效与起因在同一个索引事务中落盘，成功后才释放所有失效卡的草稿。 */
export function reviseSingleCard(
  host: EditorRuntime,
  card: ModificationCard,
  revision?: { prefix?: ProposalBase | undefined; projected?: WorkDocument | undefined },
) {
  if (host.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const updates = new Map([[card.cardId, card]]);
  const { messages } = host.log.state;
  if (card.plan) {
    const planRevision =
      revision?.prefix && revision.projected
        ? { target: card, prefix: { work: revision.projected, changes: revision.prefix.changes } }
        : { target: card };
    refreshPlan({
      cards: sessionCards(messages),
      planId: card.plan.id,
      initial: host.repo.work,
      project: (before, item) => projectPlanDraft(host, before, item),
      updates,
      revision: planRevision,
    });
  }
  saveCardRevisions(host, updates);
  if (card.status !== 'pending' || card.plan) host.endAffectedPreview(card);
  else if (host.preview?.target.cardId === card.cardId && revision?.projected)
    host.preview.work = revision.projected;
  host.repo.index.releaseCardFiles(
    [...updates.values()].filter((c) => c.status === 'withdrawn' || c.status === 'rejected'),
  );
  host.changed();
}

/** 重新进入会话时，其他会话可能已经改动作品。按当前正式基线刷新，保留原审阅条件。 */
export function refreshAllPlans(host: EditorRuntime) {
  const { messages } = host.log.state;
  const cards = sessionCards(messages);
  const changed = new Map<string, ModificationCard>();
  const ids = new Set(
    cards.flatMap((c) =>
      c.plan && (c.status === 'pending' || c.status === 'blocked_by_lock') ? [c.plan.id] : [],
    ),
  );
  for (const card of cards) {
    if (
      card.plan ||
      card.undoOfCardId ||
      (card.status !== 'pending' && card.status !== 'blocked_by_lock')
    )
      continue;
    const refreshed = refreshPendingCard(host, host.repo.work, card);
    if (refreshed !== card) changed.set(card.cardId, refreshed);
  }
  const planDraft = (before: WorkDocument, card: ModificationCard) =>
    projectPlanDraft(host, before, card);
  for (const id of ids)
    refreshPlan({
      cards,
      planId: id,
      initial: host.repo.work,
      project: planDraft,
      updates: changed,
    });
  if (!changed.size) return;
  saveCardRevisions(host, changed);
  for (const card of changed.values()) host.endAffectedPreview(card);
  host.changed();
}
