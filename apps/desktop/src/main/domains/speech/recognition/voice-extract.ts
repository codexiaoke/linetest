import { lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AssetRecord, WorkCommand, WorkDocument } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import {
  ANALYSIS_FORMATS,
  analysisFfmpeg,
  checkAnalysisContainer,
  withAnalysisSource,
  type AnalysisSourceHost,
} from '../../media/index.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import {
  ANALYSIS_INPUT_ARGS,
  detectUnsupportedCodecError,
  runFfmpegProcess,
} from '../../media/index.js';
import { AUDIO_MIX_SAMPLE_RATE, STEREO_MIX_FILTER } from '../../../infra/media/ffmpeg-audio.js';
import type { WorkEditorCommandPort } from '../../../infra/editor-ports.js';
import { MediaAnalysisError } from '../../media/index.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { wavFileDuration } from '../../../infra/media/wav.js';

/** 宿主抽取原声的正式归档前缀，供分析队列识别派生资产。 */
export const VOICE_EXTRACT_PREFIX = 'assets/voice-extract-';

// 抽取结果须整份交给归档或修改卡；512 MiB 可容纳约 93 分钟单声道或 46 分钟立体声。
export const MAX_VOICE_BYTES = 512 * 1024 * 1024;

type WorkAssets = Pick<WorkDocument, 'assets'>;

/** 无音轨是正常素材状态，放置时与音频解码失败分开回报。 */
export class VideoWithoutAudioError extends Error {
  constructor() {
    super('该视频素材没有音轨，无法抽取原声');
  }
}

/** 视频原声抽取输入参数。 */
export interface ExtractVideoVoiceOptions {
  host: AnalysisSourceHost;
  work: WorkAssets;
  videoId: string;
  signal: AbortSignal;
  preferredFfmpeg?: string | undefined;
  /** 只在明确选择口播美化时改变音色，默认保留原片的电平与声道。 */
  enhance?: boolean | undefined;
}

function voiceFilters(channels: number, enhance = false) {
  // 先对齐视频零点、完成扬声器下混，再在统一的采样率下处理人声。
  const filters = [`aresample=${AUDIO_MIX_SAMPLE_RATE}:async=1:first_pts=0`];
  if (channels > 2) filters.push(STEREO_MIX_FILTER);
  if (enhance) {
    // afftdn 在 48 kHz 下延迟 1200 个采样（25ms），输出长度却不变。
    // 先补足尾音，再裁掉开头的延迟，避免字幕错位或跳剪截断末字。
    const delaySamples = AUDIO_MIX_SAMPLE_RATE * 0.025;
    filters.push(
      `apad=pad_len=${delaySamples}`,
      'highpass=f=80',
      'afftdn=nf=-25',
      'acompressor=threshold=-18dB:ratio=2.5:attack=15:release=120',
      `atrim=start_sample=${delaySamples}`,
      'asetpts=PTS-STARTPTS',
    );
  }
  return filters.join(',');
}

/** 只接受作品内登记的视频 ID。FFmpeg 直接读原件，读取前后由媒体会话核验身份。
 * 输出为独占临时目录中的 PCM16 WAV；子进程随 signal 终止并退出后，统一回收临时文件。 */
