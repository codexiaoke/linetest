import {
  clipVariableReferences,
  effectiveDuckGainDb,
  originalAudioId,
  participatesInMix,
  resolvePrimitiveObjects,
  resolveTemplateProps,
  type Clip,
  type EffectSpec,
  type Track,
  type TransitionSpec,
  type WorkCommand,
} from '@linetest/contracts';
import { applyCommandToCopy } from './command-draft.js';
import { changedLockTimings } from './lock-timing.js';
import { splitAnchorMoves, visibleRange } from './clip-window.js';
import type { ProjectedWork } from './timeline-resolver.js';

type AudioTrack = Pick<Track, 'id' | 'kind' | 'muted' | 'solo'> & Partial<Pick<Track, 'clips'>>;

/** 参与混音的独奏轨即使自身静音，也会屏蔽其他非独奏轨。 */
export function isTrackAudible(tracks: readonly AudioTrack[], trackId: string): boolean {
  const audioTracks = tracks.filter(participatesInMix);
  const track = audioTracks.find(({ id }) => id === trackId);
  return !!track && !track.muted && (track.solo === true || !audioTracks.some(({ solo }) => solo));
}

/** 返回发声轨道的增益（dB），不存在、非音轨或不发声时返回 null。 */
export function effectiveTrackGainDb(
  tracks: readonly (AudioTrack & Pick<Track, 'gainDb'>)[],
  trackId: string,
): number | null {
  return isTrackAudible(tracks, trackId)
    ? (tracks.find(({ id }) => id === trackId)?.gainDb ?? 0)
    : null;
}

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
    // 模板元素由源码生成，没有可单独替换的对象表。退出或进入此候选都会改变已定稿的画面。
    if (payload?.kind === 'custom_scene' && payload.templateId) return clip.locks.elementIds;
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

/** 逐条检查之外，以整卡开始时的候选和锁为准，防止中途暂时移除引用后再恢复同名候选。 */
export function* changedLockedValues(
  before: ProjectedWork,
  after: ProjectedWork,
): Generator<LockConflict> {
  const locked = before.tracks.flatMap((t) =>
    t.clips.filter((c) => c.locks.locked || c.locks.elementIds.length),
  );
  if (!locked.length) return;
  const clips = new Map(after.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  for (const clip of locked) {
    const current = clips.get(clip.id);
    const { locked: whole, elementIds } = clip.locks;
    for (const { id, payload } of clip.takes) {
      const next = current?.takes.find((t) => t.id === id)?.payload;
      if (payload.kind === 'custom_scene' && payload.templateId) {
        if (
          next?.kind !== 'custom_scene' ||
          next.templateId !== payload.templateId ||
          next.path !== payload.path ||
          next.runtime !== payload.runtime ||
          JSON.stringify(
            resolveTemplateProps(payload.templateId, payload.props, before.variables),
          ) !== JSON.stringify(resolveTemplateProps(next.templateId, next.props, after.variables))
        ) {
          if (whole) yield { clipId: clip.id };
          else for (const elementId of elementIds) yield { clipId: clip.id, elementId };
        }
      } else if (payload.kind === 'primitive_scene') {
        const objects = next?.kind === 'primitive_scene' ? next.objects : [];
        for (const object of payload.objects) {
          if (!whole && !elementIds.includes(object.id)) continue;
          const other = objects.find((o) => o.id === object.id);
          if (
            !other ||
            JSON.stringify(resolvePrimitiveObjects([object], before.variables)) !==
              JSON.stringify(resolvePrimitiveObjects([other], after.variables))
          )
            yield whole ? { clipId: clip.id } : { clipId: clip.id, elementId: object.id };
        }
      }
    }
  }
}

/** 变量在每个候选上生效。原语只保护实际引用的对象，模板没有更细的可编辑边界。 */
export function* variableLockConflicts(
  work: ProjectedWork,
  variableId: string,
): Generator<LockConflict> {
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      if (!clip.locks.locked && !clip.locks.elementIds.length) continue;
      for (const ref of clipVariableReferences(clip)) {
        if (ref.id !== variableId) continue;
        if (clip.locks.locked) {
          yield { clipId: clip.id };
          break;
        }
        for (const elementId of clip.locks.elementIds)
          if (!ref.elementId || elementId === ref.elementId) yield { clipId: clip.id, elementId };
      }
    }
  }
}

