import { randomUUID } from 'node:crypto';
import type { AssetRecord, EditProposal, MediaPayload } from '@linetest/contracts';
import { MediaAnalysisError, videoHasAudio } from '../../../domains/media/index.js';
import {
  VideoWithoutAudioError,
  extractVideoVoice,
  prepareVoiceExtract,
} from '../../../domains/speech/index.js';
import type { VideoVoice } from '../../../domains/work/index.js';
import { awaitWithAbort } from '../../../infra/abort.js';
import type { ToolContext } from '../tool-context.js';
import { EditDraft, type SyncVoicePlacement } from './edit-draft.js';
import { appendSyncedVoice } from './sync-video-voice.js';

const KNOWN_AUDIO_ERRORS = new Set([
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
]);

/** 只透出已知错误，磁盘和子进程的原始异常可能含作品外路径。 */
function audioWarning(error: unknown) {
  if (error instanceof VideoWithoutAudioError) return '该视频没有音轨';
  let reason = '视频原声音轨解码失败';
  if (error instanceof MediaAnalysisError && error.code === 'UNSUPPORTED_CODEC') {
    reason =
      error.codec && /^[\w+-]+$/.test(error.codec)
        ? `该音频编码（${error.codec}）当前无法解码`
        : '该音频编码当前无法解码';
  } else if (error instanceof Error && KNOWN_AUDIO_ERRORS.has(error.message)) {
    reason = error.message;
  }
  return '原声没有保留：' + reason;
}

// 同一作品快照中的原片登记已按内容去重。只有同版本的并发请求可以共享抽取任务，
// 最后一位等待者离开即移除引用，不跨作品缓存 WAV 字节。
interface Extraction {
  id: string;
  result: Promise<Awaited<ReturnType<typeof extractVideoVoice>> | undefined>;
  users: number;
}
const originalTasks = new WeakMap<AssetRecord, Extraction>();
const enhancedTasks = new WeakMap<AssetRecord, Extraction>();

