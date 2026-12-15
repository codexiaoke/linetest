import {
  clipVariableReferences,
  resolvePrimitiveObjects,
  resolveTemplateProps,
  type Clip,
  type ClipPayload,
  type EffectSpec,
  type WorkCommand,
} from '@linetest/contracts';
import { visibleRange } from '../timeline/clip-window.js';
import type { ProjectedWork } from '../timeline/timeline-resolver.js';

/** 供修改卡标红的冲突位置，缺省元素 ID 表示整段定稿。 */
export interface LockConflict {
  clipId: string;
  elementId?: string;
}

function effectIds(effect?: EffectSpec): string[] {
  return effect ? [effect.id, ...(effect.targetElementId ? [effect.targetElementId] : [])] : [];
}

function takeElements(clip: Clip, takeId: string): string[] {
  const payload = clip.takes.find((take) => take.id === takeId)?.payload;
  // 模板元素由源码生成，没有可单独替换的对象表。退出或进入此候选都会改变已定稿的画面。
  if (payload?.kind === 'custom_scene' && payload.templateId) return clip.locks.elementIds;
  return payload?.kind === 'primitive_scene' ? payload.objects.map((object) => object.id) : [];
}

function trimProtectedElements(
  work: ProjectedWork,
  clip: Clip,
  command: Extract<WorkCommand, { type: 'trim_clip' }>,
): string[] {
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

/** 元素锁保护现有对象及以它为目标的特效，改换特效目标时新旧两端都需核对。 */
export function protectedElements(work: ProjectedWork, clip: Clip, command: WorkCommand): string[] {
  switch (command.type) {
    case 'remove_clip':
    case 'split_clip':
      return clip.locks.elementIds;
    case 'trim_clip':
      return trimProtectedElements(work, clip, command);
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
        ...takeElements(clip, command.takeId),
        ...(replacement ? takeElements(clip, replacement.id) : []),
      ];
    }
    case 'switch_take':
      return command.takeId === clip.activeTakeId
        ? []
        : [...takeElements(clip, clip.activeTakeId), ...takeElements(clip, command.takeId)];
    default:
      return [];
  }
}

function isTemplateTakeChanged(
  payload: Extract<ClipPayload, { kind: 'custom_scene' }>,
  next: ClipPayload | undefined,
  beforeVars: ProjectedWork['variables'],
  afterVars: ProjectedWork['variables'],
): boolean {
  if (!payload.templateId) return false;
  if (
    next?.kind !== 'custom_scene' ||
    next.templateId !== payload.templateId ||
    next.path !== payload.path ||
    next.runtime !== payload.runtime
  ) {
    return true;
  }
  return (
    JSON.stringify(resolveTemplateProps(payload.templateId, payload.props, beforeVars)) !==
    JSON.stringify(resolveTemplateProps(next.templateId, next.props, afterVars))
  );
}

function* diffLockedTemplateTake(
  clip: Clip,
  payload: Extract<ClipPayload, { kind: 'custom_scene' }>,
  next: ClipPayload | undefined,
  vars: { before: ProjectedWork['variables']; after: ProjectedWork['variables'] },
): Generator<LockConflict> {
  if (!isTemplateTakeChanged(payload, next, vars.before, vars.after)) return;
  if (clip.locks.locked) {
    yield { clipId: clip.id };
    return;
  }
  for (const elementId of clip.locks.elementIds) yield { clipId: clip.id, elementId };
}

function* diffLockedPrimitiveTake(
  clip: Clip,
  payload: Extract<ClipPayload, { kind: 'primitive_scene' }>,
  next: ClipPayload | undefined,
  vars: { before: ProjectedWork['variables']; after: ProjectedWork['variables'] },
): Generator<LockConflict> {
  const objects = next?.kind === 'primitive_scene' ? next.objects : [];
  for (const object of payload.objects) {
    if (!clip.locks.locked && !clip.locks.elementIds.includes(object.id)) continue;
    const other = objects.find((o) => o.id === object.id);
    const unchanged =
      other !== undefined &&
      JSON.stringify(resolvePrimitiveObjects([object], vars.before)) ===
        JSON.stringify(resolvePrimitiveObjects([other], vars.after));
    if (unchanged) continue;
    yield clip.locks.locked ? { clipId: clip.id } : { clipId: clip.id, elementId: object.id };
  }
}

function* diffClipLockedTakes(
  clip: Clip,
  current: Clip | undefined,
  vars: { before: ProjectedWork['variables']; after: ProjectedWork['variables'] },
): Generator<LockConflict> {
  for (const { id, payload } of clip.takes) {
    const next = current?.takes.find((t) => t.id === id)?.payload;
    if (payload.kind === 'custom_scene' && payload.templateId) {
      yield* diffLockedTemplateTake(clip, payload, next, vars);
    } else if (payload.kind === 'primitive_scene') {
      yield* diffLockedPrimitiveTake(clip, payload, next, vars);
    }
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
  const vars = { before: before.variables, after: after.variables };
  for (const clip of locked) yield* diffClipLockedTakes(clip, clips.get(clip.id), vars);
}

function* clipVariableLockConflicts(clip: Clip, variableId: string): Generator<LockConflict> {
  if (!clip.locks.locked && !clip.locks.elementIds.length) return;
  for (const ref of clipVariableReferences(clip)) {
    if (ref.id !== variableId) continue;
    if (clip.locks.locked) {
      yield { clipId: clip.id };
      return;
    }
    for (const elementId of clip.locks.elementIds) {
      if (!ref.elementId || elementId === ref.elementId) yield { clipId: clip.id, elementId };
    }
  }
}

/** 变量在每个候选上生效。原语只保护实际引用的对象，模板没有更细的可编辑边界。 */
export function* variableLockConflicts(
  work: ProjectedWork,
  variableId: string,
): Generator<LockConflict> {
  for (const clip of work.tracks.flatMap((track) => track.clips)) {
    yield* clipVariableLockConflicts(clip, variableId);
  }
}
