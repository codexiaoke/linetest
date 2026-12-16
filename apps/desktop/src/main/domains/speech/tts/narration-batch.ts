import { randomUUID } from 'node:crypto';
import {
  EditProposalSchema,
  type Clip,
  type NarrationPayload,
  type Take,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { planVisualSyncToNarration } from '@linetest/core';
import type { ProposalBasePort, WorkEditorProposalPort } from '../../../infra/editor-ports.js';
import { BATCH_NARRATION_SENTENCE_TIMEOUT_MS } from '../../../infra/job-queue.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import type { WorkDomainPort } from '../../../infra/ports.js';
import { assembleNarration } from './narration-align.js';
import {
  draftNarrationId,
  generationBaseline,
  type GenerateNarrationOptions,
  type NarrationSynthesizer,
} from './narration-archive.js';
import {
  buildBatchResponse,
  formatZeroCompletedBatchError,
  type BatchNarrationFailure,
  type VisualSyncOutcome,
} from './narration-batch-report.js';
import {
  findNarration,
  rememberBatch,
  reuseMessage,
  sameNarrationPlan,
} from './reuse/narration.js';
import { applyNarration, assertNarrationAnchorsPreserved } from './narration-drafts-domain.js';
import {
  narrationCommands,
  narrationTarget,
  narrationTargets,
  retimeNarration,
} from './narration-retime.js';
import { prepareReadingText, redactSecretText } from './speech-gateway.js';

export type { BatchNarrationFailure };

export type BatchNarrationOptions<TBase extends ProposalBasePort = ProposalBasePort> =
  GenerateNarrationOptions & {
    clipIds?: string[] | undefined;
    summary?: string | undefined;
    syncVisualTrack?: boolean;
    /** 每完成一个片段时回传 0..1 进度，用于更新队列进度并重置看门狗。 */
    onProgress?: (fraction: number) => void;
    /** 单片段内多自然句合成完成时的心跳回调。 */
    onHeartbeat?: () => void;
    /** 导演返修时取代的旧待审卡（完整 ID 或 8 位短 ID）。 */
    supersedesCardId?: string | undefined;
    base?: TBase | undefined;
  };

function selectBatchTargets(
  domain: WorkDomainPort,
  work: WorkDocument,
  clipIds: readonly string[] | undefined,
) {
  const locked = (clip: Clip) => clip.locks.locked || clip.locks.elementIds.length > 0;
  const hasText = (payload: NarrationPayload) => Boolean(prepareReadingText(payload.text).trim());
  let targets;
  if (clipIds) {
    targets = [...new Set(clipIds)].map((id) => {
      const target = narrationTarget(work, id);
      if (locked(target.clip)) throw new Error('旁白已定稿，无法重新配音：' + id);
      if (!hasText(target.payload)) throw new Error('旁白正文为空：' + id);
      return target;
    });
  } else {
    targets = narrationTargets(work).filter(
      ({ clip, payload }) => !locked(clip) && hasText(payload),
    );
    // 默认先补齐尚无音频的旁白；全都有录音时才对未定稿的有正文旁白统一重配。
    const unvoiced = targets.filter(({ payload }) => !payload.assetId);
    if (unvoiced.length) targets = unvoiced;
  }
  if (!targets.length) throw new Error('找不到可配音的未定稿旁白');
  const starts = new Map(
    domain.resolve(work).clips.map(({ clipId, range }) => [clipId, range.startTick]),
  );
  return targets.sort(
    (a, b) =>
      (starts.get(a.clip.id) ?? a.clip.range.startTick) -
      (starts.get(b.clip.id) ?? b.clip.range.startTick),
  );
}

function applyBatchVisualSync(input: {
  domain: WorkDomainPort;
  work: WorkDocument;
  draft: WorkDocument;
  synthesizedClipIds: string[];
  allowShrink: boolean;
  commands: WorkCommand[];
  enabled: boolean;
}): VisualSyncOutcome {
  if (!input.enabled) {
    return {
      draft: input.draft,
      visualSynced: false,
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
    };
  }
  const { domain, work, synthesizedClipIds, allowShrink, commands } = input;
  const sync = planVisualSyncToNarration(work, input.draft, synthesizedClipIds, { allowShrink });
  if (sync.blockedByLockedClipIds.length) {
    throw new Error(
      '主画同步受定稿锁阻挡，请先解锁片段：' + sync.blockedByLockedClipIds.join('、'),
    );
  }
  commands.push(...sync.commands);
  const draft = domain.apply(input.draft, sync.commands, { source: 'agent' });
  return {
    draft,
    visualSynced: sync.commands.length > 0,
    clampedMainClips: sync.clampedMainClips,
    beatsNeedRealign: sync.beatsNeedRealign,
    beatsNeedRealignDetails: sync.beatsNeedRealignDetails,
    occlusionRelaxedMainClipIds: sync.occlusionRelaxedMainClipIds,
  };
}

interface BatchSynthesisState {
  draft: WorkDocument;
  audioDrafts: Map<string, Buffer>;
  commands: WorkCommand[];
  durations: Map<string, number>;
  batchId: string;
}

function applySynthesizedClipToBatch<TBase extends ProposalBasePort>(
  state: BatchSynthesisState,
  input: {
    editor: WorkEditorProposalPort<TBase>;
    clip: Clip;
    take: Take;
    payload: NarrationPayload;
    options: GenerateNarrationOptions;
    assembled: Awaited<ReturnType<typeof assembleNarration>>;
  },
): void {
  const { editor, clip, take, payload, options, assembled } = input;
  const { bytes, durationTicks, words } = assembled;
  const digest = sha256(bytes);
  const replacementPayload: NarrationPayload = {
    ...payload,
    words,
    assetId: undefined,
    sourceRange: undefined,
  };
  const replacement: Take = {
    ...take,
    id: randomUUID(),
    label: '配音候选',
    // 规划只使用新词表和时长，整批校验成功后才写入待审文件。
    payload: replacementPayload,
  };
  const retime = retimeNarration({
    editor,
    clip,
    replacement,
    durationTicks,
    options,
    work: state.draft,
  });
  state.draft = applyNarration({
    domain: editor.domain,
    work: state.draft,
    commands: narrationCommands(clip, replacement, retime),
    targets: new Set([clip.id]),
    options: { source: 'agent' },
  });
  const assetId = draftNarrationId(state.batchId, digest);
  state.commands.push(
    ...narrationCommands(
      clip,
      { ...replacement, payload: { ...replacementPayload, assetId } },
      retime,
    ),
  );
  state.audioDrafts.set(assetId, bytes);
  state.durations.set(clip.id, durationTicks);
}

async function synthesizeBatchTargets<TBase extends ProposalBasePort>(input: {
  editor: WorkEditorProposalPort<TBase>;
  base: TBase;
  targets: ReturnType<typeof selectBatchTargets>;
  options: GenerateNarrationOptions;
  batchInput: BatchNarrationOptions<TBase>;
  recordings: ReadonlyMap<string, Awaited<ReturnType<typeof assembleNarration>>>;
  injected?: NarrationSynthesizer | undefined;
}) {
  const { editor, base, targets, options, batchInput, injected } = input;
  const state: BatchSynthesisState = {
    draft: base.work,
    audioDrafts: new Map(),
    commands: [],
    durations: new Map(),
    batchId: randomUUID(),
  };
  const failedClips: BatchNarrationFailure[] = [];
  let stoppedAtIndex = -1;

  for (const [index, entry] of targets.entries()) {
    batchInput.signal?.throwIfAborted();
    base.assertCanGenerate();
    const { clip, take, payload } = narrationTarget(state.draft, entry.clip.id);
    let assembled: Awaited<ReturnType<typeof assembleNarration>>;
    try {
      assembled =
        input.recordings.get(clip.id) ??
        (await assembleNarration({
          directory: editor.repo.directory,
          displayText: payload.text,
          original: payload,
          options: { ...options, onSentenceComplete: () => batchInput.onHeartbeat?.() },
          injected,
        }));
    } catch (error) {
      // 主动取消或宿主关闭时中止整批操作，不产出半成品修改卡。
      if (batchInput.signal?.aborted) throw batchInput.signal.reason ?? error;
      const rawReason = error instanceof Error && error.message ? error.message : '语音合成失败';
      failedClips.push({
        clipId: clip.id,
        reason: redactSecretText(rawReason, batchInput.profile),
      });
      stoppedAtIndex = index;
      break;
    }
    batchInput.signal?.throwIfAborted();
    if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    if (editor.repo.work !== base.accepted) throw new Error('配音期间作品已修改，请重试');
    applySynthesizedClipToBatch(state, { editor, clip, take, payload, options, assembled });
    batchInput.onProgress?.(state.durations.size / targets.length);
  }
  const synthesizedClipIds = [...state.durations.keys()];
  const remainingClipIds =
    stoppedAtIndex >= 0 ? targets.slice(stoppedAtIndex + 1).map(({ clip }) => clip.id) : [];
  return { ...state, synthesizedClipIds, failedClips, remainingClipIds };
}

/**
 * 多句依时间轴顺序在同一草稿上排时，最终只提交一张包含声画及配音文件的修改卡。
 * 中途单句失败或单句超时时立即停止后续合成：
 * - 若已有已完成句子，照常为其执行排时/主画对齐并生成待审修改卡，同时返回失败句子、原因与剩余片段列表；
 * - 若外层任务被主动取消，或首句即失败（0 句完成），不创建修改卡并抛出明确错误。
 */
export async function batchSynthesizeNarrationDraft<
  TBase extends ProposalBasePort = ProposalBasePort,
>(
  editor: WorkEditorProposalPort<TBase>,
  input: BatchNarrationOptions<TBase>,
  injected?: NarrationSynthesizer,
) {
  if (input.supersedesCardId !== undefined) {
    editor.resolveOpenCard(input.supersedesCardId, 'supersede');
  }
  const base = input.base ?? editor.proposalBase({ supersedesCardId: input.supersedesCardId });
  const work = base.work;
  const options: GenerateNarrationOptions = {
    ...input,
    sentenceTimeoutMs: input.sentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS,
    retimeStrategy: input.retimeStrategy ?? 'ripple',
    pronunciationDict: input.pronunciationDict ?? work.pronunciationDict ?? [],
  };
  const targets = selectBatchTargets(editor.domain, work, input.clipIds);
  const generation = generationBaseline(input, work);
  base.assertCanGenerate();
  input.signal?.throwIfAborted();
  const found = findNarration({
    directory: editor.repo.directory,
    work,
    review: input.supersedesCardId ? undefined : options.review,
    generation,
    targets,
    planId: base.plan?.id,
  });
  const batch = await synthesizeBatchTargets({
    recordings: found?.audio ?? new Map(),
    editor,
    base,
    targets,
    options,
    batchInput: input,
    injected,
  });
  return finishBatch({ editor, base, input, batch, found, generation, total: targets.length });
}

function finishBatch<TBase extends ProposalBasePort>(context: {
  editor: WorkEditorProposalPort<TBase>;
  base: TBase;
  input: BatchNarrationOptions<TBase>;
  batch: Awaited<ReturnType<typeof synthesizeBatchTargets>>;
  found: ReturnType<typeof findNarration>;
  generation: ReturnType<typeof generationBaseline>;
  total: number;
}) {
  const { editor, base, input, batch, found, generation, total } = context;
  const { work } = base;
  const { domain } = editor;
  const { synthesizedClipIds, failedClips, remainingClipIds, commands, audioDrafts } = batch;
  if (failedClips.length > 0 && synthesizedClipIds.length === 0) {
    throw new Error(formatZeroCompletedBatchError(failedClips, remainingClipIds));
  }
  // 仅在 ripple 策略下随旁白收缩收拢主画；compress_gaps 保持总长不变，只响应溢出延展。
  const sync = applyBatchVisualSync({
    domain,
    work,
    draft: batch.draft,
    synthesizedClipIds,
    allowShrink: (input.retimeStrategy ?? 'ripple') === 'ripple',
    commands,
    enabled: input.syncVisualTrack !== false,
  });
  const defaultSummary =
    failedClips.length > 0
      ? `批量合成旁白配音（已完成 ${synthesizedClipIds.length}/${total} 句）`
      : '批量合成旁白配音';
  const summary = redactSecretText(input.summary?.trim() || defaultSummary, input.profile);
  assertNarrationAnchorsPreserved(domain, work, sync.draft, new Set(synthesizedClipIds));
  const reused = sameNarrationPlan(found, commands);
  if (!reused) rememberBatch(editor.repo.directory, generation, commands);
  const card =
    reused?.card ??
    editor.propose(EditProposalSchema.parse({ summary, commands }), {
      narrationClipIds: synthesizedClipIds,
      generation,
      audioDrafts,
      base,
      supersedesCardId: input.supersedesCardId,
    });
  return buildBatchResponse({
    card,
    domain,
    work,
    sync: reused ? { ...sync, draft: reused.work } : sync,
    ...batch,
    reuseMessage: reused ? reuseMessage : undefined,
  });
}
