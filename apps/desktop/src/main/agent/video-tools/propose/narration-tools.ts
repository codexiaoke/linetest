import {
  BatchNarration,
  EditProposalSchema,
  SingleNarration,
  TICKS_PER_SECOND,
  type VideoToolInput,
} from '@linetest/contracts';
import {
  alignVoiceClipWithAsr,
  batchSynthesizeNarrationDraft,
  synthesizeNarrationDraft,
} from '../../../domains/speech/index.js';
import { sessionCards } from '../../../domains/work/index.js';
import { BATCH_NARRATION_SENTENCE_TIMEOUT_MS } from '../../../infra/job-queue.js';
import { awaitToolJob, type ToolContext } from '../tool-context.js';

type SynthesizeNarrationInput = Extract<
  VideoToolInput<'propose_narration'>,
  { mode: 'synthesize' }
>;

/** 只提交词时间候选，长停顿按片段相对秒数供用户复核，不裁切原录音。 */
export async function alignNarrationTool(
  ctx: ToolContext,
  input: Extract<VideoToolInput<'propose_narration'>, { mode: 'align' }>,
) {
  const { editor, work, request, services } = ctx;
  if (!services.alignLocalVoice) throw new Error('请先配置语音识别服务');
  ctx.base.assertCanGenerate();
  const { commands, silences } = await alignVoiceClipWithAsr({
    work,
    directory: editor.repo.directory,
    clipId: input.clipId,
    aligner: services.alignLocalVoice,
    signal: request,
    detectSilences: input.detectSilences === true,
    narrationWordsOnly: true,
  });
  request.throwIfAborted();
  if (ctx.base.accepted !== editor.repo.work)
    throw new Error('识别期间作品已修改，请重新发起口播对齐');
  const pauses = silences.map(
    ({ startTick, endTick }) =>
      (startTick / TICKS_PER_SECOND).toFixed(2) +
      '–' +
      (endTick / TICKS_PER_SECOND).toFixed(2) +
      ' 秒',
  );
  const summary =
    '对齐口播词时间' + (pauses.length ? '，片段内长停顿：' + pauses.join('、') + '（未裁剪）' : '');
  const card = editor.propose(EditProposalSchema.parse({ summary, commands }), {
    requireReview: true,
    base: ctx.base,
    supersedesCardId: input.supersedesCardId,
  });
  return { card };
}

interface NarrationJobCallbacks {
  readonly signal: AbortSignal;
  readonly progress: (fraction: number) => void;
  readonly heartbeat: () => void;
}

function resolveSynthesisOverrides(p: SynthesizeNarrationInput) {
  return {
    ...(p.speed !== undefined && { speed: p.speed }),
    ...(p.emotion !== undefined && { emotion: p.emotion }),
    ...(p.pitch !== undefined && { pitch: p.pitch }),
    ...(p.retimeStrategy && { retimeStrategy: p.retimeStrategy }),
    ...(p.supersedesCardId !== undefined && { supersedesCardId: p.supersedesCardId }),
  };
}

function resolveSynthesisConfig(
  ctx: ToolContext,
  p: SynthesizeNarrationInput,
  signal: AbortSignal,
) {
  const { services } = ctx;
  if (p.profileId !== undefined && !services.narrationOptions) {
    throw new Error('找不到指定的语音配置档');
  }
  const sentenceTimeoutMs =
    services.narrationSentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS;
  const { options, synthesizer } = services.narrationOptions?.(p, signal) ?? {
    options: { voice: p.voice ?? services.defaultVoiceKey?.(), signal },
    synthesizer: services.speechSynthesizer?.(signal),
  };
  return {
    synthesizer,
    synthOptions: {
      base: ctx.base,
      ...options,
      review: {
        cards: () => sessionCards(ctx.editor.log.state.messages),
        preview: (cardId: string) => ctx.editor.previewCard(cardId).work,
        generation: (cardId: string) =>
          ctx.editor.repo.index.cardConditions(cardId)?.narration?.generation,
      },
      profileId: p.profileId,
      signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      sentenceTimeoutMs: options.sentenceTimeoutMs ?? sentenceTimeoutMs,
      summary: p.summary,
      ...resolveSynthesisOverrides(p),
    },
  };
}

