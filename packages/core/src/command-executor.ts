import {
  ProjectedWorkSchema,
  ProposedCommandSchema,
  WorkCommandSchema,
  WorkDocumentSchema,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { commandLockConflicts } from './command-locks.js';
import { moveClip, removeClip, splitClip } from './clip-placement.js';
import { cropClipWindow, visibleRange } from './clip-window.js';
import type { ProjectedWork } from './timeline-resolver.js';
import { locateClip, replaceItem, requireItem } from './work-lookup.js';

/** 默认以创作者身份执行，智能体来源仅允许提案契约内的命令。 */
export interface CommandOptions {
  source?: 'creator' | 'agent';
}

type ClipEdit = Extract<WorkCommand, { clipId: string }>;
function applyClipEdit(work: ProjectedWork, cmd: ClipEdit) {
  const { clip, track } = locateClip(work, cmd.clipId);
  switch (cmd.type) {
    case 'remove_clip':
      return removeClip(work, clip, track);
    case 'move_clip':
      return moveClip(work, clip, track, requireItem(work.tracks, cmd.trackId), cmd.startTick);
    case 'trim_clip':
      return cropClipWindow(clip, visibleRange(work, clip), cmd.range);
    case 'split_clip':
      return splitClip(work, clip, track, cmd.atTick, cmd.newClipId);
    case 'add_take':
      clip.takes.push(cmd.take);
      return;
    case 'switch_take':
      clip.activeTakeId = requireItem(clip.takes, cmd.takeId).id;
      return;
    case 'remove_take': {
      const take = requireItem(clip.takes, cmd.takeId);
      clip.takes.splice(clip.takes.indexOf(take), 1);
      const [remaining] = clip.takes;
      if (!remaining) throw new Error('片段必须保留至少一个候选');
      if (clip.activeTakeId === take.id) clip.activeTakeId = remaining.id;
      return;
    }
    case 'set_anchor':
      if (cmd.anchor) clip.anchor = cmd.anchor;
      else delete clip.anchor;
      return;
    case 'set_transform':
      if (cmd.aspectRatio === '9:16') clip.aspectOverrides['9:16'] = cmd.transform;
      else clip.transform = cmd.transform;
      return;
    case 'add_effect':
      clip.effects.push(cmd.effect);
      return;
    case 'update_effect':
      return replaceItem(clip.effects, cmd.effect);
    case 'remove_effect':
      clip.effects.splice(clip.effects.indexOf(requireItem(clip.effects, cmd.effectId)), 1);
      return;
    case 'update_primitive': {
      const { payload } = requireItem(clip.takes, cmd.takeId);
      if (payload.kind !== 'primitive_scene') throw new Error('目标候选不包含原语');
      return replaceItem(payload.objects, cmd.object);
    }
    case 'lock_clip':
      if (cmd.elementId === undefined) clip.locks.locked = true;
      else if (!clip.locks.elementIds.includes(cmd.elementId))
        clip.locks.elementIds.push(cmd.elementId);
      return;
    case 'unlock_clip':
      if (cmd.elementId === undefined) clip.locks.locked = false;
      else clip.locks.elementIds = clip.locks.elementIds.filter((id) => id !== cmd.elementId);
      return;
    case 'set_provenance':
      if (clip.provenance.some((entry) => entry.id === cmd.provenance.id))
        replaceItem(clip.provenance, cmd.provenance);
      else clip.provenance.push(cmd.provenance);
      return;
  }
}

function applyCommand(work: ProjectedWork, cmd: WorkCommand): void {
  if ('clipId' in cmd) return applyClipEdit(work, cmd);
  switch (cmd.type) {
    case 'add_clip':
      requireItem(work.tracks, cmd.trackId).clips.push(cmd.clip);
      return;
    case 'set_aspect_ratio':
      work.aspectRatio = cmd.aspectRatio;
      return;
    case 'register_asset':
      work.assets.push(cmd.asset);
      return;
    case 'update_asset':
      return replaceItem(work.assets, cmd.asset);
    case 'add_transition':
      work.transitions.push(cmd.transition);
      return;
    case 'update_transition':
      return replaceItem(work.transitions, cmd.transition);
    case 'remove_transition':
      work.transitions.splice(
        work.transitions.indexOf(requireItem(work.transitions, cmd.transitionId)),
        1,
      );
      return;
    case 'add_annotation':
    case 'update_annotation':
      if (cmd.annotation.clipId) locateClip(work, cmd.annotation.clipId);
      if (cmd.type === 'add_annotation') work.annotations.push(cmd.annotation);
      else replaceItem(work.annotations, cmd.annotation);
      return;
  }
}

function parseAgentEdit(command: WorkCommand) {
  const cmd = ProposedCommandSchema.parse(command);
  if (cmd.type === 'add_clip' && (cmd.clip.locks.locked || cmd.clip.locks.elementIds.length)) {
    throw new Error('智能体不能设置定稿锁');
  }
  return cmd;
}

function applyToCopy(work: ProjectedWork, cmd: WorkCommand) {
  const draft = ProjectedWorkSchema.parse(work);
  applyCommand(draft, cmd);
  return ProjectedWorkSchema.parse(draft);
}

/** 仅供制卡检查下一条命令所见的临时状态。即使卡受锁阻挡，仍须验证全部编辑引用。 */
export function simulateProposalStep(work: ProjectedWork, command: WorkCommand): ProjectedWork {
  return applyToCopy(work, parseAgentEdit(command));
}

/** 在隔离草稿上执行命令，校验权限、编辑目标及引用完整性，允许暂存候选参与试看。 */
export function executeProjectedCommand(
  work: ProjectedWork,
  command: WorkCommand,
  options: CommandOptions = {},
): ProjectedWork {
  const cmd =
    options.source === 'agent' ? parseAgentEdit(command) : WorkCommandSchema.parse(command);
  const conflicts = commandLockConflicts(work, cmd);
  if (conflicts.length)
    throw new Error(`编辑触碰定稿锁 ${conflicts.map((c) => c.elementId ?? c.clipId).join('、')}`);
  return applyToCopy(work, cmd);
}

/** 返回校验后的新作品；错误时不改动输入，正式作品始终拒绝暂存路径。 */
export function executeWorkCommand(
  work: WorkDocument,
  command: WorkCommand,
  options?: CommandOptions,
): WorkDocument {
  return WorkDocumentSchema.parse(executeProjectedCommand(work, command, options));
}
