import { isDeepStrictEqual as equal } from 'node:util';
import {
  clipVariableReferences,
  formatShortCardId,
  WorkDocumentSchema,
  type Clip,
  type WorkDocument,
} from '@linetest/contracts';
import { assertCardRestoreLocks } from '@linetest/core';

const settings = ['aspectRatio', 'visualTheme', 'audioMix', 'pronunciationDict'] as const;

function changedIds<T extends { id: string }>(before: T[], after: T[]) {
  const old = new Map(before.map((item) => [item.id, item]));
  const current = new Map(after.map((item) => [item.id, item]));
  const ids = new Set([...old.keys(), ...current.keys()]);
  for (const id of ids) if (equal(old.get(id), current.get(id))) ids.delete(id);
  // 删除后以相同 ID 在别处重建时，内容可以相同，叠放顺序仍是实际变更。
  const retained = before.filter((item) => current.has(item.id));
  after
    .filter((item) => old.has(item.id))
    .forEach(({ id }, i) => {
      if (retained[i]?.id !== id) ids.add(id);
    });
  return ids;
}

function references(clip: Clip, targets: Set<string>) {
  if (clip.anchor) targets.add('clip:' + clip.anchor.targetClipId);
  for (const effect of clip.effects)
    if (effect.anchor) targets.add('clip:' + effect.anchor.targetClipId);
  for (const { source } of clip.provenance)
    if (source.kind === 'asset') targets.add('assets:' + source.assetId);
  for (const { payload } of clip.takes) {
    if ((payload.kind === 'media' || payload.kind === 'narration') && payload.assetId)
      targets.add('assets:' + payload.assetId);
    if (payload.kind === 'media' && payload.sourceAudio?.mode === 'on')
      targets.add('assets:' + payload.sourceAudio.assetId);
    if (payload.kind === 'primitive_scene')
      for (const { timing } of payload.actions)
        if ('anchor' in timing) targets.add('clip:' + timing.anchor.targetClipId);
  }
}

/** 按接受前后实际差异记索引，包含补位、转场清理、归档等隐式变化。不复制作品或媒体。 */
export function cardChange(before: WorkDocument, after: WorkDocument) {
  const ids = {
    variables: changedIds(before.variables ?? [], after.variables ?? []),
    tracks: changedIds(before.tracks, after.tracks),
    assets: changedIds(before.assets, after.assets),
    transitions: changedIds(before.transitions, after.transitions),
    annotations: changedIds(before.annotations, after.annotations),
    cuts: changedIds(before.cuts ?? [], after.cuts ?? []),
  };
  const fields = settings.filter((key) => !equal(before[key], after[key]));
  const writes = new Set<string>(fields);
  for (const [kind, keys] of Object.entries(ids))
    for (const id of keys) writes.add(kind + ':' + id);
  const depends = new Set<string>();
  const clips = new Set<string>();
  for (const trackId of ids.tracks) {
    const previous = before.tracks.find((t) => t.id === trackId)?.clips ?? [];
    const next = after.tracks.find((t) => t.id === trackId)?.clips ?? [];
    const touched = changedIds(previous, next);
    for (const clip of [...previous, ...next]) {
      if (!touched.has(clip.id)) continue;
      clips.add(clip.id);
      references(clip, depends);
    }
  }
  // 仅新增或重写候选内容才引入变量依赖，平移、裁切已有片段不能阻止单独撤销改值。
  if (clips.size) {
    const previous = new Map(before.tracks.flatMap((t) => t.clips).map((c) => [c.id, c]));
    for (const track of after.tracks) {
      for (const clip of track.clips) {
        if (!clips.has(clip.id)) continue;
        const old = previous.get(clip.id);
        const takes = clip.takes.filter(
          (t) => !equal(t.payload, old?.takes.find((p) => p.id === t.id)?.payload),
        );
        for (const { id } of clipVariableReferences({ takes })) depends.add('variables:' + id);
      }
    }
  }
  for (const work of [before, after]) {
    for (const t of work.transitions) {
      if (!ids.transitions.has(t.id)) continue;
      clips.add(t.fromClipId);
      clips.add(t.toClipId);
      if (t.soundAssetId) depends.add('assets:' + t.soundAssetId);
    }
    for (const a of work.annotations)
      if (ids.annotations.has(a.id) && a.clipId) clips.add(a.clipId);
  }
  for (const id of clips) writes.add('clip:' + id);
  const removedMain = before.tracks.some(
    (t) => t.kind === 'main' && !after.tracks.some((a) => a.id === t.id && a.kind === 'main'),
  );
  return { ids, fields, writes, depends, clips, removedMain };
}

type Change = ReturnType<typeof cardChange>;
type AppliedCard = { id: string; change: Change };

/** work 是通用撤销栈已有的上一步快照；撤销卡本身作为一步反向操作进入同一栈。 */
export interface HistoryStep {
  work: WorkDocument;
  conversationId?: string | undefined;
  cardId?: string | undefined;
  undoOfCardId?: string | undefined;
  change?: Change | undefined;
}

function intersects(left: Set<string>, right: Set<string>) {
  for (const key of left) if (right.has(key)) return true;
  return false;
}

/** 方案依赖只看前卡写入。撤销另查反方向，防止撤回后破坏已生效的引用。 */
export function dependsOnChange(earlier: Change, later: Change) {
  return intersects(earlier.writes, later.writes) || intersects(earlier.writes, later.depends);
}

