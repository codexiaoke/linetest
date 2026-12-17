import {
  effectiveDuckGainDb,
  originalAudioId,
  participatesInMix,
  WorkVisualThemeSchema,
  type ApplyStyleKitCommand,
  type Clip,
  type Track,
  type TransitionSpec,
  type WorkCommand,
} from '@linetest/contracts';
import { applyCommandToCopy, resolveStyleKitTransition } from './command-draft.js';
import { changedLockTimings } from './lock-timing.js';
import { protectedElements, variableLockConflicts, type LockConflict } from './lock-targets.js';
import { splitAnchorMoves } from '../timeline/clip-window.js';
import type { ProjectedWork } from '../timeline/timeline-resolver.js';

export { changedLockedValues, variableLockConflicts, type LockConflict } from './lock-targets.js';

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

function addTransitionTargets(targets: Set<string>, transition?: TransitionSpec): void {
  if (!transition) return;
  targets.add(transition.fromClipId);
  targets.add(transition.toClipId);
}

function collectSplitTargets(
  work: ProjectedWork,
  command: Extract<WorkCommand, { type: 'split_clip' }>,
  targets: Set<string>,
  report: (conflict: LockConflict) => void,
): void {
  for (const t of work.transitions) {
    if (t.fromClipId === command.clipId) addTransitionTargets(targets, t);
  }
  for (const { owner, elementId, targetElementId } of splitAnchorMoves(work, command)) {
    targets.add(owner.id);
    if (owner.id === command.clipId || owner.locks.locked) continue;
    for (const id of owner.locks.elementIds) {
      if (id === elementId || id === targetElementId) report({ clipId: owner.id, elementId: id });
    }
  }
}

function collectMoveOrRemoveTargets(
  work: ProjectedWork,
  command: Extract<WorkCommand, { type: 'move_clip' | 'remove_clip' }>,
  targets: Set<string>,
): void {
  const sameTrackMove =
    command.type === 'move_clip' &&
    work.tracks.find((t) => t.id === command.trackId)?.clips.some((c) => c.id === command.clipId);
  if (sameTrackMove) return;
  for (const t of work.transitions) {
    if (t.fromClipId === command.clipId || t.toClipId === command.clipId) {
      addTransitionTargets(targets, t);
    }
  }
}

function collectTransitionCommandTargets(
  work: ProjectedWork,
  command: Extract<
    WorkCommand,
    { type: 'add_transition' | 'update_transition' | 'remove_transition' }
  >,
  targets: Set<string>,
): void {
  if (command.type === 'remove_transition') {
    addTransitionTargets(
      targets,
      work.transitions.find((t) => t.id === command.transitionId),
    );
    return;
  }
  addTransitionTargets(targets, command.transition);
  addTransitionTargets(
    targets,
    work.transitions.find((t) => t.id === command.transition.id),
  );
}

function collectAnnotationTargets(
  work: ProjectedWork,
  command: Extract<WorkCommand, { type: 'add_annotation' | 'update_annotation' }>,
  targets: Set<string>,
): void {
  const previous = work.annotations.find((a) => a.id === command.annotation.id);
  if (previous?.clipId) targets.add(previous.clipId);
  if (command.annotation.clipId) targets.add(command.annotation.clipId);
}

/** 跳过定稿端点时草稿不改这些转场；其余情况按与草稿一致的目标转场逐条查锁。 */
function collectStyleTransitionTargets(
  work: ProjectedWork,
  command: ApplyStyleKitCommand,
  targets: Set<string>,
): void {
  if (
    (!command.preferredTransition && !command.transitionPalette?.length) ||
    command.skipLockedTransitions
  ) {
    return;
  }
  for (let i = 0; i < work.transitions.length; i += 1) {
    const transition = work.transitions[i];
    if (!transition) continue;
    const next = resolveStyleKitTransition(command, transition, i);
    if (!next) continue;
    if (transition.kind !== next.kind || transition.durationTicks !== next.durationTicks) {
      addTransitionTargets(targets, transition);
    }
  }
}

