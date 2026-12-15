import {
  clipVariableReferences,
  ProposedCommandSchema,
  WorkCutSchema,
  WorkVariableSchema,
  type Clip,
  type EditProposal,
  type ModificationCard,
  type ProposedCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { applyCommandToCopy } from '../commands/command-draft.js';
import {
  changedLockedValues,
  commandLockConflicts,
  type LockConflict,
} from '../commands/command-locks.js';
import { clipAnchors } from '../timeline/clip-window.js';
import { describeCut } from '../timeline/cuts.js';
import { cueOffset, resolveTimeline, type ProjectedWork } from '../timeline/timeline-resolver.js';
import { locateClip } from '../timeline/work-lookup.js';
import { assertCommandBase, assertFinalCuts } from './card-baselines.js';

export {
  assertCardRestoreLocks,
  assertCommandBase,
  assertCutBase,
  assertEditBaseText,
  assertFinalCuts,
  assertVariableBase,
} from './card-baselines.js';

/** 每处冲突关联本卡的命令序号，供审阅界面准确标红。 */
export interface ProposalLockConflict extends LockConflict {
  commandIndex: number;
}

type CommandContextEntry = NonNullable<ModificationCard['commandContext']>[number];

interface WordAnchorLoss {
  item: CommandContextEntry;
  clipId: string;
  removed: Set<string>;
}

function countClipLostAnchors(clip: Clip, target: Clip, removed: ReadonlySet<string>): number {
  let lost = 0;
  for (const { anchor, elementId, targetElementId } of clipAnchors(clip)) {
    if (anchor.targetClipId !== target.id || !removed.has(anchor.cueId)) continue;
    if (clip.locks.elementIds.some((id) => id === elementId || id === targetElementId)) continue;
    if (cueOffset(target, anchor.cueId) === undefined) lost++;
  }
  return lost;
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
      const lost = countClipLostAnchors(clip, target, removed);
      if (lost <= 0) continue;
      count += lost;
      titles.push('「' + (clip.title || '未命名片段') + '」');
    }
  }
  if (count) return `有 ${count} 个元素挂在被删的词上，接受后会失去挂靠（${titles.join('、')}）`;
}

function recordEditTakeContext(
  draft: ProjectedWork,
  next: ProjectedWork,
  command: Extract<ProposedCommand, { type: 'edit_take' }>,
  commandIndex: number,
): { item?: CommandContextEntry; loss?: WordAnchorLoss } {
  const { clip } = locateClip(draft, command.clipId);
  const payload = clip.takes.find((t) => t.id === command.takeId)?.payload;
  const edited = locateClip(next, command.clipId).clip.takes.find(
    (t) => t.id === command.takeId,
  )?.payload;
  if (payload?.kind !== 'narration' || edited?.kind !== 'narration') return {};
  const item: CommandContextEntry = {
    commandIndex,
    baseText: payload.text,
    ...(payload.secondaryText !== undefined && { secondaryText: payload.secondaryText }),
    ...(payload.assetId &&
      !edited.assetId && {
        audioWarning: `「${clip.title || '这段台词'}」改字后与原配音不符，会解除配音关联，需重新配音。原录音仍在素材库。`,
      }),
  };
  if (clip.activeTakeId !== command.takeId || edited.words.length >= payload.words.length) {
    return { item };
  }
  const removed = new Set(payload.words.map((w) => w.id));
  for (const word of edited.words) removed.delete(word.id);
  return { item, loss: { item, clipId: clip.id, removed } };
}

function recordCutContext(
  draft: ProjectedWork,
  command: Extract<ProposedCommand, { type: 'set_cut' | 'remove_cut' }>,
  commandIndex: number,
): CommandContextEntry {
  const id = command.type === 'set_cut' ? command.cut.id : command.cutId;
  const existing = draft.cuts?.find((c) => c.id === id);
  const baseCut = existing ? WorkCutSchema.parse(existing) : null;
  const cutSummary =
    command.type === 'set_cut'
      ? describeCut(command.cut, !!baseCut)
      : '删除精华版「' + baseCut?.title + '」';
  return { commandIndex, cutSummary, baseCut };
}

