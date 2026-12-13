import {
  ProposedCommandSchema,
  WorkCommandSchema,
  WorkDocumentSchema,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { locateClip } from './work-lookup.js';
import { commandLockConflicts } from './command-locks.js';
import { applyCommandToCopy } from './command-draft.js';
import { resolveTimeline, type ProjectedWork } from './timeline-resolver.js';

/** 默认以创作者身份执行，智能体来源仅允许提案契约内的命令。 */
export interface CommandOptions {
  source?: 'creator' | 'agent';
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
  const draft = applyCommandToCopy(work, cmd);
  const conflicts = commandLockConflicts(work, cmd, draft);
  if (
    conflicts.length &&
    (cmd.type === 'set_variable' || cmd.type === 'remove_take' || cmd.type === 'switch_take')
  ) {
    const titles = new Set(
      conflicts.map(({ clipId }) => locateClip(work, clipId).clip.title || clipId),
    );
    throw new Error('编辑触碰定稿锁，片段：' + [...titles].join('、'));
  }
  if (conflicts.length)
    throw new Error(`编辑触碰定稿锁 ${conflicts.map((c) => c.elementId ?? c.clipId).join('、')}`);
  // 同批替换可能先删除再补回整段画面，只有最终片尾能用来裁短批注。没有剩余时长时退为片尾单点。
  if (isLastCommand && draft.annotations.some((note) => note.durationTicks !== undefined)) {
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
