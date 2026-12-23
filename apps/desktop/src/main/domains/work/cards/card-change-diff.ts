import { isDeepStrictEqual as equal } from 'node:util';
import { clipVariableReferences, type Clip, type WorkDocument } from '@linetest/contracts';
import { resolveTimeline, timelineDuration } from '@linetest/core';

// 单独撤销换肤卡时，风格来源也须恢复，不能让目录标识与作品主题脱节。
const settings = [
  // 标题和来源共同决定后续命名权限，按卡撤销时必须一起还原，包括旧作品的缺省来源。
  'metadata',
  'aspectRatio',
  'visualTheme',
  'templateContext',
  'audioMix',
  'pronunciationDict',
] as const;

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

function takeReferences(payload: Clip['takes'][number]['payload'], targets: Set<string>) {
  if ((payload.kind === 'media' || payload.kind === 'narration') && payload.assetId)
    targets.add('assets:' + payload.assetId);
  if (payload.kind === 'media' && payload.sourceAudio?.mode === 'on')
    targets.add('assets:' + payload.sourceAudio.assetId);
  if (payload.kind !== 'primitive_scene') return;
  for (const { timing } of payload.actions)
    if ('anchor' in timing) targets.add('clip:' + timing.anchor.targetClipId);
}

function references(clip: Clip, targets: Set<string>) {
  if (clip.anchor) targets.add('clip:' + clip.anchor.targetClipId);
  for (const effect of clip.effects)
    if (effect.anchor) targets.add('clip:' + effect.anchor.targetClipId);
  for (const { source } of clip.provenance)
    if (source.kind === 'asset') targets.add('assets:' + source.assetId);
  for (const { payload } of clip.takes) takeReferences(payload, targets);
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

function collectChangedTrackClips(
  before: WorkDocument,
  after: WorkDocument,
  trackIds: ReadonlySet<string>,
  depends: Set<string>,
) {
  const clips = new Set<string>();
  for (const trackId of trackIds) {
    const previous = before.tracks.find((t) => t.id === trackId)?.clips ?? [];
    const next = after.tracks.find((t) => t.id === trackId)?.clips ?? [];
    const touched = changedIds(previous, next);
    for (const clip of [...previous, ...next]) {
      if (!touched.has(clip.id)) continue;
      clips.add(clip.id);
      references(clip, depends);
    }
  }
  return clips;
}

function collectBindingDeps(
  before: WorkDocument,
  after: WorkDocument,
  clips: Set<string>,
  depends: Set<string>,
) {
  // 新增和移除都依赖引用的值；替换绑定时，旧值和新值分别影响撤销和重放。
  if (!clips.size) return;
  const previous = bindings(before, clips);
  const next = bindings(after, clips);
  for (const [key, id] of previous) if (next.get(key) !== id) depends.add('variables:' + id);
  for (const [key, id] of next) if (previous.get(key) !== id) depends.add('variables:' + id);
}

function collectWorkEdgeClips(
  work: WorkDocument,
  ids: { transitions: ReadonlySet<string>; annotations: ReadonlySet<string> },
  clips: Set<string>,
  depends: Set<string>,
) {
  for (const t of work.transitions) {
    if (!ids.transitions.has(t.id)) continue;
    clips.add(t.fromClipId);
    clips.add(t.toClipId);
    if (t.soundAssetId) depends.add('assets:' + t.soundAssetId);
  }
  for (const a of work.annotations) if (ids.annotations.has(a.id) && a.clipId) clips.add(a.clipId);
}

function mainTrackDelta(before: WorkDocument, after: WorkDocument) {
  const removedMain = before.tracks.some(
    (t) => t.kind === 'main' && !after.tracks.some((a) => a.id === t.id && a.kind === 'main'),
  );
  const addedMain = after.tracks
    .filter(
      (t) => t.kind === 'main' && !before.tracks.some((a) => a.id === t.id && a.kind === 'main'),
    )
    .map((t) => t.id);
  return { removedMain, addedMain };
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
  const clips = collectChangedTrackClips(before, after, ids.tracks, depends);
  collectBindingDeps(before, after, clips, depends);
  collectWorkEdgeClips(before, ids, clips, depends);
  collectWorkEdgeClips(after, ids, clips, depends);
  for (const id of clips) writes.add('clip:' + id);
  const { removedMain, addedMain } = mainTrackDelta(before, after);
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

export type CardChange = ReturnType<typeof cardChange>;

/** work 是通用撤销栈已有的上一步快照；撤销卡本身作为一步反向操作进入同一栈。 */
export interface HistoryStep {
  work: WorkDocument;
  conversationId?: string | undefined;
  cardId?: string | undefined;
  undoOfCardId?: string | undefined;
  change?: CardChange | undefined;
}

export function intersects(left: Set<string>, right: Set<string>) {
  for (const key of left) if (right.has(key)) return true;
  return false;
}

/** 方案依赖只看前卡写入。撤销另查反方向，防止撤回后破坏已生效的引用。 */
export function dependsOnChange(earlier: CardChange, later: CardChange, inPlan = false) {
  // 撤销使用还原后的真实轨道数和时长核验，不影响后来已有其他可用主轨或时长的作品。
  if (inPlan) {
    const { duration } = earlier;
    if (duration && later.cutEnds.some((end) => duration.before < end && end <= duration.after))
      return true;
  }
  return intersects(earlier.writes, later.writes) || intersects(earlier.writes, later.depends);
}