function recordVariableContext(
  draft: ProjectedWork,
  command: Extract<ProposedCommand, { type: 'set_variable' | 'remove_variable' }>,
  commandIndex: number,
): CommandContextEntry {
  const id = command.type === 'set_variable' ? command.variable.id : command.variableId;
  const existing = draft.variables?.find((v) => v.id === id);
  return {
    commandIndex,
    baseVariable: existing ? WorkVariableSchema.parse(existing) : null,
    ...(command.type === 'remove_variable' && { variableLabel: existing?.label }),
  };
}

function collectStepContext(
  step: {
    draft: ProjectedWork;
    next: ProjectedWork | null;
    command: ProposedCommand;
    commandIndex: number;
  },
  context: CommandContextEntry[],
  losses: WordAnchorLoss[],
): void {
  const { draft, next, command, commandIndex } = step;
  if (command.type === 'set_variable' || command.type === 'remove_variable') {
    context.push(recordVariableContext(draft, command, commandIndex));
    return;
  }
  if (!next) return;
  if (command.type === 'edit_take') {
    const recorded = recordEditTakeContext(draft, next, command, commandIndex);
    if (recorded.item) context.push(recorded.item);
    if (recorded.loss) losses.push(recorded.loss);
    return;
  }
  if (command.type === 'set_cut' || command.type === 'remove_cut') {
    context.push(recordCutContext(draft, command, commandIndex));
    return;
  }
  if (command.type === 'remove_track') {
    context.push({
      commandIndex,
      trackTitle: draft.tracks.find((t) => t.id === command.trackId)?.title,
    });
  }
}

/** 被暂时删掉的引用在改值那一步不可见，须用整卡前后的实际值补记改值命令上的冲突。 */
function appendHiddenVariableLockConflicts(
  work: WorkDocument,
  draft: ProjectedWork,
  proposal: EditProposal,
  conflicts: ProposalLockConflict[],
): void {
  for (const conflict of changedLockedValues(work, draft)) {
    const clip = locateClip(work, conflict.clipId).clip;
    const refs = Array.from(clipVariableReferences(clip));
    const index = proposal.commands.findIndex(
      (c) =>
        c.type === 'set_variable' &&
        refs.some(
          (r) =>
            r.id === c.variable.id &&
            (!r.elementId || !conflict.elementId || r.elementId === conflict.elementId),
        ),
    );
    const alreadyRecorded = conflicts.some(
      (c) => c.commandIndex === index && c.clipId === clip.id && c.elementId === conflict.elementId,
    );
    if (index >= 0 && !alreadyRecorded) conflicts.push({ ...conflict, commandIndex: index });
  }
}

/** 同卡可以先建变量再加引用，计数以整卡执行后的片段为准，每个片段只列一次。 */
function populateVariableAffectedClips(
  draft: ProjectedWork,
  proposal: EditProposal,
  conflicts: readonly ProposalLockConflict[],
  context: CommandContextEntry[],
): void {
  const clips = draft.tracks.flatMap((track) => track.clips);
  for (const [commandIndex, command] of proposal.commands.entries()) {
    if (command.type !== 'set_variable') continue;
    const locked = new Set(
      conflicts.filter((c) => c.commandIndex === commandIndex).map((c) => c.clipId),
    );
    const affectedClips = clips
      .filter((clip) =>
        Array.from(clipVariableReferences(clip)).some((ref) => ref.id === command.variable.id),
      )
      .map(({ id, title }) => ({ id, title, locked: locked.has(id) }));
    const item = context.find((c) => c.commandIndex === commandIndex);
    if (item) item.affectedClips = affectedClips;
  }
}

