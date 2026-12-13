import { randomUUID } from 'node:crypto';
import type { AssetRecord, EditProposal, MediaPayload } from '@linetest/contracts';
import { videoHasAudio } from '../asset-analysis-source.js';
import { MediaAnalysisError } from '../media-analysis/types.js';
import {
  extractVideoVoice,
  prepareVoiceExtract,
  VideoWithoutAudioError,
} from '../voice-extract.js';
import type { VideoVoice } from '../work-index-db.js';
import { awaitWithAbort } from '../work-media-session.js';
import type { ToolContext } from './tool-context.js';

/** 只透出已知错误，磁盘和子进程的原始异常可能含作品外路径。 */
function audioWarning(error: unknown) {
  if (error instanceof VideoWithoutAudioError) return '该视频没有音轨';
  let reason = '视频原声音轨解码失败';
  if (error instanceof MediaAnalysisError && error.code === 'UNSUPPORTED_CODEC') {
    reason =
      error.codec && /^[\w+-]+$/.test(error.codec)
        ? `该音频编码（${error.codec}）当前无法解码`
        : '该音频编码当前无法解码';
  } else if (
    error instanceof Error &&
    [
      '作品媒体会话未就绪',
      '未找到可用的 LGPL FFmpeg',
      '无法读取登记的音视频容器',
      '登记的素材文件无法读取或身份已变化',
      '登记的素材内容指纹不符或文件已变化',
      '无法识别视频原声音轨的声道数',
      '抽取的原声超过 512 MiB，请缩短视频后再试',
      '原声指纹已被外部引用或非音频素材占用',
      '原声归档标识或路径已被其他素材占用',
      '后台任务超时',
    ].includes(error.message)
  )
    reason = error.message;
  return '原声没有保留：' + reason;
}

// 同一作品快照中的原片登记已按内容去重。并发请求可以共享抽取任务，
// 最后一位等待者离开即移除引用，不跨作品缓存 WAV 字节。
const extracting = new WeakMap<
  AssetRecord,
  {
    id: string;
    result: Promise<Awaited<ReturnType<typeof extractVideoVoice>> | undefined>;
    users: number;
  }
>();

async function prepareVoice(ctx: ToolContext, video: AssetRecord) {
  const { editor, services, work, queue, request } = ctx;
  const known = editor.reusableVideoVoice(video);
  if (known) return known;
  const { mediaSession, ffmpegPath } = services;
  if (!mediaSession) throw new Error('作品媒体会话未就绪');
  request.throwIfAborted();
  let task = extracting.get(video);
  if (!task) {
    const job = queue.enqueue({ kind: 'prepare', title: '抽取视频原声' }, async (signal) => {
      try {
        return await extractVideoVoice(
          { directory: editor.repo.directory, mediaSession },
          work,
          video.id,
          signal,
          ffmpegPath,
        );
      } catch (error) {
        // 原片没有音轨属于正常结果，不把它标成后台任务失败。
        if (error instanceof VideoWithoutAudioError) return;
        throw error;
      }
    });
    task = { ...job, users: 0 };
    extracting.set(video, task);
  }
  task.users++;
  try {
    const extracted = await awaitWithAbort(task.result, request);
    if (!extracted) throw new VideoWithoutAudioError();
    return prepareVoiceExtract(ctx.base.accepted, extracted);
  } finally {
    if (--task.users === 0) {
      extracting.delete(video);
      if (request.aborted) queue.cancel(task.id);
    }
  }
}

/** 只处理普通放置入口，不接管精剪、录屏或蒙太奇的声音。作品已按原片指纹去重，
 * 同张卡每个视频最多抽一次，音轨内容相同的不同视频再按 WAV 指纹共用一份暂存。 */
export async function proposeMediaEdit(
  ctx: ToolContext,
  proposal: EditProposal,
  supersedesCardId?: string,
  audioDrafts = new Map<string, Buffer>(),
) {
  const { editor, work, services, request } = ctx;
  if (supersedesCardId) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const byVideo = new Map<string, MediaPayload[]>();
  for (const command of proposal.commands) {
    if (command.type !== 'add_clip' && command.type !== 'add_take') continue;
    const takes = command.type === 'add_clip' ? command.clip.takes : [command.take];
    for (const { payload } of takes) {
      if (payload.kind !== 'media' || payload.stream !== 'visual') continue;
      const group = byVideo.get(payload.assetId) ?? [];
      group.push(payload);
      byVideo.set(payload.assetId, group);
    }
  }
  const videoVoices: VideoVoice[] = [];
  const warnings: { assetId: string; message: string }[] = [];
  const batchId = randomUUID();
  for (const [assetId, payloads] of byVideo) {
    const video = work.assets.find((a) => a.id === assetId);
    if (video?.kind !== 'video') continue;
    ctx.base.assertCanGenerate();
    const analysis = services.analysis?.understanding(assetId);
    const audible = payloads.filter((p) => p.sourceAudio?.mode !== 'off');
    try {
      if (analysis?.sha256 === video.sha256 && !analysis.audio.hasAudio)
        throw new VideoWithoutAudioError();
      if (!audible.length) {
        // 关闭原声时仍要区分无音轨素材。已有分析结果时不再读原片。
        if (
          analysis?.sha256 !== video.sha256 &&
          services.mediaSession &&
          !(await videoHasAudio(
            { directory: editor.repo.directory, mediaSession: services.mediaSession },
            video,
            request,
            services.ffmpegPath,
          ))
        )
          throw new VideoWithoutAudioError();
        continue;
      }
      const prepared = await prepareVoice(ctx, video);
      const voice = prepared.bytes
        ? { ...prepared.asset, id: `voice-extract-draft-${batchId}-${prepared.asset.sha256}` }
        : prepared.asset;
      if (prepared.bytes) audioDrafts.set(voice.id, prepared.bytes);
      videoVoices.push({ videoId: assetId, videoSha256: video.sha256, voice });
      for (const payload of audible) payload.sourceAudio = { mode: 'on', assetId: voice.id };
    } catch (error) {
      request.throwIfAborted();
      if (error instanceof VideoWithoutAudioError) {
        for (const payload of payloads) delete payload.sourceAudio;
      }
      warnings.push({ assetId, message: audioWarning(error) });
    }
  }
  request.throwIfAborted();
  if (editor.repo.work !== ctx.base.accepted) throw new Error('抽取原声期间作品已变化，请重试');
  const { card } = ctx.proposeEdit(proposal, supersedesCardId, {
    audioDrafts,
    ...(videoVoices.length && { videoVoices }),
  });
  return { card, ...(warnings.length && { originalAudioWarnings: warnings }) };
}