function collectCommandTargets(
  work: ProjectedWork,
  command: WorkCommand,
  targets: Set<string>,
  report: (conflict: LockConflict) => void,
): void {
  switch (command.type) {
    case 'apply_style_kit':
      collectStyleTransitionTargets(work, command, targets);
      return;
    case 'set_variable':
      for (const lock of variableLockConflicts(work, command.variable.id)) report(lock);
      return;
    case 'split_clip':
      collectSplitTargets(work, command, targets, report);
      return;
    case 'add_transition':
    case 'update_transition':
    case 'remove_transition':
      collectTransitionCommandTargets(work, command, targets);
      return;
    case 'move_clip':
    case 'remove_clip':
      collectMoveOrRemoveTargets(work, command, targets);
      return;
    case 'add_annotation':
    case 'update_annotation':
      collectAnnotationTargets(work, command, targets);
      return;
  }
}

function collectDirectClipConflicts(
  work: ProjectedWork,
  command: WorkCommand,
  targets: ReadonlySet<string>,
  report: (conflict: LockConflict) => void,
): void {
  for (const clip of work.tracks.flatMap((track) => track.clips)) {
    if (!targets.has(clip.id)) continue;
    if (clip.locks.locked) {
      report({ clipId: clip.id });
      continue;
    }
    if (!clip.locks.elementIds.length || !('clipId' in command) || clip.id !== command.clipId) {
      continue;
    }
    const affected = new Set(protectedElements(work, clip, command));
    for (const elementId of clip.locks.elementIds) {
      if (affected.has(elementId)) report({ clipId: clip.id, elementId });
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
  // 同一把锁可能同时被直接编辑、转场清理和级联移动命中。
  const conflicts = new Map<string, LockConflict>();
  const report = (conflict: LockConflict) => {
    conflicts.set(JSON.stringify([conflict.clipId, conflict.elementId]), conflict);
  };
  collectCommandTargets(work, command, targets, report);
  collectDirectClipConflicts(work, command, targets, report);
  // 传入已试算的草稿避免重复执行；null 表示旧卡的编辑目标已经失效。
  const next = draft === undefined ? applyCommandToCopy(work, command) : draft;
  if (next) {
    const checkMix =
      command.type === 'set_track_audio' ||
      command.type === 'set_audio_mix' ||
      command.type === 'apply_style_kit' ||
      command.type === 'remove_track';
    for (const conflict of indirectLockConflicts(work, next, checkMix)) report(conflict);
  }
  return [...conflicts.values()];
}

function lockedAudibleClips(track: Track): Clip[] {
  return track.clips.filter(
    (clip) =>
      clip.locks.locked &&
      (track.kind === 'voice' ||
        track.kind === 'audio' ||
        originalAudioId(clip.takes.find((t) => t.id === clip.activeTakeId)?.payload)),
  );
}

const themeKeys = WorkVisualThemeSchema.keyof().options;

/** 主题是全片共享值，换肤与按卡还原都不能绕过定稿。按字段比较避免键顺序导致误报。 */
function* changedThemeLocks(work: ProjectedWork, next: ProjectedWork): Generator<LockConflict> {
  if (themeKeys.every((key) => work.visualTheme[key] === next.visualTheme[key])) return;
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      if (!clip.locks.locked) continue;
      // 整段锁包含备选，音轨若带画面或旁白候选，也会受配色或字幕样式影响。
      if (track.kind !== 'audio' || clip.takes.some(({ payload }) => payload.kind !== 'media'))
        yield { clipId: clip.id };
    }
  }
}

/** 命令及按卡还原均须核对主题、跨片段挂靠和独奏、闪避引发的间接变更。 */
export function* indirectLockConflicts(
  work: ProjectedWork,
  next: ProjectedWork,
  checkMix: boolean,
): Generator<LockConflict> {
  yield* changedThemeLocks(work, next);
  for (const conflict of changedLockTimings(work, next)) yield conflict;
  // 切换候选、移动或删除最后一个带声片段，也能改变画面轨的独奏范围。
  const shouldCheckMix =
    checkMix || work.tracks.some((t) => t.solo && t.kind !== 'audio' && t.kind !== 'voice');
  if (!shouldCheckMix) return;
  const duckingChanged = effectiveDuckGainDb(work.audioMix) !== effectiveDuckGainDb(next.audioMix);
  for (const track of work.tracks) {
    const lockedClips = lockedAudibleClips(track);
    if (!lockedClips.length) continue;
    // 独奏可能改变其他轨的发声状态，闪避深度只作用于音频轨。
    const gainChanged =
      effectiveTrackGainDb(work.tracks, track.id) !== effectiveTrackGainDb(next.tracks, track.id);
    if (!gainChanged && !(track.kind === 'audio' && duckingChanged)) continue;
    for (const { id } of lockedClips) yield { clipId: id };
  }
}
