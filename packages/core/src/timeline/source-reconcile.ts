import {
  NarrationPayloadSchema,
  WorkDocumentSchema,
  type AnchorSpec,
  type Clip,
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

interface WordReviewContext {
  before: WorkDocument;
  after: WorkDocument;
  clipId: string;
  oldWords: NarrationWord[];
  newWords: NarrationWord[];
}

interface ProvenanceScanContext {
  byId: ReadonlyMap<string, Clip>;
  changed: ReadonlyMap<string, string[]>;
  invalid: ReadonlySet<string>;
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

function collectChangedWordIds(
  after: WorkDocument,
  clipId: string,
  oldWords: readonly NarrationWord[],
  newWords: readonly NarrationWord[],
): { changedWords: Set<string>; newById: Map<string, NarrationWord> } {
  const oldById = new Map(oldWords.map((w) => [w.id, w]));
  const newById = new Map(newWords.map((w) => [w.id, w]));
  const changedWords = new Set([
    ...oldWords.filter((word) => !sameWord(word, newById.get(word.id))).map((word) => word.id),
    ...newWords.filter((word) => !oldById.has(word.id)).map((word) => word.id),
  ]);
  for (const cue of locateClip(after, clipId).clip.cues) changedWords.delete(cue.id);
  return { changedWords, newById };
}

function collectMovedClips(
  before: ReturnType<typeof resolveClipRanges>,
  after: ReturnType<typeof resolveClipRanges>,
): Set<string> {
  const moved = new Set<string>();
  for (const [id, range] of after.ranges) {
    if (
      range.startTick !== before.ranges.get(id)?.startTick ||
      after.invalid.has(id) !== before.invalid.has(id)
    ) {
      moved.add(id);
    }
  }
  return moved;
}

function collectClipWordAnchorReview(
  owner: Clip,
  state: {
    clipId: string;
    changedWords: ReadonlySet<string>;
    newById: ReadonlyMap<string, NarrationWord>;
    moved: ReadonlySet<string>;
    invalid: ReadonlySet<string>;
  },
  affected: Set<string>,
  unresolvedAnchors: SourceReviewAnchor[],
): void {
  for (const { anchor, elementId, takeId } of clipAnchors(owner)) {
    const directChange =
      anchor.targetClipId === state.clipId && state.changedWords.has(anchor.cueId);
    const ownPlacementChanged = anchor === owner.anchor && state.moved.has(owner.id);
    if (!directChange && !ownPlacementChanged && !state.moved.has(anchor.targetClipId)) continue;
    affected.add(owner.id);
    const isUnresolved =
      state.invalid.has(anchor.targetClipId) ||
      (ownPlacementChanged && state.invalid.has(owner.id)) ||
      (directChange && !state.newById.has(anchor.cueId));
    if (!isUnresolved) continue;
    unresolvedAnchors.push({
      clipId: owner.id,
      ...(elementId && { elementId }),
      ...(takeId && { takeId }),
      anchor,
    });
  }
}

/** 只有受本次更新影响的引用进入待办，不把作品已有的无关失效项重复上报。 */
function reviewWordAnchors(ctx: WordReviewContext): SourceReconcileResult {
  const affected = new Set([ctx.clipId]);
  const unresolvedAnchors: SourceReviewAnchor[] = [];
  const old = resolveClipRanges(ctx.before);
  const current = resolveClipRanges(ctx.after);
  const { changedWords, newById } = collectChangedWordIds(
    ctx.after,
    ctx.clipId,
    ctx.oldWords,
    ctx.newWords,
  );
  const moved = collectMovedClips(old, current);
  const state = {
    clipId: ctx.clipId,
    changedWords,
    newById,
    moved,
    invalid: current.invalid,
  };
  for (const owner of ctx.after.tracks.flatMap((track) => track.clips)) {
    collectClipWordAnchorReview(owner, state, affected, unresolvedAnchors);
  }
  return { work: ctx.after, affectedClipIds: [...affected], unresolvedAnchors };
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
  return reviewWordAnchors({
    before: work,
    after: draft,
    clipId,
    oldWords,
    newWords: updated.words,
  });
}

/** 源码从一基 startLine 起删除若干行并在同处插入新行，两个计数都允许为零。 */
export interface CodeLineChange {
  file: string;
  startLine: number;
  removedLineCount: number;
  addedLineCount: number;
}

function validateCodeLineChange(change: CodeLineChange): void {
  const { startLine, removedLineCount, addedLineCount } = change;
  const countsValid = [removedLineCount, addedLineCount].every(
    (n) => Number.isSafeInteger(n) && n >= 0,
  );
  if (!change.file.trim() || !Number.isSafeInteger(startLine) || startLine < 1 || !countsValid) {
    throw new Error('源码行号或行数无效');
  }
}

function reconcileClipCodeLines(clip: Clip, change: CodeLineChange, delta: number): boolean {
  const hasEdit = change.removedLineCount > 0 || change.addedLineCount > 0;
  let affected = false;
  for (const { source } of clip.provenance) {
    if (source.kind !== 'code' || source.file !== change.file || source.endLine < change.startLine)
      continue;
    if (source.startLine >= change.startLine + change.removedLineCount) {
      if (!delta) continue;
      if (!clip.locks.locked) {
        source.startLine += delta;
        source.endLine += delta;
        continue;
      }
    }
    if (hasEdit) affected = true;
  }
  return affected;
}

/** 完全在改动之后的引用可精确平移；相交的引用保留原行号供人工核对，不推测内容对应关系。 */
export function reconcileCodeLines(
  work: WorkDocument,
  change: CodeLineChange,
): SourceReconcileResult {
  validateCodeLineChange(change);
  const draft = WorkDocumentSchema.parse(work);
  const affected = new Set<string>();
  const delta = change.addedLineCount - change.removedLineCount;
  for (const clip of draft.tracks.flatMap((track) => track.clips)) {
    if (reconcileClipCodeLines(clip, change, delta)) affected.add(clip.id);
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

function findChangedProvenance(
  clips: readonly Clip[],
  changedFingerprints: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const changed = new Map<string, string[]>();
  for (const clip of clips) {
    const ids = clip.provenance.flatMap(({ id, source, contentSha256 }) => {
      const latest = changedFingerprints.get(id) ?? changedFingerprints.get(sourceKey(source));
      if (latest === undefined || contentSha256 === undefined) return [];
      return latest.toLowerCase() !== contentSha256.toLowerCase() ? [id] : [];
    });
    if (ids.length) changed.set(clip.id, ids);
  }
  return changed;
}

function collectChangedUpstream(id: string, ctx: ProvenanceScanContext): string[] {
  const visited = new Set<string>();
  const ids = new Set<string>();
  let current: string | undefined = id;
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    for (const entry of ctx.changed.get(current) ?? []) ids.add(entry);
    current = ctx.invalid.has(current) ? ctx.byId.get(current)?.anchor?.targetClipId : undefined;
  }
  return [...ids];
}

function isAnchorStillValid(clip: Clip, anchor: AnchorSpec, ctx: ProvenanceScanContext): boolean {
  const target = ctx.byId.get(anchor.targetClipId);
  return Boolean(
    target &&
    !ctx.invalid.has(target.id) &&
    cueOffset(target, anchor.cueId) !== undefined &&
    (anchor !== clip.anchor || !ctx.invalid.has(clip.id)),
  );
}

function mergeReviewFlag(
  previous: ClipReviewFlag | undefined,
  provenanceIds: ReadonlySet<string>,
  unanchoredActionIds: ReadonlySet<string>,
  nowIso: string,
): ClipReviewFlag {
  const existing = previous?.status === 'needs_review' ? previous : undefined;
  return {
    status: 'needs_review',
    reason: '外部来源内容已变更，请核对画面及动作挂靠',
    provenanceIds: [...new Set([...(existing?.provenanceIds ?? []), ...provenanceIds])],
    markedAt: nowIso,
    unanchoredActionIds: [
      ...new Set([...(existing?.unanchoredActionIds ?? []), ...unanchoredActionIds]),
    ],
  };
}

function collectClipProvenanceReview(
  clip: Clip,
  ctx: ProvenanceScanContext,
  nowIso: string,
  unresolvedAnchors: SourceReviewAnchor[],
): ClipReviewFlag | undefined {
  const provenanceIds = new Set(ctx.changed.get(clip.id));
  const unanchoredActionIds = new Set<string>();
  for (const { anchor, elementId, takeId } of clipAnchors(clip)) {
    if (isAnchorStillValid(clip, anchor, ctx)) continue;
    const upstream = collectChangedUpstream(anchor.targetClipId, ctx);
    if (!ctx.changed.has(clip.id) && !upstream.length) continue;
    for (const id of upstream) provenanceIds.add(id);
    unresolvedAnchors.push({
      clipId: clip.id,
      anchor,
      ...(elementId && { elementId }),
      ...(takeId && { takeId }),
    });
    if (takeId && elementId) unanchoredActionIds.add(elementId);
  }
  if (!provenanceIds.size) return undefined;
  return mergeReviewFlag(clip.reviewFlag, provenanceIds, unanchoredActionIds, nowIso);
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
  const changed = findChangedProvenance(clips, changedFingerprints);
  if (!changed.size) return { work, affectedClipIds: [], unresolvedAnchors: [], warnings: [] };

  const ctx: ProvenanceScanContext = {
    byId: new Map(clips.map((clip) => [clip.id, clip])),
    changed,
    invalid: resolveClipRanges(work).invalid,
  };
  const unresolvedAnchors: SourceReviewAnchor[] = [];
  const warnings: ProvenanceReconcileResult['warnings'] = [];
  const flags = new Map<string, ClipReviewFlag>();
  for (const clip of clips) {
    const flag = collectClipProvenanceReview(clip, ctx, nowIso, unresolvedAnchors);
    if (!flag) continue;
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
