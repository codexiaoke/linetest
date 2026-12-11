import { VideoToolSchemas } from '@linetest/contracts';
import { BATCH_NARRATION_SENTENCE_TIMEOUT_MS } from '../job-queue.js';
import { batchSynthesizeNarrationDraft, synthesizeNarrationDraft } from '../tts-service.js';
import { awaitToolJob, type ToolContext } from './tool-context.js';

/** 单句或批量配音：在任务队列中合成并生成非破坏性候选修改卡。 */
export async function synthesizeNarrationTool(
  ctx: ToolContext,
  input: unknown,
  name: 'synthesize_narration' | 'batch_synthesize_narration',
) {
  const { editor, queue, services } = ctx;
  const p = VideoToolSchemas[name].input.parse(input);
  const isSingle = 'clipId' in p;
  const sentenceTimeoutMs =
    services.narrationSentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS;
  // 队列无进展看门狗略宽于单句超时，确保单句卡死时由单句超时先触发并保留已完成句子的修改卡。
  const stallTimeoutMs = sentenceTimeoutMs + 15_000;
  const job = queue.enqueue(
    {
      kind: 'generate',
      title: isSingle ? `合成旁白配音 ${p.clipId}` : '批量合成旁白配音',
    },
    async (signal, progress, heartbeat) => {
      if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
      if (p.profileId !== undefined && !services.narrationOptions)
        throw new Error('找不到指定的语音配置档');
      const { options, synthesizer } = services.narrationOptions?.(p, signal) ?? {
        options: { voice: p.voice ?? services.defaultVoiceKey?.(), signal },
        synthesizer: services.speechSynthesizer?.(signal),
      };
      const synthOptions = {
        ...options,
        signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
        sentenceTimeoutMs: options.sentenceTimeoutMs ?? sentenceTimeoutMs,
        summary: p.summary,
        ...(p.speed !== undefined && { speed: p.speed }),
        ...(p.retimeStrategy && { retimeStrategy: p.retimeStrategy }),
        ...(p.supersedesCardId !== undefined && { supersedesCardId: p.supersedesCardId }),
      };
      return isSingle
        ? VideoToolSchemas.synthesize_narration.output.parse(
            await synthesizeNarrationDraft(
              editor,
              p.clipId,
              {
                ...synthOptions,
                text: p.text,
                takeLabel: p.takeLabel,
                onSentenceComplete: heartbeat,
              },
              synthesizer,
            ),
          )
        : VideoToolSchemas.batch_synthesize_narration.output.parse(
            await batchSynthesizeNarrationDraft(
              editor,
              {
                ...synthOptions,
                clipIds: p.clipIds,
                syncVisualTrack: p.syncVisualTrack,
                onProgress: progress,
                onHeartbeat: heartbeat,
              },
              synthesizer,
            ),
          );
    },
    undefined,
    {
      timeout: { kind: 'stall', ms: stallTimeoutMs },
      timeoutMessage: (policy) => {
        const duration =
          policy.ms >= 1000
            ? `${Math.max(1, Math.round(policy.ms / 1000))} 秒`
            : `${policy.ms} 毫秒`;
        return isSingle ? `语音合成 ${duration}无进展` : `批量配音 ${duration}无进展`;
      },
    },
  );
  // 断线时撤出排队任务，运行中的任务沿同一个队列取消入口释放资源。
  return awaitToolJob(ctx, job);
}
