import { randomUUID } from 'node:crypto';
import { AutoEditBranches, EditProposalSchema, TICKS_PER_SECOND } from '@linetest/contracts';
import { planTalkingHeadCut } from '@linetest/core';
import { extractVideoVoice, prepareVoiceExtract } from '../../../domains/speech/index.js';
import { TALKING_HEAD_REPLACEMENT_PREFIX } from '../../../domains/work/index.js';
import { awaitToolJob, type ToolContext } from '../tool-context.js';

function requireReadyTalkingHeadSource(ctx: ToolContext, assetId: string) {
  const videoAsset = ctx.work.assets.find((a) => a.id === assetId);
  if (videoAsset?.kind !== 'video') throw new Error('请选择作品内已登记的视频素材');
  const understanding = ctx.services.analysis?.understanding(assetId);
  if (
    ctx.services.analysis?.status(assetId)?.status !== 'done' ||
    understanding?.transcript.status !== 'done'
  ) {
    throw new Error(
      '这段素材还没有转写稿。先用 inspect_asset 看分析状态：还在分析就请用户稍等；在等云端识别同意，就用 request_from_user（kind: transcribe_consent）请用户确认；没有配置识别，就请用户在「设置 → 语音识别」里配置。',
    );
  }
  const mediaSession = ctx.services.mediaSession;
  if (!mediaSession) throw new Error('作品媒体会话未就绪');
  return { videoAsset, understanding, mediaSession };
}

/** 一次抽取只服务一次精剪卡。任务结束复核正式作品与连接，再由宿主接管待审 WAV。 */
export async function proposeTalkingHeadCutTool(
  ctx: ToolContext,
  input: ReturnType<typeof AutoEditBranches.talking_head_cut.input.parse>,
) {
  const { editor, work, services, request } = ctx;
  const schema = AutoEditBranches.talking_head_cut;
  const { summary, assetId, supersedesCardId, maxPauseSeconds, keepPauseSeconds, ...options } =
    input;
  delete options.plan;
  if (supersedesCardId) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const { videoAsset, understanding, mediaSession } = requireReadyTalkingHeadSource(ctx, assetId);
  ctx.base.assertCanGenerate();
  const extracted = await awaitToolJob(
    ctx,
    ctx.queue.enqueue({ kind: 'prepare', title: '抽取口播原声' }, (signal) =>
      extractVideoVoice({
        host: { directory: editor.repo.directory, mediaSession },
        work,
        videoId: assetId,
        signal,
        preferredFfmpeg: services.ffmpegPath,
      }),
    ),
  );
  request.throwIfAborted();
  if (editor.repo.work !== ctx.base.accepted)
    throw new Error('抽取原声期间作品已变化，请重新生成精剪卡');
  const prepared = prepareVoiceExtract(ctx.base.accepted, extracted);
  const batchId = randomUUID();
  const clipPrefix = options.replaceClipId === undefined ? '' : TALKING_HEAD_REPLACEMENT_PREFIX;
  let nextId = 0;
  const voiceAsset = prepared.bytes
    ? { ...prepared.asset, id: `voice-extract-draft-${batchId}-${extracted.sha256}` }
    : prepared.asset;
  const plan = planTalkingHeadCut(work, {
    videoAsset,
    voiceAsset: { ...voiceAsset, durationTicks: extracted.durationTicks },
    understanding,
    idFactory: () => `${clipPrefix}${batchId}-${++nextId}`,
    options: {
      ...options,
      maxPauseTicks:
        maxPauseSeconds === undefined ? undefined : Math.round(maxPauseSeconds * TICKS_PER_SECOND),
      keepPauseTicks:
        keepPauseSeconds === undefined
          ? undefined
          : Math.round(keepPauseSeconds * TICKS_PER_SECOND),
    },
  });
  const card = editor.propose(EditProposalSchema.parse({ summary, commands: plan.commands }), {
    base: ctx.base,
    supersedesCardId,
    talkingHead: { videoId: assetId, videoSha256: videoAsset.sha256, voice: voiceAsset },
    audioDrafts: prepared.bytes ? new Map([[voiceAsset.id, prepared.bytes]]) : new Map(),
  });
  return schema.output.parse({ card, ...plan.summary });
}
