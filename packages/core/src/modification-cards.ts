import {
  clipVariableReferences,
  variableChangeSummary,
  variableAffectedClips,
  EditProposalSchema,
  ModificationCardSchema,
  ProposedCommandSchema,
  PublishedScenePathSchema,
  TunableParamSchema,
  WorkDocumentSchema,
  WorkCutSchema,
  type EditProposal,
  type ModificationCard,
  type ResolvedTimeline,
  type TunableParam,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import {
  commandLockConflicts,
  indirectLockConflicts,
  variableLockConflicts,
  type LockConflict,
} from './command-locks.js';
import { executeProjectedCommand } from './command-executor.js';
import { applyCommandToCopy } from './command-draft.js';
import { describeCut } from './cuts.js';
import { clipAnchors } from './clip-window.js';
import { cueOffset, resolveTimeline, type ProjectedWork } from './timeline-resolver.js';
import { locateClip } from './work-lookup.js';

/** 每处冲突关联本卡的命令序号，供审阅界面准确标红。 */
export interface ProposalLockConflict extends LockConflict {
  commandIndex: number;
}

/** 基线以制卡时每条命令执行前的正文为准，重算定稿锁、调参和切换对话都不得改写。 */
export function assertEditBaseText(card: ModificationCard, commandIndex: number, text: string) {
  const base = card.commandContext?.find((c) => c.commandIndex === commandIndex)?.baseText;
  if (base !== undefined && base !== text) throw new Error('这段文字在提卡后被改过，请重新制卡');
}

/** 同一清单只允许基于制卡时所见版本覆盖或删除，其他清单的改动不影响本卡。 */
export function assertCutBase(
  card: ModificationCard,
  commandIndex: number,
  current: WorkCut | null,
) {
  const base = card.commandContext?.find((c) => c.commandIndex === commandIndex)?.baseCut;
  if (JSON.stringify(base) !== JSON.stringify(current && WorkCutSchema.parse(current)))
    throw new Error('精华版在提卡后已变化，请重新制卡');
}

/** 只提示整张卡执行完仍然失效的跨轨挂靠，同名具名节点仍可提供有效位置。 */
function lostAnchorWarning(work: ProjectedWork, targetId: string, removed: Set<string>) {
  const source = work.tracks.find((track) => track.clips.some((c) => c.id === targetId));
  const target = source?.clips.find((c) => c.id === targetId);
  if (!target) return;
  const titles: string[] = [];
  let count = 0;
  for (const track of work.tracks) {
    if (track === source) continue;
    for (const clip of track.clips) {
      if (clip.locks.locked) continue;
      const previous = count;
      for (const { anchor, elementId, targetElementId } of clipAnchors(clip)) {
        if (anchor.targetClipId !== targetId || !removed.has(anchor.cueId)) continue;
        if (clip.locks.elementIds.some((id) => id === elementId || id === targetElementId))
          continue;
        if (cueOffset(target, anchor.cueId) === undefined) count++;
      }
      if (count > previous) titles.push('「' + (clip.title || '未命名片段') + '」');
    }
  }
  if (count) return `有 ${count} 个元素挂在被删的词上，接受后会失去挂靠（${titles.join('、')}）`;
}

/** 按卡还原不能绕过片段定稿或跨轨时间、音量保护。新加的元素锁由宿主比对接受基线。 */
export function assertCardRestoreLocks(
  work: WorkDocument,
  next: WorkDocument,
  targets: ReadonlySet<string>,
) {
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      if (targets.has(clip.id) && clip.locks.locked) throw new Error('定稿锁阻挡了撤销');
    }
  }
  // 还原变量只改数据表，不产生片段写入；须另查接受后加上的定稿锁。
  const values = new Map(next.variables?.map(({ id, value }) => [id, value]));
  for (const variable of work.variables ?? []) {
    if (values.get(variable.id) === variable.value) continue;
    for (const { clipId } of variableLockConflicts(work, variable.id))
      throw new Error('定稿锁阻挡了撤销，片段：' + (locateClip(work, clipId).clip.title || clipId));
  }
  if (!indirectLockConflicts(work, next, true).next().done) throw new Error('定稿锁阻挡了撤销');
}

