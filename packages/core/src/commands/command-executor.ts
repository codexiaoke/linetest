import {
  privateAudioSource,
  ProposedCommandSchema,
  WorkCommandSchema,
  WorkDocumentSchema,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { locateClip } from '../timeline/work-lookup.js';
import { commandLockConflicts, type LockConflict } from './command-locks.js';
import { applyCommandToCopy } from './command-draft.js';
import { resolveTimeline, type ProjectedWork } from '../timeline/timeline-resolver.js';

/** 默认以创作者身份执行，智能体来源仅允许提案契约内的命令。 */
export interface CommandOptions {
  source?: 'creator' | 'agent';
}

function backfillPrivateAudioSources(draft: ProjectedWork): void {
  for (const asset of draft.assets) {
    // 抽取原声的稳定 ID 已永久记录来源，保留首次抽取和去重复用时相同的登记结构。
    if (asset.kind !== 'audio' || asset.audioSource || asset.id.startsWith('voice-ext-')) continue;
    const source = privateAudioSource(asset);
    if (source) asset.audioSource = source;
  }
}

function throwLockConflictError(
  work: ProjectedWork,
  cmd: WorkCommand,
  conflicts: readonly LockConflict[],
): void {
  if (!conflicts.length) return;
  if (cmd.type === 'set_variable' || cmd.type === 'remove_take' || cmd.type === 'switch_take') {
    const titles = new Set(
      conflicts.map(({ clipId }) => locateClip(work, clipId).clip.title || clipId),
    );
    throw new Error('编辑触碰定稿锁，片段：' + [...titles].join('、'));
  }
  throw new Error(`编辑触碰定稿锁 ${conflicts.map((c) => c.elementId ?? c.clipId).join('、')}`);
}

/** 同批替换可能先删除再补回整段画面，只有最终片尾能用来裁短批注。没有剩余时长时退为片尾单点。 */
function clampAnnotationDurations(draft: ProjectedWork): void {
  if (!draft.annotations.some((note) => note.durationTicks !== undefined)) return;
  const end = resolveTimeline(draft).clips.reduce(
    (max, clip) => Math.max(max, clip.range.endTick),
    0,
  );
  for (const note of draft.annotations) {
    if (note.durationTicks === undefined) continue;
    if (note.atTick >= end) {
      note.atTick = end;
      delete note.durationTicks;
    } else note.durationTicks = Math.min(note.durationTicks, end - note.atTick);
  }
}

/** 在隔离草稿上执行命令，校验权限、编辑目标及引用完整性，允许暂存候选参与试看。 */
export function executeProjectedCommand(
  work: ProjectedWork,
  command: WorkCommand,
  options: CommandOptions = {},
  isLastCommand = true,
): ProjectedWork {
  const cmd =
    options.source === 'agent'
      ? ProposedCommandSchema.parse(command)
      : WorkCommandSchema.parse(command);
  // 旧作品须在替换归档路径前识别音频来源。修改卡还会附带由宿主直接归档的原声和底乐。
  if (cmd.type === 'update_asset') {
    const previous = work.assets.find((a) => a.id === cmd.asset.id);
    const source = previous && privateAudioSource(previous);
    if (source) cmd.asset.audioSource = source;
  }
  const draft = applyCommandToCopy(work, cmd);
  if (isLastCommand) backfillPrivateAudioSources(draft);
  throwLockConflictError(work, cmd, commandLockConflicts(work, cmd, draft));
  if (isLastCommand) clampAnnotationDurations(draft);
  return draft;
}

/** 返回校验后的新作品；错误时不改动输入，正式作品始终拒绝暂存路径。 */
export function executeWorkCommand(
  work: WorkDocument,
  command: WorkCommand,
  options?: CommandOptions,
): WorkDocument {
  return WorkDocumentSchema.parse(executeProjectedCommand(work, command, options));
}