/** 直接编辑按原作品的锁拦截；有效草稿还须检查转场清理、补位与跨片段挂靠引发的级联变化。 */
export function commandLockConflicts(
  work: ProjectedWork,
  command: WorkCommand,
  draft?: ProjectedWork | null,
): LockConflict[] {
  if (command.type === 'lock_clip' || command.type === 'unlock_clip') return [];
  const targets = new Set<string>();
  // 整段定稿保护所有候选，媒体播放设置也按所属片段检查。
  if ('clipId' in command) targets.add(command.clipId);
  const transitionEnds = (transition?: TransitionSpec) => {
    if (transition) {
      targets.add(transition.fromClipId);
      targets.add(transition.toClipId);
    }
  };
  // 同一把锁可能同时被直接编辑、转场清理和级联移动命中。
  const conflicts = new Map<string, LockConflict>();
  function report(conflict: LockConflict) {
    conflicts.set(JSON.stringify([conflict.clipId, conflict.elementId]), conflict);
  }
  switch (command.type) {
    case 'set_variable':
      for (const lock of variableLockConflicts(work, command.variable.id)) report(lock);
      break;
    case 'split_clip':
      work.transitions.filter((t) => t.fromClipId === command.clipId).forEach(transitionEnds);
      for (const { owner, elementId, targetElementId } of splitAnchorMoves(work, command)) {
        targets.add(owner.id);
        if (owner.id !== command.clipId && !owner.locks.locked) {
          for (const id of owner.locks.elementIds) {
            if (id === elementId || id === targetElementId)
              report({ clipId: owner.id, elementId: id });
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
    case 'move_clip':
    case 'remove_clip':
      if (
        command.type === 'move_clip' &&
        work.tracks
          .find((t) => t.id === command.trackId)
          ?.clips.some((c) => c.id === command.clipId)
      )
        break;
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
      if (clip.locks.locked) report({ clipId: clip.id });
      else if (clip.locks.elementIds.length && 'clipId' in command && clip.id === command.clipId) {
        const affected = new Set(protectedElements(work, clip, command));
        for (const elementId of clip.locks.elementIds) {
          if (affected.has(elementId)) report({ clipId: clip.id, elementId });
        }
      }
    }
  }
  // 传入已试算的草稿避免重复执行；null 表示旧卡的编辑目标已经失效。
  const next = draft === undefined ? applyCommandToCopy(work, command) : draft;
  if (next) {
    const checkMix =
      command.type === 'set_track_audio' ||
      command.type === 'set_audio_mix' ||
      command.type === 'remove_track';
    for (const conflict of indirectLockConflicts(work, next, checkMix)) report(conflict);
  }
  return [...conflicts.values()];
}

/** 命令及按卡还原均须核对跨片段挂靠和独奏、闪避引发的间接变更。 */
export function* indirectLockConflicts(
  work: ProjectedWork,
  next: ProjectedWork,
  checkMix: boolean,
) {
  for (const conflict of changedLockTimings(work, next)) yield conflict;
  // 切换候选、移动或删除最后一个带声片段，也能改变画面轨的独奏范围。
  if (checkMix || work.tracks.some((t) => t.solo && t.kind !== 'audio' && t.kind !== 'voice')) {
    const duckingChanged =
      effectiveDuckGainDb(work.audioMix) !== effectiveDuckGainDb(next.audioMix);
    for (const track of work.tracks) {
      const lockedClips = track.clips.filter(
        (clip) =>
          clip.locks.locked &&
          (track.kind === 'voice' ||
            track.kind === 'audio' ||
            originalAudioId(clip.takes.find((t) => t.id === clip.activeTakeId)?.payload)),
      );
      if (!lockedClips.length) continue;
      // 独奏可能改变其他轨的发声状态，闪避深度只作用于音频轨。
      const gainChanged =
        effectiveTrackGainDb(work.tracks, track.id) !== effectiveTrackGainDb(next.tracks, track.id);
      if (gainChanged || (track.kind === 'audio' && duckingChanged)) {
        for (const { id } of lockedClips) yield { clipId: id };
      }
    }
  }
}
