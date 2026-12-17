import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  formatShortCardId,
  type ModificationCard,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import {
  assertCutBase,
  assertEditBaseText,
  assertVariableBase,
  pendingPlanCards,
} from '@linetest/core';
import { sha256 } from '../../../infra/media/scene-files.js';
import type { WorkDomainPort } from '../../../infra/ports.js';
import { assertTemplateSources } from '../../templates/index.js';
import { projectCardUndo } from '../cards/card-history.js';
import { sessionCards } from '../cards/card-plans.js';
import type { SessionLog } from '../storage/session-log.js';
import type { WorkRepository } from '../storage/work-repository.js';
import {
  TERMINAL_STATUS_LABELS,
  UNDO_CARD_MESSAGE,
  type EditorRuntime,
  type PreparedAudio,
} from './work-editor-types.js';

export function assertCardReviewable(card: ModificationCard) {
  if (card.status === 'pending' || card.status === 'blocked_by_lock') return;
  if (card.status === 'superseded') throw new Error('修改卡已被取代，无法审阅');
  if (card.status === 'withdrawn') throw new Error('修改卡已撤回，无法审阅');
  throw new Error('修改卡已审阅');
}

export function computeReviewVersion(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'workVersions'>,
  cards: readonly ModificationCard[],
  work = host.repo.work,
): string {
  const version = host.workVersions.get(work) ?? randomUUID();
  host.workVersions.set(work, version);
  return sha256(
    JSON.stringify([
      version,
      host.log.state.activeConversationId,
      cards.map((card) => [card, host.repo.index.cardConditions(card.cardId)]),
    ]),
  );
}

/** 散卡批量操作仍逐张提交。只承认从用户点击时起连续接受的指定散卡，不能自动刷新旧请求。 */
export function verifyReviewVersion(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'workVersions' | 'undoStack'>,
  input: { card: ModificationCard; version: string; acceptedBefore: readonly string[] },
) {
  const { card, version, acceptedBefore } = input;
  const stale = new Error('修改卡或作品已变化，请重新审阅');
  if (card.plan) {
    const cards = pendingPlanCards(sessionCards(host.log.state.messages), card.plan.id);
    if (version !== computeReviewVersion(host, cards)) throw stale;
    return;
  }
  const steps = acceptedBefore.length ? host.undoStack.slice(-acceptedBefore.length) : [];
  if (
    steps.length !== acceptedBefore.length ||
    steps.some(
      (step, i) =>
        !step.cardId ||
        step.cardId !== acceptedBefore[i] ||
        step.conversationId !== host.log.state.activeConversationId ||
        host.log.card(step.cardId).card.plan,
    )
  )
    throw stale;
  if (version !== computeReviewVersion(host, [card], steps[0]?.work)) throw stale;
  // 即使同批内也不能把对旧片段的操作应用到已改写或同 ID 重建的新对象上。
  if (
    steps.length &&
    card.commands.some(
      (command) =>
        'clipId' in command && steps.some((step) => step.change?.clips.has(command.clipId)),
    )
  )
    throw stale;
}

export function projectSessionUndo(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'undoStack'>,
  id: string,
): WorkDocument {
  const { card } = host.log.card(id);
  if (card.undoOfCardId) throw new Error(UNDO_CARD_MESSAGE);
  if (card.status === 'undone') throw new Error('这张修改已撤销');
  if (card.status !== 'accepted') throw new Error('只能撤销已接受的修改');
  return projectCardUndo(host.undoStack, host.repo.work, id);
}

/** 仅在工作台快照上投影撤销资格。作品变更后失效，流式对话广播期间复用检查结果。 */
export function buildReviewSession(
  host: Pick<EditorRuntime, 'repo' | 'log' | 'workVersions' | 'undoStack' | 'undoReasons'>,
) {
  const state = host.log.state;
  const all = sessionCards(state.messages);
  const versions = new Map<string, string>();
  const blocked = new Map<string, string>();
  for (const { plan, status } of all) {
    if (!plan || (status !== 'pending' && status !== 'blocked_by_lock') || versions.has(plan.id))
      continue;
    const members = pendingPlanCards(all, plan.id);
    versions.set(plan.id, computeReviewVersion(host, members));
    for (const card of members) {
      const dependency = card.plan?.dependsOn.find((id) => blocked.has(id));
      if (card.status === 'blocked_by_lock' || card.planError)
        blocked.set(card.cardId, card.planError ?? '涉及已定稿的片段或元素');
      else if (dependency)
        blocked.set(
          card.cardId,
          '需先处理 ' + formatShortCardId(dependency) + '：' + blocked.get(dependency),
        );
    }
  }
  const projectCardItem = (card: ModificationCard): ModificationCard => {
    let next = card;
    if (next.status === 'pending' || next.status === 'blocked_by_lock') {
      const reviewVersion = next.plan
        ? versions.get(next.plan.id)
        : computeReviewVersion(host, [next]);
      next = { ...next, reviewVersion };
      if (next.status === 'pending' && !next.planError && blocked.has(next.cardId))
        next.previewBlockedReason = blocked.get(next.cardId);
      if (!next.undoOfCardId) return next;
    }
    if (next.undoOfCardId ? next.status !== 'pending' : next.status !== 'accepted') return next;
    const id = next.undoOfCardId ?? next.cardId;
    if (!host.undoReasons.has(id)) {
      try {
        projectSessionUndo(host, id);
        host.undoReasons.set(id, undefined);
      } catch (error) {
        host.undoReasons.set(id, error instanceof Error ? error.message : '无法撤销这张修改');
      }
    }
    return { ...next, undoBlockedReason: host.undoReasons.get(id) };
  };
  const messages = state.messages.map((message) => {
    // 无修改卡的消息没有审阅投影，保留引用以便流式追加时复用已校验的历史消息。
    if (!message.items.some((item) => item.kind === 'modification')) return message;
    const items = message.items.map((item) =>
      item.kind === 'modification' ? { ...item, card: projectCardItem(item.card) } : item,
    );
    return { ...message, items };
  });
  return { ...state, messages };
}

