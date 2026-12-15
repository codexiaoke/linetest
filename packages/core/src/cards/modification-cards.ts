import {
  variableChangeSummary,
  variableAffectedClips,
  EditProposalSchema,
  ModificationCardSchema,
  PublishedScenePathSchema,
  TunableParamSchema,
  WorkDocumentSchema,
  type EditProposal,
  type ModificationCard,
  type ResolvedTimeline,
  type TunableParam,
  type WorkDocument,
} from '@linetest/contracts';
import { changedLockedValues } from '../commands/command-locks.js';
import { executeProjectedCommand } from '../commands/command-executor.js';
import { resolveTimeline, type ProjectedWork } from '../timeline/timeline-resolver.js';
import { locateClip } from '../timeline/work-lookup.js';
import {
  assertCommandBase,
  assertFinalCuts,
  evaluateProposalLocks,
  inspectProposal,
} from './card-inspection.js';

export {
  assertCardRestoreLocks,
  assertCutBase,
  assertEditBaseText,
  assertVariableBase,
  blockedProposalDraft,
  evaluateProposalLocks,
  resolvedCardAnchors,
  type ProposalLockConflict,
} from './card-inspection.js';

function mergeRefreshContext(
  card: ModificationCard,
  context: NonNullable<ModificationCard['commandContext']>,
  mode: 'create' | 'tune' | 'refresh',
): ModificationCard['commandContext'] {
  if (mode !== 'refresh') return context;
  // 复核只更新变量的实时影响范围，旧的正文、变量和精华版基线始终按命令序号保留。
  return card.commandContext?.map((item) => {
    const affectedClips = context.find((c) => c.commandIndex === item.commandIndex)?.affectedClips;
    return affectedClips ? { ...item, affectedClips } : item;
  });
}

function resolveRefreshedSummary(
  card: ModificationCard,
  context: NonNullable<ModificationCard['commandContext']>,
  mode: 'create' | 'tune' | 'refresh',
): string {
  if (card.commands.length !== 1) return card.summary;
  const first = card.commands[0];
  if (first?.type === 'set_variable') {
    return variableChangeSummary(first.variable, context[0]?.affectedClips ?? []);
  }
  return mode !== 'refresh' ? (context[0]?.cutSummary ?? card.summary) : card.summary;
}

function refreshStatus(
  work: WorkDocument,
  card: ModificationCard,
  mode: 'create' | 'tune' | 'refresh' = 'refresh',
): ModificationCard {
  const { conflicts, context, stale } = inspectProposal(
    work,
    card,
    mode !== 'refresh',
    mode === 'create' ? undefined : card,
  );
  const status = conflicts.length ? 'blocked_by_lock' : 'pending';
  const commandContext = mergeRefreshContext(card, context, mode);
  const summary = resolveRefreshedSummary(card, context, mode);
  const refreshed: ModificationCard = { ...card, status, summary };
  if (commandContext?.length) refreshed.commandContext = commandContext;
  if (stale) refreshed.planError = stale;
  else if (!card.plan) delete refreshed.planError;
  return refreshed;
}

function project(work: WorkDocument, card: ModificationCard): ProjectedWork {
  const projected = card.commands.reduce((draft, command, index) => {
    assertCommandBase(draft, card, index);
    return executeProjectedCommand(
      draft,
      command,
      { source: 'agent' },
      index === card.commands.length - 1,
    );
  }, work);
  assertFinalCuts(projected, card);
  for (const { clipId } of changedLockedValues(work, projected))
    throw new Error('编辑触碰定稿锁，片段：' + (locateClip(work, clipId).clip.title || clipId));
  return projected;
}

/** 验证提案、控件绑定和编辑目标；定稿冲突生成可随解锁恢复的待审卡。 */
export function createModificationCard(
  work: WorkDocument,
  cardId: string,
  proposal: EditProposal,
): ModificationCard {
  const parsed = EditProposalSchema.parse(proposal);
  return refreshStatus(
    work,
    ModificationCardSchema.parse({ ...parsed, cardId, status: 'pending' }),
    'create',
  );
}

function requireOpen(card: ModificationCard): void {
  if (card.status !== 'pending' && card.status !== 'blocked_by_lock')
    throw new Error('修改卡已结束审阅');
}

function setBoundValue(command: unknown, param: TunableParam): void {
  let parent = command;
  for (const [index, key] of param.fieldPath.entries()) {
    if (
      !parent ||
      typeof parent !== 'object' ||
      !Object.hasOwn(parent, key) ||
      (Array.isArray(parent) && typeof key !== 'number')
    )
      throw new Error('控件绑定字段不存在');
    const fields = parent as Record<string | number, unknown>;
    if (index === param.fieldPath.length - 1) fields[key] = param.value;
    else parent = fields[key];
  }
}

/** 在卡的副本上校验并写入绑定值；命令、暂存清单和所有控件仍须满足提案契约。 */
export function tuneModificationCard(
  work: WorkDocument,
  card: ModificationCard,
  paramId: string,
  value: TunableParam['value'],
): ModificationCard {
  requireOpen(card);
  const draft = ModificationCardSchema.parse(card);
  const param = draft.tunableParams.find((entry) => entry.id === paramId);
  if (!param) throw new Error(`找不到可调参数 ${paramId}`);
  const tuned = TunableParamSchema.parse({ ...param, value });
  setBoundValue(draft.commands[tuned.commandIndex], tuned);
  draft.tunableParams = draft.tunableParams.map((entry) =>
    entry.commandIndex === tuned.commandIndex &&
    entry.fieldPath.length === tuned.fieldPath.length &&
    entry.fieldPath.every((key, index) => key === tuned.fieldPath[index])
      ? TunableParamSchema.parse({ ...entry, value })
      : entry,
  );
  return refreshStatus(work, ModificationCardSchema.parse(draft), 'tune');
}

