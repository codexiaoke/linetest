import {
  NarrationPayloadSchema,
  WorkDocumentSchema,
  type AnchorSpec,
  type ClipReviewFlag,
  type ProvenanceSource,
  type NarrationWord,
  type WorkDocument,
} from '@linetest/contracts';
import { clipAnchors } from './clip-window.js';
import { cueOffset, resolveClipRanges } from './timeline-resolver.js';
import { locateClip, requireItem } from './work-lookup.js';

/** 复核项保留原引用，元素和候选 ID 可准确定位失去词锚点的动作或特效。 */
export interface SourceReviewAnchor {
  clipId: string;
  elementId?: string;
  takeId?: string;
  anchor: AnchorSpec;
}

/** 仅返回新的内存作品与待人工复核项；锁定内容不因外部更新被隐式改写。 */
export interface SourceReconcileResult {
  work: WorkDocument;
  affectedClipIds: string[];
  unresolvedAnchors: SourceReviewAnchor[];
}

function sameWord(left: NarrationWord, right?: NarrationWord): boolean {
  return (
    right !== undefined &&
    left.id === right.id &&
    left.text === right.text &&
    left.startTick === right.startTick &&
    left.endTick === right.endTick
  );
}

/** 只有受本次更新影响的引用进入待办，不把作品已有的无关失效项重复上报。 */
function reviewWordAnchors(
  before: WorkDocument,
  after: WorkDocument,
  clipId: string,
  oldWords: NarrationWord[],
  newWords: NarrationWord[],
): SourceReconcileResult {
  const affected = new Set([clipId]);
  const unresolvedAnchors: SourceReviewAnchor[] = [];
  const old = resolveClipRanges(before);
  const current = resolveClipRanges(after);
  const oldById = new Map(oldWords.map((w) => [w.id, w]));
  const newById = new Map(newWords.map((w) => [w.id, w]));
  const changedWords = new Set([
    ...oldWords.filter((word) => !sameWord(word, newById.get(word.id))).map((word) => word.id),
    ...newWords.filter((word) => !oldById.has(word.id)).map((word) => word.id),
  ]);
  for (const cue of locateClip(after, clipId).clip.cues) changedWords.delete(cue.id);
  const moved = new Set<string>();
  for (const [id, range] of current.ranges) {
    if (
      range.startTick !== old.ranges.get(id)?.startTick ||
      current.invalid.has(id) !== old.invalid.has(id)
    )
      moved.add(id);
  }
  for (const owner of after.tracks.flatMap((track) => track.clips)) {
    for (const { anchor, elementId, takeId } of clipAnchors(owner)) {
      const directChange = anchor.targetClipId === clipId && changedWords.has(anchor.cueId);
      const ownPlacementChanged = anchor === owner.anchor && moved.has(owner.id);
      if (!directChange && !ownPlacementChanged && !moved.has(anchor.targetClipId)) continue;
      affected.add(owner.id);
      if (
        current.invalid.has(anchor.targetClipId) ||
        (ownPlacementChanged && current.invalid.has(owner.id)) ||
        (directChange && !newById.has(anchor.cueId))
      ) {
        unresolvedAnchors.push({
          clipId: owner.id,
          ...(elementId && { elementId }),
          ...(takeId && { takeId }),
          anchor,
        });
      }
    }
  }
  return { work: after, affectedClipIds: [...affected], unresolvedAnchors };
}

/** 更新指定候选的词表，以稳定词 ID 保持挂靠；失去目标的引用仍保留在作品中。 */
export function reconcileNarrationWords(
  work: WorkDocument,
  clipId: string,
  takeId: string,
  words: readonly NarrationWord[],
): SourceReconcileResult {
  const draft = WorkDocumentSchema.parse(work);
  const { clip } = locateClip(draft, clipId);
  const take = requireItem(clip.takes, takeId);
  if (take.payload.kind !== 'narration') throw new Error('词表更新需要旁白候选');
  const updated = NarrationPayloadSchema.parse({ ...take.payload, words });
  const oldWords = take.payload.words;
  if (
    oldWords.length === updated.words.length &&
    oldWords.every((word, i) => sameWord(word, updated.words[i]))
  ) {
    return { work: draft, affectedClipIds: [], unresolvedAnchors: [] };
  }
  if (!clip.locks.locked) take.payload = updated;
  if (clip.activeTakeId !== takeId || clip.locks.locked) {
    return { work: draft, affectedClipIds: [clip.id], unresolvedAnchors: [] };
  }
  return reviewWordAnchors(work, draft, clipId, oldWords, updated.words);
}

/** 源码从一基 startLine 起删除若干行并在同处插入新行，两个计数都允许为零。 */
export interface CodeLineChange {
  file: string;
  startLine: number;
  removedLineCount: number;
  addedLineCount: number;
}

