import {
  EditProposalSchema,
  ModificationCardSchema,
  ProposedCommandSchema,
  PublishedScenePathSchema,
  TunableParamSchema,
  WorkDocumentSchema,
  type EditProposal,
  type ModificationCard,
  type ResolvedTimeline,
  type TunableParam,
  type WorkDocument,
} from '@linetest/contracts';
import { commandLockConflicts, type LockConflict } from './command-locks.js';
import { executeProjectedCommand } from './command-executor.js';
import { applyCommandToCopy } from './command-draft.js';
import { resolveTimeline, type ProjectedWork } from './timeline-resolver.js';

/** 每处冲突关联本卡的命令序号，供审阅界面准确标红。 */
export interface ProposalLockConflict extends LockConflict {
  commandIndex: number;
}

/** 按卡内顺序检查。前一条命令可以移动切点、切换候选或新增后续命令依赖的目标。 */
function inspectProposal(work: WorkDocument, proposal: EditProposal, validateTargets: boolean) {
  const conflicts: ProposalLockConflict[] = [];
  let draft = work;
  for (const [commandIndex, command] of proposal.commands.entries()) {
    let next: ProjectedWork | null = null;
    try {
      next = applyCommandToCopy(draft, ProposedCommandSchema.parse(command));
    } catch (cause) {
      // 复核旧卡时目标可能已移除。保留直接定稿冲突，后续命令仍从最近一次有效草稿复核。
      if (validateTargets) throw cause;
    }
    const locks = commandLockConflicts(draft, command, next);
    conflicts.push(...locks.map((conflict) => ({ commandIndex, ...conflict })));
    if (next) draft = next;
  }
  return conflicts;
}

/** 按当前作品及本卡顺序报告冲突，保留受阻的命令序号与具体定稿元素。 */
export function evaluateProposalLocks(
  work: WorkDocument,
  proposal: EditProposal,
): ProposalLockConflict[] {
  return inspectProposal(work, proposal, false);
}

function refreshStatus(
  work: WorkDocument,
  card: ModificationCard,
  validateTargets = false,
): ModificationCard {
  const status = inspectProposal(work, card, validateTargets).length
    ? 'blocked_by_lock'
    : 'pending';
  return status === card.status ? card : { ...card, status };
}

function project(work: WorkDocument, card: ModificationCard): ProjectedWork {
  return card.commands.reduce(
    (draft, command) => executeProjectedCommand(draft, command, { source: 'agent' }),
    work,
  );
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
    true,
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
  return refreshStatus(work, ModificationCardSchema.parse(draft), true);
}

function pendingProjection(work: WorkDocument, card: ModificationCard): ProjectedWork {
  const parsed = ModificationCardSchema.parse(card);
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
  for (const track of draft.tracks) {
    for (const clip of track.clips) {
      for (const { payload } of clip.takes) {
        if (payload.kind !== 'custom_scene') continue;
        const path = promoted.get(payload.path);
        if (path) payload.path = path;
      }
    }
  }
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