/**
 * 校验目标属于当前作品当前会话；只有撤回工具可对已接受卡发起撤销审阅。
 * 支持完整 cardId 或 8 位短 ID（可带 `#` 前缀），短 ID 匹配多张卡时直接拒绝。
 */
export function resolveOpenCardEntry(
  repo: WorkRepository,
  log: SessionLog,
  cardRef: string,
  action: 'supersede' | 'withdraw',
) {
  const verb = action === 'supersede' ? '取代' : '撤回';
  const entry = log.resolveCard(cardRef, (normalized) => {
    const inOtherConversation = repo.index
      .messages()
      .flatMap(({ items }) => items)
      .some(
        (item) =>
          item.kind === 'modification' &&
          (item.card.cardId === normalized ||
            (normalized.length === 8 &&
              item.card.cardId.slice(0, 8).toLowerCase() === normalized.toLowerCase())),
      );
    if (inOtherConversation) throw new Error(`修改卡 ${cardRef} 不属于当前会话，无法${verb}`);
  });
  const { status } = entry.card;
  if (action === 'withdraw' && entry.card.undoOfCardId) throw new Error(UNDO_CARD_MESSAGE);
  if (action === 'withdraw' && status === 'accepted') return entry;
  if (status !== 'pending' && status !== 'blocked_by_lock') {
    throw new Error(
      `修改卡 ${formatShortCardId(entry.card.cardId)} ${TERMINAL_STATUS_LABELS[status]}，无法${verb}`,
    );
  }
  return entry;
}

/** 同一会话内通过 supersedesCardId 明确取代旧卡时，允许接管旧卡暂存；其余冲突直接拒绝。 */
export function assertNoStagingConflict(
  repo: WorkRepository,
  log: SessionLog,
  stagingScenePaths: readonly string[],
  supersedeCardId?: string,
) {
  if (!stagingScenePaths.length) return;
  const otherOwners = new Map<string, ModificationCard>();
  for (const pending of repo.index.pendingCards()) {
    if (supersedeCardId && pending.cardId === supersedeCardId) continue;
    for (const path of pending.stagingScenePaths) {
      if (!otherOwners.has(path)) otherOwners.set(path, pending);
    }
  }
  const conflictPath = stagingScenePaths.find((path) => otherOwners.has(path));
  if (!conflictPath) return;
  const owner = otherOwners.get(conflictPath);
  if (!owner) throw new Error('暂存文件已关联待审卡');
  const shortId = formatShortCardId(owner.cardId);
  const inCurrentSession = log.state.messages.some((message) =>
    message.items.some((item) => item.kind === 'modification' && item.card.cardId === owner.cardId),
  );
  throw new Error(
    inCurrentSession
      ? `暂存文件已关联待审卡 ${shortId}，可用 supersedesCardId 取代 ${shortId} 以接管该暂存文件`
      : `暂存文件已关联待审卡 ${shortId}（位于其他会话），无法直接引用`,
  );
}

/** IPC 已限制命令种类。素材授权只允许改状态，且直接插片不能绕过修改卡引入未经审阅的自定义画面路径。 */
export function assertReviewCommandsAllowed(work: WorkDocument, commands: readonly WorkCommand[]) {
  const existingScenePaths = new Set(
    work.tracks
      .flatMap((track) => track.clips)
      .flatMap((clip) => clip.takes)
      .flatMap((take) => (take.payload.kind === 'custom_scene' ? [take.payload.path] : [])),
  );
  for (const command of commands) {
    if (command.type === 'update_asset') {
      const original = work.assets.find((a) => a.id === command.asset.id);
      if (
        !original ||
        !isDeepStrictEqual(
          { ...original, licenseStatus: command.asset.licenseStatus },
          command.asset,
        )
      )
        throw new Error('工作台只能修改已登记素材的授权状态');
    } else if (command.type === 'add_clip') {
      const hasNewScene = command.clip.takes.some(
        (take) =>
          take.payload.kind === 'custom_scene' && !existingScenePaths.has(take.payload.path),
      );
      if (hasNewScene) throw new Error('新增自定义画面须通过导演修改卡审阅');
    }
  }
}

/** 按同卡内命令顺序试算当前正文、变量和精华版。过期时保留原提示，不把新稿当作基线。 */
export function recheckCardProposal(
  directory: string,
  domain: WorkDomainPort,
  card: ModificationCard,
  audio: PreparedAudio,
) {
  assertTemplateSources(directory, audio.work, audio.proposal);
  const checked = domain.propose(audio.work, audio.proposal);
  for (const item of checked.commandContext ?? []) {
    if (item.baseText !== undefined) assertEditBaseText(card, item.commandIndex, item.baseText);
    if (item.baseCut !== undefined) assertCutBase(card, item.commandIndex, item.baseCut);
    if (item.baseVariable !== undefined)
      assertVariableBase(card, item.commandIndex, item.baseVariable);
  }
  return checked;
}
