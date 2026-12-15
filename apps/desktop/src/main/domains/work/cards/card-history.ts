import { isDeepStrictEqual as equal } from 'node:util';
import { formatShortCardId, WorkDocumentSchema, type WorkDocument } from '@linetest/contracts';
import { assertCardRestoreLocks, resolveTimeline, timelineDuration } from '@linetest/core';
import {
  cardChange,
  dependsOnChange,
  intersects,
  type CardChange,
  type HistoryStep,
} from './card-change-diff.js';

export { cardChange, dependsOnChange, type HistoryStep };

type Change = CardChange;
type AppliedCard = { id: string; change: Change };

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
    return restoreChange({ before, after, current, change, later, wasPresent });
  }
  throw new Error(undone.has(id) ? '这张修改已撤销' : '仅可撤销本次打开作品后接受的修改');
}

interface RestoreChangeContext {
  readonly before: WorkDocument;
  readonly after: WorkDocument;
  readonly current: WorkDocument;
  readonly change: Change;
  readonly later: readonly AppliedCard[];
  readonly wasPresent: (key: 'variables' | 'cuts') => boolean;
}

function assertUndoTrackLocks(
  current: WorkDocument,
  after: WorkDocument,
  trackIds: ReadonlySet<string>,
) {
  for (const track of current.tracks) {
    if (!trackIds.has(track.id)) continue;
    const accepted = after.tracks.find((t) => t.id === track.id);
    for (const clip of track.clips) {
      if (
        (clip.locks.locked || clip.locks.elementIds.length) &&
        !equal(accepted?.clips.find((c) => c.id === clip.id)?.locks, clip.locks)
      )
        throw new Error('定稿锁阻挡了撤销');
    }
  }
}

function restoreOptionalList(
  next: WorkDocument,
  key: 'variables' | 'cuts',
  ctx: RestoreChangeContext,
) {
  const ids = ctx.change.ids[key];
  if (!ids.size) return;
  if (key === 'variables') {
    const restored = restoreItems(
      ctx.before.variables ?? [],
      ctx.after.variables ?? [],
      ctx.current.variables ?? [],
      ids,
    );
    if (restored.length || ctx.wasPresent('variables')) next.variables = restored;
    else delete next.variables;
    return;
  }
  const restored = restoreItems(
    ctx.before.cuts ?? [],
    ctx.after.cuts ?? [],
    ctx.current.cuts ?? [],
    ids,
  );
  if (restored.length || ctx.wasPresent('cuts')) next.cuts = restored;
  else delete next.cuts;
}

function restoreWorkCollections(next: WorkDocument, ctx: RestoreChangeContext) {
  const { before, after, current, change } = ctx;
  const { ids } = change;
  for (const key of change.fields) {
    if (!equal(current[key], after[key])) throw new Error(manualConflict);
    if (Object.hasOwn(before, key)) Object.assign(next, { [key]: before[key] });
    else delete next[key];
  }
  restoreOptionalList(next, 'variables', ctx);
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
  restoreOptionalList(next, 'cuts', ctx);
}

function assertRestoredDurationBounds(next: WorkDocument, ctx: RestoreChangeContext) {
  const { current, change, later } = ctx;
  const { ids } = change;
  // 按卡撤销不应暗改用户随后留下的审片意见。仅阻挡本次新产生的越界，允许先撤销批注再撤销延长卡。
  if (
    (!next.cuts?.length && !next.annotations.length) ||
    (!ids.tracks.size && !ids.cuts.size && !ids.annotations.size)
  )
    return;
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
  if (!invalid.length) return;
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

function assertRestoredReferences(next: WorkDocument, ctx: RestoreChangeContext) {
  const { current, change, later } = ctx;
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
  const orphanedNote = next.annotations.some(
    (a) =>
      a.clipId &&
      change.clips.has(a.clipId) &&
      !retainedClips.has(a.clipId) &&
      !change.ids.annotations.has(a.id),
  );
  if (orphanedNote) throw new Error('有后加的批注引用了这个片段，无法单独撤销');
}

function restoreChange(ctx: RestoreChangeContext) {
  const { after, current, change } = ctx;
  const next = { ...current };
  assertUndoTrackLocks(current, after, change.ids.tracks);
  restoreWorkCollections(next, ctx);
  assertRestoredReferences(next, ctx);
  assertRestoredDurationBounds(next, ctx);
  assertCardRestoreLocks(current, next, change.clips);
  const result = WorkDocumentSchema.safeParse(next);
  if (!result.success)
    throw new Error(
      '撤销后作品校验失败，' + result.error.issues.map((issue) => issue.message).join('、'),
    );
  return result.data;
}