/** 受锁的散卡和方案卡统一点名片段，候选删除与切换没有变量影响表时按提案复核。 */
export function cardLockMessage(work: WorkDocument, card: ModificationCard) {
  const names = variableAffectedClips(card)
    .filter((c) => c.locked)
    .map((c) => c.title || c.id);
  if (!names.length) {
    const ids = new Set(evaluateProposalLocks(work, card).map((c) => c.clipId));
    for (const clip of work.tracks.flatMap((track) => track.clips)) {
      if (ids.has(clip.id)) names.push(clip.title || clip.id);
    }
  }
  return '定稿锁阻挡了修改' + (names.length ? '：' + names.join('、') : '');
}

function pendingProjection(work: WorkDocument, card: ModificationCard): ProjectedWork {
  const parsed = ModificationCardSchema.parse(card);
  if (parsed.undoOfCardId) throw new Error('撤销卡必须由宿主核对修改历史');
  if (parsed.status === 'blocked_by_lock') throw new Error(cardLockMessage(work, parsed));
  if (parsed.status !== 'pending') throw new Error('只有待审且未受定稿锁阻挡的卡可以执行');
  return project(work, parsed);
}

/** 从调用时的正式作品开始试看，暂存路径只存在于返回的投影中。 */
export function previewModificationCard(
  work: WorkDocument,
  card: ModificationCard,
): { work: ProjectedWork; timeline: ResolvedTimeline } {
  const preview = pendingProjection(work, card);
  return { work: preview, timeline: resolveTimeline(preview) };
}

function rewritePromotedScenePaths(
  draft: ProjectedWork,
  promoted: ReadonlyMap<string, string>,
): void {
  for (const clip of draft.tracks.flatMap((track) => track.clips)) {
    for (const { payload } of clip.takes) {
      if (payload.kind !== 'custom_scene') continue;
      const path = promoted.get(payload.path);
      if (path) payload.path = path;
    }
  }
}

/** 宿主完成文件转正后提供路径映射；每个引用均经正式路径和整份作品契约校验。 */
export function acceptModificationCard(
  work: WorkDocument,
  card: ModificationCard,
  promotedScenePaths: Readonly<Record<string, string>> = {},
): WorkDocument {
  const draft = pendingProjection(work, card);
  const promoted = new Map(
    card.stagingScenePaths.map((path) => {
      if (!Object.hasOwn(promotedScenePaths, path)) throw new Error(`暂存画面缺少转正路径 ${path}`);
      return [path, PublishedScenePathSchema.parse(promotedScenePaths[path])] as const;
    }),
  );
  rewritePromotedScenePaths(draft, promoted);
  return WorkDocumentSchema.parse(draft);
}

/** 结束本卡审阅，拒绝不触碰作品或其他卡，也允许丢弃受锁阻挡的提案。 */
export function rejectModificationCard(card: ModificationCard): ModificationCard {
  requireOpen(card);
  return ModificationCardSchema.parse({ ...card, status: 'rejected' });
}

/** 将未决修改卡标记为已被新版卡取代；仅令旧卡失效，绝不修改作品状态。 */
export function supersedeModificationCard(
  card: ModificationCard,
  supersededByCardId: string,
): ModificationCard {
  requireOpen(card);
  if (card.cardId === supersededByCardId) throw new Error('修改卡不能取代自身');
  return ModificationCardSchema.parse({
    ...card,
    status: 'superseded',
    supersededByCardId,
  });
}

/** 将未决修改卡标记为已撤回并记录原因；仅令卡片失效，绝不修改作品状态。 */
export function withdrawModificationCard(card: ModificationCard, reason: string): ModificationCard {
  requireOpen(card);
  const trimmed = reason.trim();
  if (!trimmed) throw new Error('撤回原因不能为空');
  return ModificationCardSchema.parse({
    ...card,
    status: 'withdrawn',
    withdrawnReason: trimmed,
  });
}

/** 创作者改变定稿状态后仅重算未决卡，已接受、拒绝、被取代或已撤回的结果保持终态。 */
export function reconcilePendingCards(
  work: WorkDocument,
  cards: readonly ModificationCard[],
): ModificationCard[] {
  return cards.map((card) =>
    card.status === 'pending' || card.status === 'blocked_by_lock'
      ? refreshStatus(work, card)
      : card,
  );
}

/** 只有仍可审阅的卡参与投影。被取代卡留在原消息上，顺序以宿主分配的位置为准。 */
export function pendingPlanCards(cards: readonly ModificationCard[], planId: string) {
  return cards
    .filter(
      (card) =>
        card.plan?.id === planId &&
        (card.status === 'pending' || card.status === 'blocked_by_lock'),
    )
    .sort((a, b) => (a.plan?.index ?? 0) - (b.plan?.index ?? 0));
}