function checkStepBaseline(
  draft: ProjectedWork,
  baseline: ModificationCard | undefined,
  commandIndex: number,
  validateTargets: boolean,
): string | undefined {
  if (!baseline) return undefined;
  try {
    assertCommandBase(draft, baseline, commandIndex);
    return undefined;
  } catch (error) {
    if (validateTargets) throw error;
    return error instanceof Error ? error.message : '基线失效，请重新制卡';
  }
}

function tryApplyStep(
  draft: ProjectedWork,
  command: ProposedCommand,
  validateTargets: boolean,
): ProjectedWork | null {
  try {
    return applyCommandToCopy(draft, ProposedCommandSchema.parse(command));
  } catch (cause) {
    // 复核旧卡时目标可能已移除。保留直接定稿冲突，后续命令仍从最近一次有效草稿复核。
    if (validateTargets) throw cause;
    return null;
  }
}

/** 按卡内顺序检查。前一条命令可以移动切点、切换候选或新增后续命令依赖的目标。 */
export function inspectProposal(
  work: WorkDocument,
  proposal: EditProposal,
  validateTargets: boolean,
  baseline?: ModificationCard,
) {
  const conflicts: ProposalLockConflict[] = [];
  const context: CommandContextEntry[] = [];
  const losses: WordAnchorLoss[] = [];
  let stale: string | undefined;
  let draft: ProjectedWork = work;
  for (const [commandIndex, command] of proposal.commands.entries()) {
    if (!stale) stale = checkStepBaseline(draft, baseline, commandIndex, validateTargets);
    const next = tryApplyStep(draft, command, validateTargets);
    const locks = commandLockConflicts(draft, command, next);
    conflicts.push(...locks.map((conflict) => ({ commandIndex, ...conflict })));
    // 比较每一步的真实结果，包含本卡前面刚加的候选；只改副文不会误报失去配音。
    collectStepContext({ draft, next, command, commandIndex }, context, losses);
    if (next) draft = next;
  }
  if (validateTargets) assertFinalCuts(draft, proposal);
  appendHiddenVariableLockConflicts(work, draft, proposal, conflicts);
  populateVariableAffectedClips(draft, proposal, conflicts, context);
  for (const { item, clipId, removed } of losses) {
    const warning = lostAnchorWarning(draft, clipId, removed);
    if (warning) item.anchorWarning = warning;
  }
  return { conflicts, context, draft, stale };
}

/** 按当前作品及本卡顺序报告冲突，保留受阻的命令序号与具体定稿元素。 */
export function evaluateProposalLocks(
  work: WorkDocument,
  proposal: EditProposal,
): ProposalLockConflict[] {
  return inspectProposal(work, proposal, false).conflicts;
}

/** 仅用于计算受锁提案的依赖及后续制卡基线。不能用于试看或提交，两者必须重新执行定稿检查。 */
export function blockedProposalDraft(work: WorkDocument, proposal: EditProposal) {
  return inspectProposal(work, proposal, true).draft;
}

/** 仅记录制卡时实际可解析的引用，既有的无效挂靠仍遵循原来的告警与回退规则。 */
export function resolvedCardAnchors(work: WorkDocument, card: EditProposal) {
  const owners = new Set(
    card.commands.flatMap((c) =>
      c.type === 'add_clip' ? [c.clip.id] : 'clipId' in c ? [c.clipId] : [],
    ),
  );
  const clips = new Map(work.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const invalid = new Set(resolveTimeline(work).unresolved.map((c) => c.clipId));
  const references = [];
  for (const clipId of owners) {
    const clip = clips.get(clipId);
    if (!clip) continue;
    for (const {
      anchor: { targetClipId, cueId },
      elementId,
    } of clipAnchors(clip)) {
      const target = clips.get(targetClipId);
      if (!target || invalid.has(targetClipId) || (!elementId && invalid.has(clipId))) continue;
      if (cueOffset(target, cueId) !== undefined) references.push({ clipId, targetClipId, cueId });
    }
  }
  return references;
}