async function prepareVoice(
  ctx: ToolContext,
  video: AssetRecord,
  enhanced: boolean,
): Promise<ReturnType<typeof prepareVoiceExtract>> {
  const { editor, services, work, queue, request } = ctx;
  const known = editor.reusableVideoVoice(video, enhanced);
  if (known) return known;
  const { mediaSession, ffmpegPath } = services;
  if (!mediaSession) throw new Error('作品媒体会话未就绪');
  request.throwIfAborted();
  const extracting = enhanced ? enhancedTasks : originalTasks;
  let task = extracting.get(video);
  if (!task) {
    const job = queue.enqueue({ kind: 'prepare', title: '抽取视频原声' }, async (signal) => {
      try {
        return await extractVideoVoice({
          host: { directory: editor.repo.directory, mediaSession },
          work,
          videoId: video.id,
          enhance: enhanced,
          signal,
          preferredFfmpeg: ffmpegPath,
        });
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

interface VideoAudioGroup {
  assetId: string;
  enhanced: boolean;
  payloads: MediaPayload[];
  sync: SyncVoicePlacement[];
}

function collectVideoAudio(proposal: EditProposal, draft: EditDraft) {
  const groups = new Map<string, VideoAudioGroup>();
  for (const command of proposal.commands) {
    if (command.type !== 'add_clip' && command.type !== 'add_take') continue;
    const takes = command.type === 'add_clip' ? command.clip.takes : [command.take];
    const options = command.type === 'add_clip' ? draft.videoAudio.get(command.clip.id) : undefined;
    const enhanced = options?.enhanced ?? false;
    for (const { payload } of takes) {
      if (payload.kind !== 'media' || payload.stream !== 'visual') continue;
      const { assetId } = payload;
      const key = `${enhanced}:${assetId}`;
      const group: VideoAudioGroup = groups.get(key) ?? {
        assetId,
        enhanced,
        payloads: [],
        sync: [],
      };
      // 同步旁白的画面必须始终静音，不能再进入原声回填或清除分支。
      if (options?.sync) group.sync.push(options.sync);
      else group.payloads.push(payload);
      groups.set(key, group);
    }
  }
  return groups.values();
}

async function verifyVideoHasAudioTrack(ctx: ToolContext, video: AssetRecord): Promise<void> {
  const { editor, services, request } = ctx;
  const analysis = services.analysis?.understanding(video.id);
  if (analysis?.sha256 === video.sha256) {
    if (!analysis.audio.hasAudio) throw new VideoWithoutAudioError();
    return;
  }
  if (!services.mediaSession) return;
  const hasAudio = await videoHasAudio(
    { directory: editor.repo.directory, mediaSession: services.mediaSession },
    video,
    request,
    services.ffmpegPath,
  );
  if (!hasAudio) throw new VideoWithoutAudioError();
}

interface BindVideoAudioState {
  readonly batchId: string;
  readonly voices: EditDraft;
  readonly audioDrafts: Map<string, Buffer>;
  readonly videoVoices: VideoVoice[];
  readonly warnings: { assetId: string; message: string }[];
}

async function extractGroupAudio(
  ctx: ToolContext,
  video: AssetRecord,
  group: VideoAudioGroup,
  state: BindVideoAudioState,
) {
  try {
    if (!group.payloads.some((p) => p.sourceAudio?.mode !== 'off') && !group.sync.length) {
      // 关闭原声时仍要区分无音轨素材。已有分析结果时不再读原片。
      await verifyVideoHasAudioTrack(ctx, video);
      return;
    }
    const analysis = ctx.services.analysis?.understanding(video.id);
    if (analysis?.sha256 === video.sha256 && !analysis.audio.hasAudio) {
      throw new VideoWithoutAudioError();
    }
    return await prepareVoice(ctx, video, group.enhanced);
  } catch (error) {
    ctx.request.throwIfAborted();
    if (error instanceof VideoWithoutAudioError) {
      for (const payload of group.payloads) delete payload.sourceAudio;
    }
    state.warnings.push({ assetId: video.id, message: audioWarning(error) });
  }
}

async function bindVideoOriginalAudio(
  ctx: ToolContext,
  video: AssetRecord,
  group: VideoAudioGroup,
  state: BindVideoAudioState,
) {
  ctx.base.assertCanGenerate();
  const { payloads, enhanced, sync } = group;
  const requested = payloads.filter((p) => p.sourceAudio?.mode !== 'off');
  const audible = requested.filter(
    (p) =>
      !p.playback ||
      (p.playback.mode === 'play' &&
        p.playback.speed === 1 &&
        !p.playback.reverse &&
        !p.playback.loop),
  );
  if (requested.length !== audible.length) {
    state.warnings.push({ assetId: video.id, message: '变速、倒放、循环或定格片段不播放原声' });
    if (!audible.length && !sync.length) return;
  }
  const prepared = await extractGroupAudio(ctx, video, group, state);
  if (!prepared) return;
  const voice = prepared.bytes
    ? { ...prepared.asset, id: `voice-extract-draft-${state.batchId}-${prepared.asset.sha256}` }
    : prepared.asset;
  if (prepared.bytes) state.audioDrafts.set(voice.id, prepared.bytes);
  state.videoVoices.push({
    videoId: video.id,
    videoSha256: video.sha256,
    voice,
    ...(enhanced && { enhanced }),
  });
  for (const payload of audible) payload.sourceAudio = { mode: 'on', assetId: voice.id };
  if (!sync.length) return;
  const analysis = ctx.services.analysis?.understanding(video.id);
  const segments =
    analysis?.sha256 === video.sha256 && analysis.transcript.status === 'done'
      ? analysis.transcript.result.segments
      : [];
  for (const placement of sync)
    appendSyncedVoice(state.voices, { ...placement, sourceVideoId: video.id }, voice, segments);
}

/** 高层排片与底层提案共用原声绑定。作品已按原片指纹去重，
 * 同张卡每个视频的每个版本最多抽一次，相同音轨再按 WAV 指纹共用一份暂存。 */
export async function proposeMediaEdit(
  ctx: ToolContext,
  proposal: EditProposal,
  supersedesCardId?: string,
  draft = new EditDraft(ctx.work),
) {
  const { editor, work, request } = ctx;
  if (supersedesCardId) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const { audioDrafts } = draft;
  const state: BindVideoAudioState = {
    batchId: randomUUID(),
    voices: new EditDraft(draft.work),
    audioDrafts,
    videoVoices: [],
    warnings: [],
  };
  for (const group of collectVideoAudio(proposal, draft)) {
    const video = work.assets.find((a) => a.id === group.assetId);
    if (video?.kind === 'video') await bindVideoOriginalAudio(ctx, video, group, state);
  }
  proposal.commands.push(...state.voices.commands);
  request.throwIfAborted();
  if (editor.repo.work !== ctx.base.accepted) throw new Error('抽取原声期间作品已变化，请重试');
  const { card } = ctx.proposeEdit(proposal, supersedesCardId, {
    audioDrafts,
    ...(state.videoVoices.length && { videoVoices: state.videoVoices }),
  });
  return { card, ...(state.warnings.length && { originalAudioWarnings: state.warnings }) };
}