const manualConflict = '后续手动编辑或其他操作改过同样的内容，无法单独撤销';

/** 仅替换仍与接受时相同的对象。被删对象按原有相邻对象定位，保留无关的后续新增项。 */
function restoreItems<T extends { id: string }>(
  before: T[],
  after: T[],
  current: T[],
  ids: Set<string>,
) {
  if (!ids.size) return current;
  const get = (items: T[]) => items.filter((item) => ids.has(item.id));
  if (!equal(get(after), get(current))) throw new Error(manualConflict);
  // 原地改动只占用原槽位，不能把后插到前面的轨道挪到其后。
  const retained = new Set(get(after).map((item) => item.id));
  const originals = get(before).filter((item) => retained.has(item.id));
  const replace = new Set(originals.map((item) => item.id));
  const restored = current.filter((item) => !ids.has(item.id) || replace.has(item.id));
  let slot = 0;
  for (const [i, item] of restored.entries()) {
    if (!replace.has(item.id)) continue;
    const original = originals[slot++];
    if (original) restored[i] = original;
  }
  if (get(before).length === originals.length) return restored;
  let index = 0;
  for (const item of before) {
    if (ids.has(item.id) && !retained.has(item.id)) restored.splice(index++, 0, item);
    else {
      const position = restored.findIndex((other) => other.id === item.id);
      if (position >= 0) index = position + 1;
    }
  }
  return restored;
}

/** 只读检查与实际撤销共用。倒序点名所有仍生效的冲突卡，即使后卡又把值改回也不跳过。 */
export function projectCardUndo(stack: readonly HistoryStep[], current: WorkDocument, id: string) {
  const undone = new Set<string>();
  const later: AppliedCard[] = [];
  for (let i = stack.length - 1; i >= 0; i--) {
    const step = stack[i];
    if (!step) continue;
    if (step.undoOfCardId) undone.add(step.undoOfCardId);
    if (!step.cardId || !step.change || undone.has(step.cardId)) continue;
    const { change, work: before } = step;
    if (step.cardId !== id) {
      later.push({ id: step.cardId, change });
      continue;
    }
    const blockers = later.filter(
      ({ change: other }) =>
        dependsOnChange(change, other) || intersects(change.depends, other.writes),
    );
    if (blockers.length)
      throw new Error(
        '后面的修改改过同样的内容，先撤销 ' +
          blockers.map((b) => formatShortCardId(b.id)).join('、'),
      );
    const after = stack[i + 1]?.work ?? current;
    return restoreChange(before, after, current, change, later);
  }
  throw new Error(undone.has(id) ? '这张修改已撤销' : '仅可撤销本次打开作品后接受的修改');
}

function restoreChange(
  before: WorkDocument,
  after: WorkDocument,
  current: WorkDocument,
  change: Change,
  later: AppliedCard[],
) {
  const next = { ...current };
  for (const track of current.tracks) {
    if (!change.ids.tracks.has(track.id)) continue;
    const accepted = after.tracks.find((t) => t.id === track.id);
    for (const clip of track.clips)
      if (
        (clip.locks.locked || clip.locks.elementIds.length) &&
        !equal(accepted?.clips.find((c) => c.id === clip.id)?.locks, clip.locks)
      )
        throw new Error('定稿锁阻挡了撤销');
  }
  for (const key of change.fields) {
    if (!equal(current[key], after[key])) throw new Error(manualConflict);
    if (Object.hasOwn(before, key)) Object.assign(next, { [key]: before[key] });
    else delete next[key];
  }
  const { ids } = change;
  if (ids.variables.size) {
    const restored = restoreItems(
      before.variables ?? [],
      after.variables ?? [],
      current.variables ?? [],
      ids.variables,
    );
    if (restored.length || before.variables) next.variables = restored;
    else delete next.variables;
  }
  next.tracks = restoreItems(before.tracks, after.tracks, current.tracks, ids.tracks);
  next.annotations = restoreItems(
    before.annotations,
    after.annotations,
    current.annotations,
    ids.annotations,
  );
  next.transitions = restoreItems(
    before.transitions,
    after.transitions,
    current.transitions,
    ids.transitions,
  );
  next.assets = restoreItems(before.assets, after.assets, current.assets, ids.assets);
  if (ids.cuts.size) {
    const cuts = restoreItems(before.cuts ?? [], after.cuts ?? [], current.cuts ?? [], ids.cuts);
    if (cuts.length || before.cuts?.length === 0) next.cuts = cuts;
    else delete next.cuts;
  }
  if (
    current.tracks.some((t) => t.kind === 'main') &&
    !next.tracks.some((t) => t.kind === 'main')
  ) {
    const cards = later.filter((b) => b.change.removedMain).map((b) => formatShortCardId(b.id));
    throw new Error(
      '作品必须保留至少一条主画轨' + (cards.length ? '，先撤销 ' + cards.join('、') : ''),
    );
  }
  const retainedClips = new Set(next.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  if (
    next.annotations.some(
      (a) =>
        a.clipId &&
        change.clips.has(a.clipId) &&
        !retainedClips.has(a.clipId) &&
        !ids.annotations.has(a.id),
    )
  )
    throw new Error('有后加的批注引用了这个片段，无法单独撤销');
  assertCardRestoreLocks(current, next, change.clips);
  const result = WorkDocumentSchema.safeParse(next);
  if (!result.success)
    throw new Error(
      '撤销后作品校验失败，' + result.error.issues.map((issue) => issue.message).join('、'),
    );
  return result.data;
}