export async function extractVideoVoice(options: ExtractVideoVoiceOptions) {
  const { host, work, videoId, signal, preferredFfmpeg } = options;
  const video = work.assets.find(({ id }) => id === videoId);
  if (video?.kind !== 'video') throw new Error('请选择作品内已登记的视频素材');
  const ffmpeg = await analysisFfmpeg(preferredFfmpeg, signal);
  return withAnalysisSource(host, video, signal, async (path, verifyUnchanged) => {
    await checkAnalysisContainer(ffmpeg, path, 'video', signal);
    const temp = await mkdtemp(join(tmpdir(), 'linetest-voice-extract-'));
    try {
      const wav = join(temp, 'voice.wav');
      const input = [
        ...ANALYSIS_INPUT_ARGS,
        '-format_whitelist',
        ANALYSIS_FORMATS,
        '-i',
        path,
        '-map',
        '0:a:0',
      ];
      const runAudio = async (args: string[], onStderrLine?: (line: string) => void) => {
        const result = await runFfmpegProcess(ffmpeg, [...input, ...args], {
          signal,
          ...(onStderrLine && { onStderrLine }),
        });
        if (result.exitCode === 0) return;
        const log = result.stderrHead + '\n' + result.stderrTail;
        if (/^Stream map .* matches no streams/m.test(log)) throw new VideoWithoutAudioError();
        throw (
          detectUnsupportedCodecError(log, 'audio') ??
          new MediaAnalysisError('FFMPEG_FAILED', '视频原声音轨解码失败')
        );
      };
      // 首个解码帧给出实际声道数。单声道和立体声保持原幅，多声道沿用成片的扬声器矩阵。
      let channels = 0;
      await runAudio(['-af', 'ashowinfo', '-frames:a', '1', '-f', 'null', '-'], (line) => {
        const count = /^\[Parsed_ashowinfo_.*?\bchannels:(\d+)/.exec(line);
        if (count) channels = Number(count[1]);
      });
      if (!channels) throw new Error('无法识别视频原声音轨的声道数');
      await runAudio([
        '-map_metadata',
        '-1',
        // 以视频时间零点对齐首样本，音轨晚入时保留前导静音。
        '-af',
        voiceFilters(channels, options.enhance),
        '-c:a',
        'pcm_s16le',
        '-fflags',
        '+bitexact',
        '-f',
        'wav',
        '-n',
        wav,
      ]);
      await verifyUnchanged();
      if ((await stat(wav)).size > MAX_VOICE_BYTES)
        throw new Error('抽取的原声超过 512 MiB，请缩短视频后再试');
      const durationTicks = wavFileDuration(wav);
      const bytes = await readFile(wav, { signal });
      return {
        bytes,
        durationTicks,
        sha256: sha256(bytes),
        ...(options.enhance && { enhanced: true }),
      };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
}

type ExtractedVoice = Awaited<ReturnType<typeof extractVideoVoice>>;

/** 接受后不再保留修改卡条件，登记 ID 区分美化版本，文件路径仍只由内容指纹决定。 */
export function voiceExtractId(digest: string, enhanced = false) {
  return (enhanced ? 'voice-ext-enhanced-' : 'voice-ext-') + digest.slice(0, 12);
}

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
  const id = voiceExtractId(voice.sha256, voice.enhanced);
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
      // 原片独立参与授权核对，宿主抽出的声音不重复提醒。
      licenseStatus: 'owned',
    },
    bytes: voice.bytes,
  };
}

/** 创作者直接编辑时，按最新登记去重，原声入库与调用方的入轨命令共用一次提交和撤销。
 * 仅在清单提交前创建文件。撤销后重做可复用同指纹原件，提交失败只回收本次新建文件。 */
export function archiveVoiceExtract(
  editor: WorkEditorCommandPort,
  voice: ExtractedVoice,
  placement?: (asset: AssetRecord) => WorkCommand[],
) {
  const { repo } = editor;
  const before = repo.work;
  const { asset, bytes } = prepareVoiceExtract(before, voice);
  const commands: WorkCommand[] = bytes ? [{ type: 'register_asset', asset }] : [];
  commands.push(...(placement?.(asset) ?? []));
  const path = workPath(repo.directory, asset.location.path);
  let created = false;
  try {
    editor.command(commands, () => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) {
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size !== voice.bytes.length ||
          sha256(readFileSync(path)) !== asset.sha256
        )
          throw new Error('原声归档路径已被其他内容占用');
        return;
      }
      if (sha256(voice.bytes) !== asset.sha256) throw new Error('抽取的原声内容指纹已变化');
      mkdirSync(dirname(path), { recursive: true });
      createFileAtomic(path, voice.bytes);
      created = true;
    });
  } catch (error) {
    // 清单提交结果不确定时保留原件，由重新打开作品后的清单决定引用。
    if (created && repo.work === before && !repo.requiresReopen) unlinkSync(path);
    throw error;
  }
  return asset;
}
