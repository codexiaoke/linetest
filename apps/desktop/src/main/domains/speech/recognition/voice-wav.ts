import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
