import { lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AssetRecord, WorkCommand, WorkDocument } from '@linetest/contracts';
import { AUDIO_MIX_SAMPLE_RATE } from '../renderer/features/preview/audio-schedule.js';
import { workPath } from './acp-policy.js';
import {
  ANALYSIS_FORMATS,
  analysisFfmpeg,
  checkAnalysisContainer,
  withAnalysisSource,
  type AnalysisSourceHost,
} from './asset-analysis-source.js';
import { createFileAtomic } from './atomic-fs.js';
import {
  ANALYSIS_INPUT_ARGS,
  detectUnsupportedCodecError,
  runFfmpegProcess,
} from './media-analysis/ffmpeg-runner.js';
import { MediaAnalysisError } from './media-analysis/types.js';
import { sha256 } from './scene-files.js';
import { wavFileDuration } from './wav.js';
import type { WorkEditor } from './work-editor.js';

/** 宿主抽取原声的正式归档前缀，供分析队列识别派生资产。 */
export const VOICE_EXTRACT_PREFIX = 'assets/voice-extract-';

type WorkAssets = Pick<WorkDocument, 'assets'>;

/** 只接受作品内登记的视频 ID。FFmpeg 直接读原件，读取前后由媒体会话核验身份。
 * 输出为独占临时目录中的 PCM16 WAV；子进程随 signal 终止并退出后，统一回收临时文件。 */
export async function extractVideoVoice(
  host: AnalysisSourceHost,
  work: WorkAssets,
  videoId: string,
  signal: AbortSignal,
  preferredFfmpeg?: string,
) {
  const video = work.assets.find(({ id }) => id === videoId);
  if (video?.kind !== 'video') throw new Error('请选择作品内已登记的视频素材');
  const ffmpeg = await analysisFfmpeg(preferredFfmpeg, signal);
  return withAnalysisSource(host, video, signal, async (path, verifyUnchanged) => {
    await checkAnalysisContainer(ffmpeg, path, 'video', signal);
    const temp = await mkdtemp(join(tmpdir(), 'linetest-voice-extract-'));
    try {
      const wav = join(temp, 'voice.wav');
      const run = await runFfmpegProcess(
        ffmpeg,
        [
          ...ANALYSIS_INPUT_ARGS,
          '-format_whitelist',
          ANALYSIS_FORMATS,
          '-i',
          path,
          '-map',
          '0:a:0',
          '-map_metadata',
          '-1',
          // 以视频时间零点对齐首样本，音轨晚入时保留前导静音。
          '-af',
          `aresample=${AUDIO_MIX_SAMPLE_RATE}:async=1:first_pts=0`,
          '-ac',
          '2',
          '-c:a',
          'pcm_s16le',
          '-fflags',
          '+bitexact',
          '-f',
          'wav',
          '-n',
          wav,
        ],
        { signal },
      );
      if (run.exitCode !== 0) {
        const log = run.stderrHead + '\n' + run.stderrTail;
        if (/^Stream map .* matches no streams/m.test(log))
          throw new Error('该视频素材没有音轨，无法抽取原声');
        throw (
          detectUnsupportedCodecError(log, 'audio') ??
          new MediaAnalysisError('FFMPEG_FAILED', '视频原声音轨解码失败')
        );
      }
      await verifyUnchanged();
      const durationTicks = wavFileDuration(wav);
      const bytes = await readFile(wav, { signal });
      return { bytes, durationTicks, sha256: sha256(bytes), licenseStatus: video.licenseStatus };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
}

type ExtractedVoice = Awaited<ReturnType<typeof extractVideoVoice>>;

/** 供提案制卡：同指纹归档直接返回原登记，新资产只返回待暂存字节，不写正式目录。 */
export function prepareVoiceExtract(
  work: WorkAssets,
  voice: ExtractedVoice,
): { asset: AssetRecord; bytes?: Buffer } {
  const existing = work.assets.find((asset) => asset.sha256 === voice.sha256);
  if (existing) {
    if (existing.kind !== 'audio' || existing.location.kind !== 'archived')
      throw new Error('原声指纹已被外部引用或非音频素材占用');
    return { asset: existing };
  }
  const suffix = voice.sha256.slice(0, 12);
  const id = 'voice-ext-' + suffix;
  const path = VOICE_EXTRACT_PREFIX + suffix + '.wav';
  if (
    work.assets.some(
      (asset) =>
        asset.id === id || (asset.location.kind === 'archived' && asset.location.path === path),
    )
  )
    throw new Error('原声归档标识或路径已被其他素材占用');
  return {
    asset: {
      kind: 'audio',
      id,
      location: { kind: 'archived', path },
      sha256: voice.sha256,
      durationTicks: voice.durationTicks,
      licenseStatus: voice.licenseStatus,
    },
    bytes: voice.bytes,
  };
}

/** 创作者直接编辑时，按最新登记去重，原声入库与调用方的入轨命令共用一次提交和撤销。
 * 仅在清单提交前创建文件。撤销后重做可复用同指纹原件，提交失败只回收本次新建文件。 */
export function archiveVoiceExtract(
  editor: WorkEditor,
  voice: ExtractedVoice,
  placement?: (asset: AssetRecord) => WorkCommand[],
) {
  const { repo } = editor;
  const before = repo.work;
  const { asset, bytes } = prepareVoiceExtract(before, voice);
  const commands = placement?.(asset) ?? [];
  if (!bytes) {
    editor.command(commands);
    return asset;
  }
  const path = workPath(repo.directory, asset.location.path);
  let created = false;
  try {
    editor.command([{ type: 'register_asset', asset }, ...commands], () => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile() || stat.nlink !== 1 || sha256(readFileSync(path)) !== asset.sha256)
          throw new Error('原声归档路径已被其他内容占用');
        return;
      }
      if (sha256(bytes) !== asset.sha256) throw new Error('抽取的原声内容指纹已变化');
      mkdirSync(dirname(path), { recursive: true });
      createFileAtomic(path, bytes);
      created = true;
    });
  } catch (error) {
    // 清单提交结果不确定时保留原件，由重新打开作品后的清单决定引用。
    if (created && repo.work === before && !repo.requiresReopen) unlinkSync(path);
    throw error;
  }
  return asset;
}
