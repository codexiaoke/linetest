import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SpeechGatewayError, type SpeechProvider } from './types.js';

const run = promisify(execFile);
let installedVoices: { name: string; locale: string }[] | undefined;

/** 选择 macOS 已装音色，保留旧入口对不存在音色的中文回退和历史句缓存。 */
export async function resolveSystemVoice(requested?: string) {
  if (process.platform !== 'darwin')
    throw new Error('本机免费配音需要 macOS 系统语音服务，请用户在「设置 → 配音」中配置其他服务。');
  if (!installedVoices) {
    const { stdout } = await run('/usr/bin/say', ['-v', '?'], { timeout: 10_000 }).catch(() => {
      throw new Error('无法读取 macOS 系统语音列表，请用户在「设置 → 配音」中选择其他服务。');
    });
    installedVoices = [...stdout.matchAll(/^(.+?)\s+([a-z]{2,3}[_-][\w-]+)\s+#/gm)].flatMap(
      ([, name, locale]) => (name && locale ? [{ name: name.trim(), locale }] : []),
    );
  }
  return (
    installedVoices.find((v) => v.name === requested) ??
    installedVoices.find((v) => v.name === 'Tingting') ??
    installedVoices.find((v) => v.locale.startsWith('zh'))
  )?.name;
}

async function speakWithSay(
  text: string,
  requested?: string,
  speed?: number,
  signal?: AbortSignal,
) {
  if (process.platform !== 'darwin') {
    throw new SpeechGatewayError(
      '系统免费朗读（macOS say）仅在 macOS 可用，请在设置中配置云端或本地 MCP 配音服务',
    );
  }
  const voice = await resolveSystemVoice(requested);
  const dir = mkdtempSync(join(tmpdir(), 'linetest-say-'));
  const path = join(dir, 'sentence.wav');
  try {
    await run(
      '/usr/bin/say',
      [
        ...(voice ? ['-v', voice] : []),
        ...(speed === undefined ? [] : ['-r', String(Math.round(speed * 175))]),
        '-o',
        path,
        '--data-format=LEI16@44100',
        '--',
        text,
      ],
      { timeout: 120_000, killSignal: 'SIGKILL', ...(signal ? { signal } : {}) },
    );
    return readFileSync(path);
  } catch {
    throw new SpeechGatewayError('系统配音失败，请检查 macOS 已安装的声线');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const systemSayProvider: SpeechProvider = {
  driver: 'system_say',
  endpointOrigin: () => undefined,
  isConfigured: () => process.platform === 'darwin',
  async synthesize(req, { deps }) {
    const synthesizer = deps.saySynthesizer ?? speakWithSay;
    const wav = await synthesizer(req.text, req.voice || undefined, req.requestSpeed, req.signal);
    return { wav };
  },
};
