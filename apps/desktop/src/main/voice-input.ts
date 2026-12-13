import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VOICE_INPUT_SAMPLE_RATE, type VoiceInput } from '@linetest/contracts';
import { joinNarrationPcm, narrationPcm } from './wav.js';
import type { SpeechRecognitionService } from './speech-recognition.js';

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

/** 已验过的单声道 PCM16 直接供本地 MCP 读取，不另存原音或额外转码副本。 */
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

/** 录音和授权必须指向按下时同一端点。既不自动改走云端，也不把录音当成作品素材。 */
export function prepareVoiceInput(input: VoiceInput, recognition: SpeechRecognitionService) {
  const { driver, configured, voiceCloud } = recognition.summary();
  const local = driver === 'mcp' && configured;
  if (local && input.cloud) throw new Error('识别服务已更换，请重新录音');
  if (!local) {
    if (!voiceCloud) throw new Error('请先配置语音识别');
    if (input.cloud?.endpointId !== voiceCloud.endpointId)
      throw new Error('识别服务已更换，请重新录音');
    if (!voiceCloud.allowed && !input.cloud.consent)
      throw new Error('请先允许将这段录音发送给识别服务');
  }
  const pcm = narrationPcm(Buffer.from(input.bytes));
  if (pcm.channels !== 1 || pcm.sampleRate !== VOICE_INPUT_SAMPLE_RATE)
    throw new Error('语音指令需要 16 kHz 单声道录音');
  return { bytes: joinNarrationPcm([pcm]), durationTicks: pcm.durationTicks, local };
}
