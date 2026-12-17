import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { findVerifiedFfmpeg } from './ffmpeg-bin.js';
import { wavFileDuration } from './wav.js';

const run = promisify(execFile);

/** 输入为已读取的录音或宿主选定的本地文件。文件路径只在主进程中使用。 */
export type RecognitionAudioInput =
  { kind: 'bytes'; filename: string; bytes: Uint8Array } | { kind: 'file'; filePath: string };

/** 输出路径由识别调用独占，调用方统一清理目录。返回实际 WAV 时长而非服务估算值。 */
export async function prepareRecognitionWav(
  audio: RecognitionAudioInput,
  path: string,
  signal: AbortSignal,
  preferredFfmpeg?: string,
) {
  const ffmpeg = await findVerifiedFfmpeg(preferredFfmpeg, signal);
  if (!ffmpeg) throw new Error('未找到可用的纯 LGPL FFmpeg，无法转换识别音频');
  let input: string;
  if (audio.kind === 'file') {
    input = audio.filePath;
  } else {
    const ext = extname(audio.filename);
    input = join(dirname(path), 'input' + (/^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : ''));
    await writeFile(input, audio.bytes, { signal });
  }
  signal.throwIfAborted();
  const proc = run(
    ffmpeg.command,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      input,
      // 与原声抽取共用首条音轨及容器零点，晚入的人声仍保留前导静音。
      '-map',
      '0:a:0',
      '-af',
      'aresample=16000:async=1:first_pts=0',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      '-f',
      'wav',
      path,
    ],
    { env: ffmpeg.env, windowsHide: true },
  );
  const abort = () => {
    if (proc.child.pid) proc.child.kill('SIGKILL');
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    await proc;
    signal.throwIfAborted();
    return { durationTicks: wavFileDuration(path) };
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