/** 完全在改动之后的引用可精确平移；相交的引用保留原行号供人工核对，不推测内容对应关系。 */
export function reconcileCodeLines(
  work: WorkDocument,
  change: CodeLineChange,
): SourceReconcileResult {
  const { startLine, removedLineCount, addedLineCount } = change;
  if (
    !change.file.trim() ||
    !Number.isSafeInteger(startLine) ||
    startLine < 1 ||
    ![removedLineCount, addedLineCount].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new Error('源码行号或行数无效');
  const draft = WorkDocumentSchema.parse(work);
  const affected = new Set<string>();
  const delta = addedLineCount - removedLineCount;
  for (const track of draft.tracks) {
    for (const clip of track.clips) {
      for (const { source } of clip.provenance) {
        if (source.kind !== 'code' || source.file !== change.file || source.endLine < startLine)
          continue;
        if (source.startLine >= startLine + removedLineCount) {
          if (!delta) continue;
          if (!clip.locks.locked) {
            source.startLine += delta;
            source.endLine += delta;
            continue;
          }
        }
        if (removedLineCount || addedLineCount) affected.add(clip.id);
      }
    }
  }
  return {
    work: WorkDocumentSchema.parse(draft),
    affectedClipIds: [...affected],
    unresolvedAnchors: [],
  };
}

/** 源扫描报告按片段列出可持久化标记，并保留失效引用的候选身份。 */
export interface ProvenanceReconcileResult extends SourceReconcileResult {
  warnings: { clipId: string; reviewFlag: ClipReviewFlag }[];
}

function sourceKey(source: ProvenanceSource): string {
  switch (source.kind) {
    case 'code':
    case 'data':
      return source.file;
    case 'screenshot':
      return source.origin;
    case 'asset':
      return source.assetId;
  }
}

/** 以文件路径、截图来源或素材 ID 查询最新指纹；按出处 ID 提供的指纹可覆盖单条绑定。
 * 指纹仅表明出处变化，失锚以传入作品内已采用的节点与词为准。已知失效的引用仍保留原样。
 */
export function reconcileProvenanceChanges(
  work: WorkDocument,
  changedFingerprints: ReadonlyMap<string, string>,
  nowIso: string,
): ProvenanceReconcileResult {
  const clips = work.tracks.flatMap(({ clips }) => clips);
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const changed = new Map<string, string[]>();
  for (const clip of clips) {
    const ids = clip.provenance.flatMap(({ id, source, contentSha256 }) => {
      const latest = changedFingerprints.get(id) ?? changedFingerprints.get(sourceKey(source));
      return latest !== undefined &&
        contentSha256 !== undefined &&
        latest.toLowerCase() !== contentSha256.toLowerCase()
        ? [id]
        : [];
    });
    if (ids.length) changed.set(clip.id, ids);
  }
  if (!changed.size) return { work, affectedClipIds: [], unresolvedAnchors: [], warnings: [] };

  const { invalid } = resolveClipRanges(work);
  function changedUpstream(id: string): string[] {
    const visited = new Set<string>();
    const ids = new Set<string>();
    let current: string | undefined = id;
    while (current !== undefined && !visited.has(current)) {
      visited.add(current);
      for (const entry of changed.get(current) ?? []) ids.add(entry);
      current = invalid.has(current) ? byId.get(current)?.anchor?.targetClipId : undefined;
    }
    return [...ids];
  }

  const unresolvedAnchors: SourceReviewAnchor[] = [];
  const warnings: ProvenanceReconcileResult['warnings'] = [];
  const flags = new Map<string, ClipReviewFlag>();
  for (const clip of clips) {
    const provenanceIds = new Set(changed.get(clip.id));
    const unanchoredActionIds = new Set<string>();
    for (const { anchor, elementId, takeId } of clipAnchors(clip)) {
      const target = byId.get(anchor.targetClipId);
      if (
        target &&
        !invalid.has(target.id) &&
        cueOffset(target, anchor.cueId) !== undefined &&
        (anchor !== clip.anchor || !invalid.has(clip.id))
      )
        continue;
      const upstream = changedUpstream(anchor.targetClipId);
      if (!changed.has(clip.id) && !upstream.length) continue;
      for (const id of upstream) provenanceIds.add(id);
      unresolvedAnchors.push({
        clipId: clip.id,
        anchor,
        ...(elementId && { elementId }),
        ...(takeId && { takeId }),
      });
      if (takeId && elementId) unanchoredActionIds.add(elementId);
    }
    if (!provenanceIds.size) continue;
    const previous = clip.reviewFlag?.status === 'needs_review' ? clip.reviewFlag : undefined;
    const flag: ClipReviewFlag = {
      status: 'needs_review',
      reason: '外部来源内容已变更，请核对画面及动作挂靠',
      provenanceIds: [...new Set([...(previous?.provenanceIds ?? []), ...provenanceIds])],
      markedAt: nowIso,
      unanchoredActionIds: [
        ...new Set([...(previous?.unanchoredActionIds ?? []), ...unanchoredActionIds]),
      ],
    };
    flags.set(clip.id, flag);
    warnings.push({ clipId: clip.id, reviewFlag: flag });
  }
  const updated = {
    ...work,
    tracks: work.tracks.map((track) =>
      track.clips.some(({ id }) => flags.has(id))
        ? {
            ...track,
            clips: track.clips.map((clip) => {
              const reviewFlag = flags.get(clip.id);
              return reviewFlag ? { ...clip, reviewFlag } : clip;
            }),
          }
        : track,
    ),
  };
  return { work: updated, affectedClipIds: [...flags.keys()], unresolvedAnchors, warnings };
}
