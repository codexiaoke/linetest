import { isDeepStrictEqual as equal } from 'node:util';
import {
  clipVariableReferences,
  formatShortCardId,
  WorkDocumentSchema,
  type Clip,
  type WorkDocument,
} from '@linetest/contracts';
import { assertCardRestoreLocks, resolveTimeline, timelineDuration } from '@linetest/core';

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

/** 对象内其他字段、轨道归属或播放区间发生变化，均不代表读写了变量绑定。 */
function bindings(work: WorkDocument, clips: Set<string>) {
  const result = new Map<string, string>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      if (!clips.has(clip.id)) continue;
      for (const { id, takeId, elementId, path } of clipVariableReferences(clip))
        result.set(JSON.stringify([clip.id, takeId, elementId, path]), id);
    }
  }
  return result;
}

/** 按接受前后实际差异记索引，包含补位、转场清理、归档等隐式变化。不复制作品或媒体。 */
export function cardChange(before: WorkDocument, after: WorkDocument, readsDictionary = false) {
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
  if (readsDictionary) depends.add('pronunciationDict');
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
  // 新增和移除都依赖引用的值；替换绑定时，旧值和新值分别影响撤销和重放。
  if (clips.size) {
    const previous = bindings(before, clips);
    const next = bindings(after, clips);
    for (const [key, id] of previous) if (next.get(key) !== id) depends.add('variables:' + id);
    for (const [key, id] of next) if (previous.get(key) !== id) depends.add('variables:' + id);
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
  const addedMain = after.tracks
    .filter(
      (t) => t.kind === 'main' && !before.tracks.some((a) => a.id === t.id && a.kind === 'main'),
    )
    .map((t) => t.id);
  const duration = ids.tracks.size
    ? {
        before: timelineDuration(resolveTimeline(before)),
        after: timelineDuration(resolveTimeline(after)),
      }
    : undefined;
  const cutEnds = (after.cuts ?? [])
    .filter((c) => ids.cuts.has(c.id))
    .map((c) => c.segments.at(-1)?.endTick ?? 0);
  return { ids, fields, writes, depends, clips, removedMain, addedMain, duration, cutEnds };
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
export function dependsOnChange(earlier: Change, later: Change, inPlan = false) {
  // 撤销使用还原后的真实轨道数和时长核验，不影响后来已有其他可用主轨或时长的作品。
  if (inPlan) {
    const { duration } = earlier;
    if (duration && later.cutEnds.some((end) => duration.before < end && end <= duration.after))
      return true;
  }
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
    // 乱序撤销时本卡前态可能仍含已撤销的其他项。回看本轮首次填表前的快照，
    // 只在还原最后一项时区分作品原本省略字段还是显式保存了 []。
    const wasPresent = (key: 'variables' | 'cuts') => {
      for (let j = i; j >= 0; j--) {
        const items = stack[j]?.work[key];
        if (!items?.length) return items !== undefined;
      }
      return true;
    };
    return restoreChange(before, after, current, change, later, wasPresent);
  }
  throw new Error(undone.has(id) ? '这张修改已撤销' : '仅可撤销本次打开作品后接受的修改');
}

function restoreChange(
  before: WorkDocument,
  after: WorkDocument,
  current: WorkDocument,
  change: Change,
  later: AppliedCard[],
  wasPresent: (key: 'variables' | 'cuts') => boolean,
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
    if (restored.length || wasPresent('variables')) next.variables = restored;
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
    if (cuts.length || wasPresent('cuts')) next.cuts = cuts;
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
  // 按卡撤销不应暗改用户随后留下的审片意见。仅阻挡本次新产生的越界，允许先撤销批注再撤销延长卡。
  if (
    (next.cuts?.length || next.annotations.length) &&
    (ids.tracks.size || ids.cuts.size || ids.annotations.size)
  ) {
    const duration = timelineDuration(resolveTimeline(next));
    const previous = timelineDuration(resolveTimeline(current));
    for (const note of next.annotations) {
      const end = note.atTick + (note.durationTicks ?? 0);
      if (end > duration && (end <= previous || ids.annotations.has(note.id)))
        throw new Error('撤销会使批注超出片尾，请先撤销相关批注');
    }
    const invalid = (next.cuts ?? []).filter((cut) => {
      const end = cut.segments.at(-1)?.endTick ?? 0;
      // 原片单独缩短造成的旧越界不妨碍撤销无关修改；新恢复的清单也必须能使用。
      return end > duration && (end <= previous || ids.cuts.has(cut.id));
    });
    if (invalid.length) {
      const cards = later.filter((c) => invalid.some((cut) => c.change.ids.cuts.has(cut.id)));
      const titles = invalid.map((c) => '「' + c.title + '」').join('、');
      throw new Error(
        '撤销会使精华版' +
          titles +
          '超出作品时长，' +
          (cards.length
            ? '先撤销 ' + cards.map((c) => formatShortCardId(c.id)).join('、')
            : '请先调整剪辑清单'),
      );
    }
  }
  assertCardRestoreLocks(current, next, change.clips);
  const result = WorkDocumentSchema.safeParse(next);
  if (!result.success)
    throw new Error(
      '撤销后作品校验失败，' + result.error.issues.map((issue) => issue.message).join('、'),
    );
  return result.data;
}
