import type { Clip, ModificationCard, NarrationPayload, WorkDocument } from '@linetest/contracts';
import type { BeatsNeedRealignDetail, ClampedMainClip } from '@linetest/core';
import type { WorkDomainPort } from '../../../infra/ports.js';
import { narrationTarget, narrationTargets } from './narration-retime.js';
import { prepareReadingText } from './speech-gateway.js';

/** 批量配音主画同步结果摘要。 */
export interface VisualSyncOutcome {
  draft: WorkDocument;
  visualSynced: boolean;
  clampedMainClips: ClampedMainClip[];
  beatsNeedRealign: string[];
  beatsNeedRealignDetails: BeatsNeedRealignDetail[];
  occlusionRelaxedMainClipIds: string[];
}

/** 批量合成失败条目。 */
export interface BatchNarrationFailure {
  clipId: string;
  reason: string;
}

function formatClipHeading(title: string, clipId: string): string {
  return `「${title.trim() || clipId}」`;
}

export function formatZeroCompletedBatchError(
  failedClips: readonly BatchNarrationFailure[],
  remainingClipIds: readonly string[],
): string {
  const failureSummary = failedClips.map((item) => `${item.clipId}（${item.reason}）`).join('；');
  const remainingNote =
    remainingClipIds.length > 0
      ? `；已停止后续 ${remainingClipIds.length} 句（${remainingClipIds.join('、')}）`
      : '';
  return `已完成 0 句，失败 ${failedClips.length} 句：${failureSummary}${remainingNote}`;
}