async function runNarrationSynthesis(
  ctx: ToolContext,
  p: SynthesizeNarrationInput,
  singleId: string | undefined,
  callbacks: NarrationJobCallbacks,
) {
  const { editor } = ctx;
  const { signal, progress, heartbeat } = callbacks;
  if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const { synthOptions, synthesizer } = resolveSynthesisConfig(ctx, p, signal);
  if (singleId) {
    const result = await synthesizeNarrationDraft(
      editor,
      singleId,
      {
        ...synthOptions,
        text: p.text,
        takeLabel: p.takeLabel,
        onSentenceComplete: heartbeat,
      },
      synthesizer,
    );
    return SingleNarration.output.parse({ ...result, clipId: singleId });
  }
  const firstClipId = p.clipIds?.length === 1 ? p.clipIds[0] : undefined;
  const batchTexts =
    p.textsByClip ?? (firstClipId && p.text !== undefined ? { [firstClipId]: p.text } : undefined);
  return BatchNarration.output.parse(
    await batchSynthesizeNarrationDraft(
      editor,
      {
        ...synthOptions,
        clipIds: p.clipIds,
        ...(batchTexts && { textsByClip: batchTexts }),
        ...(p.emotionsByClip && { emotionsByClip: p.emotionsByClip }),
        ...(p.speedsByClip && { speedsByClip: p.speedsByClip }),
        ...(p.takeLabel !== undefined && { takeLabel: p.takeLabel }),
        ...(p.syncVisualTrack !== undefined && { syncVisualTrack: p.syncVisualTrack }),
        onProgress: progress,
        onHeartbeat: heartbeat,
      },
      synthesizer,
    ),
  );
}

/** 单句或批量配音：在任务队列中合成并生成非破坏性候选修改卡。 */
export async function synthesizeNarrationTool(ctx: ToolContext, p: SynthesizeNarrationInput) {
  const { queue, services } = ctx;
  // 省略 clipIds 时批量补配，多个 ID、按片段映射或显式 syncVisualTrack（含 false）走批量；
  // 仅一个 ID 且省略 syncVisualTrack 与按片段映射时走单句。
  const hasPerClipMap =
    p.textsByClip !== undefined || p.emotionsByClip !== undefined || p.speedsByClip !== undefined;
  const singleId =
    p.clipIds?.length === 1 && p.syncVisualTrack === undefined && !hasPerClipMap
      ? p.clipIds[0]
      : undefined;
  const sentenceTimeoutMs =
    services.narrationSentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS;
  // 队列无进展看门狗略宽于单句超时，确保单句卡死时由单句超时先触发并保留已完成句子的修改卡。
  const stallTimeoutMs = sentenceTimeoutMs + 15_000;
  const job = queue.enqueue(
    {
      kind: 'generate',
      title: singleId ? `合成旁白配音 ${singleId}` : '批量合成旁白配音',
    },
    (signal, progress, heartbeat) =>
      runNarrationSynthesis(ctx, p, singleId, { signal, progress, heartbeat }),
    undefined,
    {
      timeout: { kind: 'stall', ms: stallTimeoutMs },
      timeoutMessage: (policy) => {
        const duration =
          policy.ms >= 1000
            ? `${Math.max(1, Math.round(policy.ms / 1000))} 秒`
            : `${policy.ms} 毫秒`;
        return singleId ? `语音合成 ${duration}无进展` : `批量配音 ${duration}无进展`;
      },
    },
  );
  // 断线时撤出排队任务，运行中的任务沿同一个队列取消入口释放资源。
  return awaitToolJob(ctx, job);
}
