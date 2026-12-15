import {
  WorkCutSchema,
  WorkVariableSchema,
  type EditProposal,
  type ModificationCard,
  type ProposedCommand,
  type WorkCut,
  type WorkDocument,
  type WorkVariable,
} from '@linetest/contracts';
import {
  changedLockedValues,
  indirectLockConflicts,
  variableLockConflicts,
} from '../commands/command-locks.js';
import { assertCutBounds } from '../timeline/cuts.js';
import { resolveTimeline, type ProjectedWork } from '../timeline/timeline-resolver.js';
import { locateClip } from '../timeline/work-lookup.js';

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

/** 缺少基线的历史卡不能推断原值，新建时的 null 也必须严格匹配。 */
export function assertVariableBase(
  card: ModificationCard,
  commandIndex: number,
  current: WorkVariable | null,
) {
  const base = card.commandContext?.find((c) => c.commandIndex === commandIndex)?.baseVariable;
  if (JSON.stringify(base) !== JSON.stringify(current && WorkVariableSchema.parse(current)))
    throw new Error('变量在提卡后已变化或缺少原值，请重新制卡');
}

function assertEditTakeBase(
  work: ProjectedWork,
  card: ModificationCard,
  index: number,
  command: Extract<ProposedCommand, { type: 'edit_take' }>,
): void {
  const { clip } = locateClip(work, command.clipId);
  const payload = clip.takes.find((take) => take.id === command.takeId)?.payload;
  if (payload?.kind === 'narration') assertEditBaseText(card, index, payload.text);
}

/** 删除目标已消失时也先报基线失效，不把旧卡当成针对当前作品的新提案。 */
export function assertCommandBase(work: ProjectedWork, card: ModificationCard, index: number) {
  const command = card.commands[index];
  if (!command) return;
  if (command.type === 'set_variable' || command.type === 'remove_variable') {
    const id = command.type === 'set_variable' ? command.variable.id : command.variableId;
    assertVariableBase(card, index, work.variables?.find((v) => v.id === id) ?? null);
    return;
  }
  if (command.type === 'set_cut' || command.type === 'remove_cut') {
    const id = command.type === 'set_cut' ? command.cut.id : command.cutId;
    assertCutBase(card, index, work.cuts?.find((c) => c.id === id) ?? null);
    return;
  }
  if (command.type === 'edit_take') assertEditTakeBase(work, card, index, command);
}

/** 同卡后续命令可能缩短原片，只核对本次写入且最终保留的版本。 */
export function assertFinalCuts(work: ProjectedWork, proposal: EditProposal) {
  const ids = new Set(proposal.commands.flatMap((c) => (c.type === 'set_cut' ? [c.cut.id] : [])));
  if (!ids.size) return;
  const timeline = resolveTimeline(work);
  for (const cut of work.cuts ?? []) if (ids.has(cut.id)) assertCutBounds(cut, timeline);
}

/** 按卡还原不能绕过片段定稿或跨轨时间、音量保护。新加的元素锁由宿主比对接受基线。 */
export function assertCardRestoreLocks(
  work: WorkDocument,
  next: WorkDocument,
  targets: ReadonlySet<string>,
) {
  for (const clip of work.tracks.flatMap((track) => track.clips)) {
    if (targets.has(clip.id) && clip.locks.locked) throw new Error('定稿锁阻挡了撤销');
  }
  // 还原变量只改数据表，不产生片段写入；须另查接受后加上的定稿锁。
  const values = new Map(next.variables?.map(({ id, value }) => [id, value]));
  for (const variable of work.variables ?? []) {
    if (values.get(variable.id) === variable.value) continue;
    for (const { clipId } of variableLockConflicts(work, variable.id))
      throw new Error('定稿锁阻挡了撤销，片段：' + (locateClip(work, clipId).clip.title || clipId));
  }
  for (const { clipId } of changedLockedValues(work, next))
    throw new Error('定稿锁阻挡了撤销，片段：' + (locateClip(work, clipId).clip.title || clipId));
  if (!indirectLockConflicts(work, next, true).next().done) throw new Error('定稿锁阻挡了撤销');
}
