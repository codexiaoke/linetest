import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  prepareRecognitionWav,
  type RecognitionAudioInput,
} from '../../../infra/media/speech-recognition-wav.js';

/** Linetest 持有单实例锁后才清扫本配置的残留。测试和其他配置互不清理。 */
function voicePrefix(configDir: string) {
  return (
    'linetest-voice-' + createHash('sha256').update(configDir).digest('hex').slice(0, 20) + '-'
  );
}

async function removeRecording(directory: string) {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** 只清理 mkdtemp 产生的私有目录，不进入同名前缀的链接或其他目录。 */
export async function cleanVoiceRecordings(configDir: string, root = tmpdir()) {
  const prefix = voicePrefix(configDir);
  let failed = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !entry.name.startsWith(prefix) ||
      !/^[a-zA-Z0-9]{6}$/.test(entry.name.slice(prefix.length))
    )
      continue;
    try {
      await removeRecording(join(root, entry.name));
    } catch {
      failed++;
    }
  }
  if (failed) throw new Error(`有 ${failed} 个临时录音目录未能清理`);
}

/** 已验过的单声道 PCM16 直接供本机识别器读取，不另存原音或额外转码副本。 */
export async function withVoiceWav<T>(
  configDir: string,
  bytes: Uint8Array,
  signal: AbortSignal,
  read: (path: string) => Promise<T>,
) {
  signal.throwIfAborted();
  // mkdtemp 在 POSIX 上以 0700 创建目录；WAV 仅允许当前用户读写。
  const directory = await mkdtemp(join(tmpdir(), voicePrefix(configDir)));
  try {
    const path = join(directory, randomUUID() + '.wav');
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600, signal });
    signal.throwIfAborted();
    return await read(path);
  } finally {
    await removeRecording(directory);
  }
}

export type TranscribeAudioInput =
  | RecognitionAudioInput
  | {
      kind: 'voice';
      configDir: string;
      bytes: Uint8Array;
      durationTicks: number;
      local: boolean;
    };

/** 两种本机识别共用 16 kHz 单声道准备流程。语音指令已在录音入口校验，无需二次转码。 */
export async function withRecognitionWav<T>(
  audio: TranscribeAudioInput,
  context: {
    active: AbortSignal;
    ffmpegPath?: string | undefined;
    prepare?: typeof prepareRecognitionWav | undefined;
  },
  recognizeWav: (path: string, durationTicks: number) => Promise<T>,
) {
  const { active, prepare = prepareRecognitionWav } = context;
  if (audio.kind === 'voice') {
    return withVoiceWav(audio.configDir, audio.bytes, active, (path) =>
      recognizeWav(path, audio.durationTicks),
    );
  }
  const tempDir = await mkdtemp(join(tmpdir(), 'linetest-asr-'));
  try {
    const wavPath = join(tempDir, 'audio-16k.wav');
    const { durationTicks } = await prepare(audio, wavPath, active, context.ffmpegPath);
    active.throwIfAborted();
    return await recognizeWav(wavPath, durationTicks);
  } finally {
    // Windows 上被取消的子进程可能稍后才释放 WAV 句柄；清理失败时保留原识别结果或异常。
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() =>
      console.warn('语音识别临时目录清理失败'),
    );
  }
}
