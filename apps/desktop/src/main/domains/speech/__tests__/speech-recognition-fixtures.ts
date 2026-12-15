import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import type { RecognitionAudioInput } from '../../../infra/media/speech-recognition-wav.js';
import { narrationPcm } from '../../../infra/media/wav.js';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { pcm16ToWav } from '../tts/speech-gateway.js';

export function cards(host: WorkbenchHostController) {
  return host
    .getSnapshot()
    .session.messages.flatMap(({ items }) =>
      items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
    );
}

export function createTempDirRegistry() {
  const tempRoots: string[] = [];
  return {
    makeTempDir(prefix = 'lt-asr-'): string {
      const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
      tempRoots.push(dir);
      return dir;
    },
    trackTempDir(dir: string) {
      tempRoots.push(dir);
    },
    cleanup() {
      while (tempRoots.length > 0) {
        const dir = tempRoots.pop();
        if (dir) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** 生成指定秒数的 16 kHz 单声道 16-bit PCM WAV（用于无 FFmpeg 时的快速单元测试）。 */
export function make16kMonoWav(seconds = 1): Uint8Array {
  const sampleRate = 16_000;
  const frames = Math.round(sampleRate * seconds);
  const pcm = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000), i * 2);
  }
  return pcm16ToWav(pcm, sampleRate, 1);
}

/** 写入内存中的测试用 16 kHz WAV 准备器，避免单元测试强依赖本机 FFmpeg。 */
export async function fakePrepareWav(
  audio: RecognitionAudioInput,
  outputWavPath: string,
): Promise<{ durationTicks: number }> {
  const wav =
    audio.kind === 'bytes' && audio.bytes.length >= 44 ? make16kMonoWav(2) : make16kMonoWav(1);
  writeFileSync(outputWavPath, wav);
  return { durationTicks: narrationPcm(Buffer.from(wav)).durationTicks };
}

export interface FakeAsrServerOptions {
  readonly mode?:
    'ok' | 'missing_tool' | 'missing_audio_path' | 'slow' | 'is_error' | 'sentence_only';
  readonly logFile: string;
}

/** 在临时目录生成最小合规 stdio MCP 识别服务器脚本（Node，JSON-RPC 2.0 + MCP 握手）。 */
export function writeFakeAsrMcpServer(dir: string, options: FakeAsrServerOptions): string {
  const scriptPath = join(dir, `fake-asr-${options.mode ?? 'ok'}.mjs`);
  const script = `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const MODE = ${JSON.stringify(options.mode ?? 'ok')};
const LOG_FILE = ${JSON.stringify(options.logFile)};

function readWavHeader(filePath) {
  const buf = readFileSync(filePath);
  const riff = buf.toString('latin1', 0, 4);
  const wave = buf.toString('latin1', 8, 12);
  const audioFormat = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  return { riff, wave, audioFormat, channels, sampleRate, bitsPerSample };
}

let initialized = false;
let handshakeSent = false;
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    handshakeSent = msg.jsonrpc === '2.0' && Boolean(msg.params?.protocolVersion);
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-asr-mcp', version: '1.0.0' },
      },
    }) + '\\n');
    return;
  }
  if (msg.method === 'notifications/initialized') { initialized = handshakeSent; return; }
  if (!initialized && msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: {code: -32600, message: '尚未完成 MCP 握手'} }) + '\\n');
    return;
  }
  if (msg.method === 'tools/list') {
    appendFileSync(LOG_FILE, JSON.stringify({ event: 'tools/list', pid: process.pid }) + '\\n');
    const tools = MODE === 'missing_tool'
      ? [{ name: 'other_tool', inputSchema: { type: 'object', properties: { audio_path: { type: 'string' } } } }]
      : MODE === 'missing_audio_path'
        ? [{ name: 'transcribe_audio', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }]
        : [{ name: 'transcribe_audio', inputSchema: { type: 'object', properties: { audio_path: { type: 'string' }, language: { type: 'string' } }, required: ['audio_path'] } }];
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools } }) + '\\n');
    return;
  }
  if (msg.method === 'tools/call') {
    const args = msg.params.arguments ?? {};
    const exists = typeof args.audio_path === 'string' && existsSync(args.audio_path);
    const wavHeader = exists ? readWavHeader(args.audio_path) : null;
    appendFileSync(LOG_FILE, JSON.stringify({
      event: 'tools/call',
      pid: process.pid,
      name: msg.params.name,
      args,
      exists,
      wavHeader,
    }) + '\\n');
    if (!exists || wavHeader.riff !== 'RIFF' || wavHeader.wave !== 'WAVE' || wavHeader.audioFormat !== 1 ||
        wavHeader.channels !== 1 || wavHeader.sampleRate !== 16000 || wavHeader.bitsPerSample !== 16) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: {code: -32602, message: 'WAV 格式不符'} }) + '\\n');
      return;
    }
    if (MODE === 'slow') {
      // 故意不回复，供宿主测试超时与取消回收进程。
      return;
    }
    if (MODE === 'is_error') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: args.audio_path + ' 私人语音内容 secret-mcp-token extra-key' }],
        },
      }) + '\\n');
      return;
    }
    const structuredContent = MODE === 'sentence_only'
      ? {
          protocol: 'linetest-asr/1',
          language: 'zh',
          duration_seconds: 2.0,
          engine: { name: 'fake-asr', model: 'sentence-only' },
          segments: [{ start: 0.1, end: 1.2, text: '只有句级结果' }],
        }
      : {
          protocol: 'linetest-asr/1',
          language: args.language === 'en' ? 'en' : 'zh',
          duration_seconds: 2.0,
          engine: { name: 'fake-asr', model: 'paraformer-test' },
          segments: [
            {
              start: 0.1,
              end: 1.0,
              text: '你好世界',
              words: [
                { text: '你好', start: 0.1, end: 0.5 },
                { text: '世界', start: 0.5, end: 1.0 },
              ],
            },
          ],
        };
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { structuredContent },
    }) + '\\n');
  }
});
`;
  writeFileSync(scriptPath, script, 'utf8');
  return scriptPath;
}

export async function expectProcessExited(pid: unknown) {
  if (typeof pid !== 'number') throw new Error('缺少测试进程号');
  await vi.waitFor(() =>
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' })),
  );
}

export function readJsonLines(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** 定位可用于真 FFmpeg 端到端测试的随包或环境变量路径；缺失时由测试用例跳过。 */
export function resolveTestFfmpegPath(): string | undefined {
  const fromEnv = process.env.LINETEST_TEST_AUDIO_FFMPEG?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const bundled = fileURLToPath(
    new URL(
      `../../../../../vendor/ffmpeg/${process.platform}-${process.arch}/${binary}`,
      import.meta.url,
    ),
  );
  if (existsSync(bundled)) return bundled;
  return undefined;
}
