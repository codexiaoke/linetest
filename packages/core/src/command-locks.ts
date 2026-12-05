import type { Clip, EffectSpec, TransitionSpec, WorkCommand } from '@linetest/contracts';
import { splitAnchorMoves, visibleRange } from './clip-window.js';
import type { ProjectedWork } from './timeline-resolver.js';

/** 供修改卡标红的冲突位置，缺省元素 ID 表示整段定稿。 */
export interface LockConflict {
  clipId: string;
  elementId?: string;
}

/** 元素锁保护现有对象及以它为目标的特效，改换特效目标时新旧两端都需核对。 */
function protectedElements(work: ProjectedWork, clip: Clip, command: WorkCommand): string[] {
  const effectIds = (effect?: EffectSpec) =>
    effect ? [effect.id, ...(effect.targetElementId ? [effect.targetElementId] : [])] : [];
  const takeElements = (takeId: string) => {
    const payload = clip.takes.find((take) => take.id === takeId)?.payload;
    return payload?.kind === 'primitive_scene' ? payload.objects.map((object) => object.id) : [];
  };
  switch (command.type) {
    case 'remove_clip':
    case 'split_clip':
      return clip.locks.elementIds;
    case 'trim_clip': {
      const previous = visibleRange(work, clip);
      const headChanged = command.range.startTick !== previous.startTick;
      const end = command.range.endTick - previous.startTick;
      const effects = clip.effects.filter(
        (effect) => !effect.anchor && (headChanged || effect.range.endTick > end),
      );
      const actions = clip.takes.flatMap(({ payload }) =>
        payload.kind === 'primitive_scene'
          ? payload.actions.filter(
              ({ timing, durationTicks }) =>
                'atTick' in timing &&
                (headChanged || timing.atTick >= end || timing.atTick + durationTicks > end),
            )
          : [],
      );
      return [
        ...effects.flatMap((effect) => effectIds(effect)),
        ...actions.flatMap((action) => [action.targetId, action.id]),
      ];
    }
    case 'add_effect':
      return effectIds(command.effect);
    case 'update_effect':
      return [
        ...effectIds(command.effect),
        ...effectIds(clip.effects.find((effect) => effect.id === command.effect.id)),
      ];
    case 'remove_effect':
      return effectIds(clip.effects.find((effect) => effect.id === command.effectId));
    case 'update_primitive':
      return [command.object.id];
    case 'remove_take': {
      const removesActive = command.takeId === clip.activeTakeId;
      const replacement = removesActive && clip.takes.find((take) => take.id !== command.takeId);
      return [
        ...takeElements(command.takeId),
        ...(replacement ? takeElements(replacement.id) : []),
      ];
    }
    case 'switch_take':
      return command.takeId === clip.activeTakeId
        ? []
        : [...takeElements(clip.activeTakeId), ...takeElements(command.takeId)];
    default:
      return [];
  }
}

/** 间接改写的转场端点、批注旧归属也属于命令的修改范围。 */
export function commandLockConflicts(work: ProjectedWork, command: WorkCommand): LockConflict[] {
  if (command.type === 'lock_clip' || command.type === 'unlock_clip') return [];
  const targets = new Set<string>();
  if ('clipId' in command) targets.add(command.clipId);
  const transitionEnds = (transition?: TransitionSpec) => {
    if (transition) {
      targets.add(transition.fromClipId);
      targets.add(transition.toClipId);
    }
  };
  const conflicts: LockConflict[] = [];
  switch (command.type) {
    case 'split_clip':
      work.transitions.filter((t) => t.fromClipId === command.clipId).forEach(transitionEnds);
      for (const { owner, elementId, targetElementId } of splitAnchorMoves(work, command)) {
        targets.add(owner.id);
        if (owner.id !== command.clipId && !owner.locks.locked) {
          for (const id of owner.locks.elementIds) {
            if (id === elementId || id === targetElementId)
              conflicts.push({ clipId: owner.id, elementId: id });
          }
        }
      }
      break;
    case 'add_transition':
    case 'update_transition':
      transitionEnds(command.transition);
      transitionEnds(work.transitions.find((t) => t.id === command.transition.id));
      break;
    case 'remove_transition':
      transitionEnds(work.transitions.find((t) => t.id === command.transitionId));
      break;
    case 'remove_clip':
      work.transitions
        .filter((t) => t.fromClipId === command.clipId || t.toClipId === command.clipId)
        .forEach(transitionEnds);
      break;
    case 'add_annotation':
    case 'update_annotation': {
      const previous = work.annotations.find((a) => a.id === command.annotation.id);
      if (previous?.clipId) targets.add(previous.clipId);
      if (command.annotation.clipId) targets.add(command.annotation.clipId);
      break;
    }
  }
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      if (!targets.has(clip.id)) continue;
      if (clip.locks.locked) conflicts.push({ clipId: clip.id });
      else if (clip.locks.elementIds.length && 'clipId' in command && clip.id === command.clipId) {
        const affected = new Set(protectedElements(work, clip, command));
        for (const elementId of clip.locks.elementIds) {
          if (affected.has(elementId)) conflicts.push({ clipId: clip.id, elementId });
        }
      }
    }
  }
  return conflicts;
}
