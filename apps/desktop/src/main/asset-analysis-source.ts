import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { AssetRecord } from '@linetest/contracts';
import { hashFileHandle, openRegisteredAssetForRead, sameFileIdentity } from './asset-ingest.js';
import { detectUnsupportedCodecError, runFfmpegProcess } from './media-analysis/ffmpeg-runner.js';
import { findVerifiedFfmpeg } from './ffmpeg-bin.js';

/** 仅宿主可按登记项读取 external 原件。把同一只读句柄的内容固化并校验后才交给按路径重开的 FFmpeg/ASR；
 * 智能体只能提供素材 ID，既拿不到此路径，也不能用路径替换把其他文件送进云端。 */
export async function withAnalysisSource<T>(
  directory: string,
  asset: AssetRecord,
  signal: AbortSignal,
  consume: (path: string) => Promise<T>,
) {
  const source = await openRegisteredAssetForRead(directory, asset).catch(() => {
    throw new Error('登记的素材文件无法读取或身份已变化');
  });
  try {
    const temp = await mkdtemp(join(tmpdir(), 'linetest-analysis-source-'));
    try {
      const path = join(temp, 'source' + extname(asset.location.path));
      const hash = createHash('sha256');
      await pipeline(
        source.handle.createReadStream({ autoClose: false }),
        async function* (stream) {
          for await (const chunk of stream) {
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
      if (
        hash.digest('hex') !== asset.sha256 ||
        !sameFileIdentity(source.identity, await source.handle.stat({ bigint: true }))
      )
        throw new Error('登记的素材内容指纹不符或文件已变化');
      signal.throwIfAborted();
      return await consume(path);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  } finally {
    await source.handle.close();
  }
}

/** 缓存命中也须核对当前登记原件，不调用解码器。 */
export async function verifyCachedSource(
  directory: string,
  asset: AssetRecord,
  signal: AbortSignal,
) {
  const source = await openRegisteredAssetForRead(directory, asset).catch(() => {
    throw new Error('登记的素材文件无法读取或身份已变化');
  });
  try {
    if (
      (await hashFileHandle(source.handle, signal)) !== asset.sha256 ||
      !sameFileIdentity(source.identity, await source.handle.stat({ bigint: true }))
    )
      throw new Error('登记的素材内容指纹不符或文件已变化');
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
  if (run.exitCode !== 0)
    throw (
      detectUnsupportedCodecError(run.stderrTail, kind) ?? new Error('无法读取登记的音视频容器')
    );
}

/** 与预览、导出共用随包路径和 LGPL 校验。 */
export async function analysisFfmpeg(preferred: string | undefined, signal: AbortSignal) {
  const found = await findVerifiedFfmpeg(preferred, signal);
  if (!found) throw new Error('未找到可用的 LGPL FFmpeg');
  return found.command;
}