/** 按卡内顺序检查。前一条命令可以移动切点、切换候选或新增后续命令依赖的目标。 */
function inspectProposal(work: WorkDocument, proposal: EditProposal, validateTargets: boolean) {
  const conflicts: ProposalLockConflict[] = [];
  const context: NonNullable<ModificationCard['commandContext']> = [];
  const losses: { item: (typeof context)[number]; clipId: string; removed: Set<string> }[] = [];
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
    // 比较每一步的真实结果，包含本卡前面刚加的候选；只改副文不会误报失去配音。
    if (next && command.type === 'edit_take') {
      const { clip } = locateClip(draft, command.clipId);
      const payload = clip.takes.find((t) => t.id === command.takeId)?.payload;
      const edited = locateClip(next, command.clipId).clip.takes.find(
        (t) => t.id === command.takeId,
      )?.payload;
      if (payload?.kind === 'narration' && edited?.kind === 'narration') {
        const item = {
          commandIndex,
          baseText: payload.text,
          ...(payload.secondaryText !== undefined && { secondaryText: payload.secondaryText }),
          ...(payload.assetId &&
            !edited.assetId && {
              audioWarning: `「${clip.title || '这段台词'}」改字后与原配音不符，会解除配音关联，需重新配音。原录音仍在素材库。`,
            }),
        };
        context.push(item);
        if (clip.activeTakeId === command.takeId && edited.words.length < payload.words.length) {
          const removed = new Set(payload.words.map((w) => w.id));
          for (const word of edited.words) removed.delete(word.id);
          losses.push({ item, clipId: clip.id, removed });
        }
      }
    }
    if (next && (command.type === 'set_cut' || command.type === 'remove_cut')) {
      const id = command.type === 'set_cut' ? command.cut.id : command.cutId;
      const existing = draft.cuts?.find((c) => c.id === id);
      const baseCut = existing ? WorkCutSchema.parse(existing) : null;
      const cutSummary =
        command.type === 'set_cut'
          ? describeCut(command.cut, !!baseCut)
          : '删除精华版「' + baseCut?.title + '」';
      context.push({ commandIndex, cutSummary, baseCut });
    }
    if (next && command.type === 'remove_variable')
      context.push({
        commandIndex,
        variableLabel: draft.variables?.find((v) => v.id === command.variableId)?.label,
      });
    if (next && command.type === 'remove_track')
      context.push({
        commandIndex,
        trackTitle: draft.tracks.find((t) => t.id === command.trackId)?.title,
      });
    if (next) draft = next;
  }
  // 同卡可以先建变量再加引用，计数以整卡执行后的片段为准，每个片段只列一次。
  for (const [commandIndex, command] of proposal.commands.entries()) {
    if (command.type !== 'set_variable') continue;
    const locked = new Set(
      conflicts.filter((c) => c.commandIndex === commandIndex).map((c) => c.clipId),
    );
    const affectedClips = draft.tracks
      .flatMap((track) => track.clips)
      .filter((clip) =>
        Array.from(clipVariableReferences(clip)).some((ref) => ref.id === command.variable.id),
      )
      .map(({ id, title }) => ({ id, title, locked: locked.has(id) }));
    context.push({ commandIndex, affectedClips });
  }
  for (const { item, clipId, removed } of losses) {
    const warning = lostAnchorWarning(draft, clipId, removed);
    if (warning) item.anchorWarning = warning;
  }
  return { conflicts, context, draft };
}

/** 按当前作品及本卡顺序报告冲突，保留受阻的命令序号与具体定稿元素。 */
export function evaluateProposalLocks(
  work: WorkDocument,
  proposal: EditProposal,
): ProposalLockConflict[] {
  return inspectProposal(work, proposal, false).conflicts;
}

function refreshStatus(
  work: WorkDocument,
  card: ModificationCard,
  validateTargets = false,
): ModificationCard {
  const { conflicts, context } = inspectProposal(work, card, validateTargets);
  const status = conflicts.length ? 'blocked_by_lock' : 'pending';
  const first = card.commands[0];
  if (card.commands.length === 1 && first?.type === 'set_variable')
    return {
      ...card,
      status,
      summary: variableChangeSummary(first.variable, context[0]?.affectedClips ?? []),
      commandContext: context,
    };
  if (validateTargets && context.length) {
    for (const item of context) {
      if (item.baseText !== undefined) assertEditBaseText(card, item.commandIndex, item.baseText);
      if (item.baseCut !== undefined && card.commandContext)
        assertCutBase(card, item.commandIndex, item.baseCut);
    }
    const summary = card.commands.length === 1 ? context[0]?.cutSummary : undefined;
    return { ...card, status, commandContext: context, summary: summary ?? card.summary };
  }
  // 混合卡复核时只更新变量范围，改字命令的原文基线不能被当前作品覆盖。
  if (context.some((item) => item.affectedClips)) {
    const original = card.commandContext?.filter((item) => !item.affectedClips) ?? [];
    return {
      ...card,
      status,
      commandContext: [...original, ...context.filter((item) => item.affectedClips)],
    };
  }
  return status === card.status ? card : { ...card, status };
}

function project(work: WorkDocument, card: ModificationCard): ProjectedWork {
  return card.commands.reduce((draft, command, index) => {
    if (command.type === 'set_cut' || command.type === 'remove_cut') {
      const id = command.type === 'set_cut' ? command.cut.id : command.cutId;
      assertCutBase(card, index, draft.cuts?.find((c) => c.id === id) ?? null);
    }
    if (command.type === 'edit_take') {
      const { clip } = locateClip(draft, command.clipId);
      const payload = clip.takes.find((take) => take.id === command.takeId)?.payload;
      if (payload?.kind === 'narration') assertEditBaseText(card, index, payload.text);
    }
    return executeProjectedCommand(draft, command, { source: 'agent' });
  }, work);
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
  if (parsed.undoOfCardId) throw new Error('撤销卡必须由宿主核对修改历史');
  if (parsed.status !== 'pending') {
    const names = variableAffectedClips(parsed)
      .filter((c) => c.locked)
      .map((c) => c.title || c.id)
      .join('、');
    throw new Error('只有待审且未受定稿锁阻挡的卡可以执行' + (names ? '：' + names : ''));
  }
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

/** 仅用于计算受锁提案的依赖及后续制卡基线。不能用于试看或提交，两者必须重新执行定稿检查。 */
export function blockedProposalDraft(work: WorkDocument, proposal: EditProposal) {
  return inspectProposal(work, proposal, true).draft;
}