export function formatBatchNarrationMessage(input: {
  work: WorkDocument;
  draft: WorkDocument;
  synthesizedClipIds: readonly string[];
  failedClips: readonly BatchNarrationFailure[];
  remainingClipIds: readonly string[];
  clampedMainClips: readonly ClampedMainClip[];
  beatsNeedRealignDetails: readonly BeatsNeedRealignDetail[];
  occlusionRelaxedMainClipIds: readonly string[];
}): string | undefined {
  const {
    work,
    draft,
    synthesizedClipIds,
    failedClips,
    remainingClipIds,
    clampedMainClips,
    beatsNeedRealignDetails,
    occlusionRelaxedMainClipIds,
  } = input;
  const workClipsById = new Map(
    work.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const trackKindById = new Map(draft.tracks.map(({ id, kind }) => [id, kind] as const));
  const messageParts: string[] = [];

  if (failedClips.length > 0) {
    const failureSummary = failedClips.map((item) => `${item.clipId}（${item.reason}）`).join('；');
    const remainingNote =
      remainingClipIds.length > 0
        ? `；已停止后续 ${remainingClipIds.length} 句（${remainingClipIds.join('、')}），可将未完成片段传入 clipIds 续配`
        : '';
    messageParts.push(
      `已完成 ${synthesizedClipIds.length} 句，失败 ${failedClips.length} 句：${failureSummary}${remainingNote}`,
    );
  }
  if (clampedMainClips.length > 0) {
    const clampedSummary = clampedMainClips
      .map(
        (item) =>
          `${formatClipHeading(item.title, item.clipId)}（未收拢 ${item.unappliedSeconds.toFixed(2)}s，${item.reason}，clipId ${item.clipId}）`,
      )
      .join('；');
    messageParts.push(
      `有 ${clampedMainClips.length} 个主画受最小时长安全边界钳位，未能收拢的时长已保留为镜头内尾部停顿并同步回退后续旁白以防整片错位：${clampedSummary}`,
    );
  }
  if (occlusionRelaxedMainClipIds.length > 0) {
    const relaxedSummary = occlusionRelaxedMainClipIds
      .map(
        (clipId) =>
          `${formatClipHeading(workClipsById.get(clipId)?.title ?? '', clipId)}（clipId ${clipId}）`,
      )
      .join('、');
    messageParts.push(
      `以下 ${occlusionRelaxedMainClipIds.length} 个主画被原理模板完全遮挡，已按画面不可见放开动画时长限制以充分收拢镜头：${relaxedSummary}`,
    );
  }
  if (beatsNeedRealignDetails.length > 0) {
    const realignSummary = beatsNeedRealignDetails
      .map((detail) => {
        const kind = trackKindById.get(detail.trackId);
        const layerLabel = kind === 'overlay' ? '叠加层' : kind === 'main' ? '主画轨' : '画面轨';
        const metaParts = [
          ...(detail.templateId ? [detail.templateId] : []),
          `${layerLabel} ${detail.startSeconds.toFixed(2)}–${detail.endSeconds.toFixed(2)}s`,
          `clipId ${detail.clipId}`,
        ];
        return `${formatClipHeading(detail.title, detail.clipId)}（${metaParts.join('，')}）`;
      })
      .join('；');
    messageParts.push(
      `以下 ${beatsNeedRealignDetails.length} 个含 beats/stages 的模板或自定义画面时长已变化，建议采用后结合新词时间戳重算节拍（可用 propose_scene({ kind: "template", clipId }) 原位替换）：${realignSummary}`,
    );
  }
  return messageParts.length > 0 ? messageParts.join('\n') : undefined;
}

export function collectClipResults(
  domain: WorkDomainPort,
  draft: WorkDocument,
  synthesizedClipIds: readonly string[],
) {
  const resolvedRanges = new Map(
    domain.resolve(draft).clips.map((item) => [item.clipId, item.range] as const),
  );
  const rangesByClip: Record<string, { startTick: number; endTick: number }> = {};
  const wordsByClip: Record<string, NarrationPayload['words']> = {};
  for (const id of synthesizedClipIds) {
    const resolvedRange = resolvedRanges.get(id);
    if (resolvedRange) rangesByClip[id] = resolvedRange;
    const clip = draft.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
    const active = clip?.takes.find((t) => t.id === clip.activeTakeId)?.payload;
    if (active?.kind === 'narration') wordsByClip[id] = active.words;
  }
  return { rangesByClip, wordsByClip };
}

/** 按时间轴顺序选出待合成的未定稿旁白片段，支持 textsByClip 批量改稿覆盖正文。 */
export function selectBatchTargets(
  domain: WorkDomainPort,
  work: WorkDocument,
  clipIds: readonly string[] | undefined,
  textsByClip?: Readonly<Record<string, string>>,
) {
  const locked = (clip: Clip) => clip.locks.locked || clip.locks.elementIds.length > 0;
  const hasText = (text: string) => Boolean(prepareReadingText(text).trim());
  const requestedIds =
    clipIds || textsByClip
      ? [...new Set([...(clipIds ?? []), ...Object.keys(textsByClip ?? {})])]
      : undefined;
  let targets;
  if (requestedIds) {
    targets = requestedIds.map((id) => {
      const target = narrationTarget(work, id);
      if (locked(target.clip)) throw new Error('旁白已定稿，无法重新配音：' + id);
      const text = textsByClip?.[id] ?? target.payload.text;
      if (!hasText(text)) throw new Error('旁白正文为空：' + id);
      return { ...target, payload: { ...target.payload, text } };
    });
  } else {
    targets = narrationTargets(work).filter(
      ({ clip, payload }) => !locked(clip) && hasText(payload.text),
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

/** 汇总批量配音修改卡、各片段时长/词表及同步提示信息。 */
export function buildBatchResponse(input: {
  card: ModificationCard;
  reuseMessage?: string | undefined;
  domain: WorkDomainPort;
  work: WorkDocument;
  sync: VisualSyncOutcome;
  durations: Map<string, number>;
  synthesizedClipIds: string[];
  failedClips: BatchNarrationFailure[];
  remainingClipIds: string[];
}) {
  const { card, domain, work, sync, durations, synthesizedClipIds, failedClips, remainingClipIds } =
    input;
  const notice = formatBatchNarrationMessage({
    work,
    draft: sync.draft,
    synthesizedClipIds,
    failedClips,
    remainingClipIds,
    clampedMainClips: sync.clampedMainClips,
    beatsNeedRealignDetails: sync.beatsNeedRealignDetails,
    occlusionRelaxedMainClipIds: sync.occlusionRelaxedMainClipIds,
  });
  const message = [input.reuseMessage, notice].filter(Boolean).join('\n');
  const { rangesByClip, wordsByClip } = collectClipResults(domain, sync.draft, synthesizedClipIds);
  return {
    card,
    synthesizedClipIds,
    durationByClip: Object.fromEntries(durations),
    ...(Object.keys(rangesByClip).length > 0 ? { rangesByClip } : {}),
    ...(Object.keys(wordsByClip).length > 0 ? { wordsByClip } : {}),
    visualSynced: sync.visualSynced,
    ...(sync.clampedMainClips.length > 0 ? { clampedMainClips: sync.clampedMainClips } : {}),
    ...(sync.beatsNeedRealign.length > 0 ? { beatsNeedRealign: sync.beatsNeedRealign } : {}),
    ...(sync.beatsNeedRealignDetails.length > 0
      ? { beatsNeedRealignDetails: sync.beatsNeedRealignDetails }
      : {}),
    ...(sync.occlusionRelaxedMainClipIds.length > 0
      ? { occlusionRelaxedMainClipIds: sync.occlusionRelaxedMainClipIds }
      : {}),
    ...(failedClips.length > 0 ? { failedClips } : {}),
    ...(remainingClipIds.length > 0 ? { remainingClipIds } : {}),
    ...(message ? { message } : {}),
  };
}
