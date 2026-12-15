import type { AssetRecord } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { openRegisteredAssetForRead, sameFileIdentity } from '../ingest/asset-ingest.js';
import type { WorkMediaSession } from '../ingest/work-media-session.js';
import { detectUnsupportedCodecError, runFfmpegProcess } from '../engine/ffmpeg-runner.js';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';

/** 正式作品的登记根目录及共享原件身份核验入口。 */
export interface AnalysisSourceHost {
  directory: string;
  mediaSession: Pick<WorkMediaSession, 'verifyAssetIdentity'>;
}

/** 与预览代理、导出一样，只有宿主能按登记路径读取原片。共用媒体会话的指纹核验和在途哈希；
 * FFmpeg 会按路径重新打开文件，读取结束须重新打开登记路径并比对物理身份，核验通过才交付结果。 */
export async function withAnalysisSource<T>(
  host: AnalysisSourceHost,
  asset: AssetRecord,
  signal: AbortSignal,
  consume: (path: string, verifyUnchanged: () => Promise<void>) => Promise<T>,
) {
  signal.throwIfAborted();
  const openSource = () =>
    openRegisteredAssetForRead(host.directory, asset).catch(() => {
      throw new Error('登记的素材文件无法读取或身份已变化');
    });
  const source = await openSource();
  try {
    const verified = await host.mediaSession
      .verifyAssetIdentity(asset, source.identity, signal)
      .catch(() => {
        signal.throwIfAborted();
        throw new Error('登记的素材文件无法读取或身份已变化');
      });
    if (verified !== 'verified') throw new Error('登记的素材内容指纹不符或文件已变化');
    const verifyUnchanged = async () => {
      signal.throwIfAborted();
      const current = await openSource();
      try {
        if (!sameFileIdentity(source.identity, current.identity))
          throw new Error('登记的素材内容指纹不符或文件已变化');
      } finally {
        await current.handle.close();
      }
    };
    const path =
      asset.location.kind === 'archived'
        ? workPath(host.directory, asset.location.path)
        : asset.location.path;
    try {
      return await consume(path, verifyUnchanged);
    } finally {
      await verifyUnchanged();
    }
  } finally {
    await source.handle.close();
  }
}

export const ANALYSIS_FORMATS = 'mov,matroska,webm,avi,mpeg,mpegts,ogg,wav,mp3,aac,flac';

/** 分析器和识别器均会按路径自行探测容器。只放行自包含的音视频容器，避免播放清单间接引用其他文件。 */
export async function checkAnalysisContainer(
  ffmpeg: string,
  path: string,
  kind: 'video' | 'audio',
  signal: AbortSignal,
) {
  if (!(await hasStream(ffmpeg, path, kind, signal))) throw new Error('无法读取登记的音视频容器');
}

/** 明确静音时只查流表，不为关闭原声而解码整条音轨或创建 WAV。 */
export async function videoHasAudio(
  host: AnalysisSourceHost,
  video: AssetRecord,
  signal: AbortSignal,
  preferredFfmpeg?: string,
) {
  const ffmpeg = await analysisFfmpeg(preferredFfmpeg, signal);
  return withAnalysisSource(host, video, signal, (path) =>
    hasStream(ffmpeg, path, 'audio', signal),
  );
}

async function hasStream(
  ffmpeg: string,
  path: string,
  kind: 'video' | 'audio',
  signal: AbortSignal,
) {
  const run = await runFfmpegProcess(
    ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'file',
      '-format_whitelist',
      ANALYSIS_FORMATS,
      '-i',
      path,
      '-map',
      kind === 'video' ? '0:V:0' : '0:a:0',
      '-t',
      '0',
      '-c',
      'copy',
      '-f',
      'null',
      '-',
    ],
    { signal },
  );
  if (run.exitCode === 0) return true;
  if (/^Stream map .* matches no streams/m.test(run.stderrTail)) return false;
  throw detectUnsupportedCodecError(run.stderrTail, kind) ?? new Error('无法读取登记的音视频容器');
}

/** 与预览、导出共用随包路径和 LGPL 校验。 */
export async function analysisFfmpeg(preferred: string | undefined, signal: AbortSignal) {
  const found = await findVerifiedFfmpeg(preferred, signal);
  if (!found) throw new Error('未找到可用的 LGPL FFmpeg');
  return found.command;
}
