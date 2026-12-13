import {
  existsSync,
  statSync,
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { cleanVoiceRecordings, withVoiceWav } from '../voice-input.js';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpeechRecognitionConfig } from '@linetest/contracts';
import { McpSpeechClient } from '../mcp-speech-client.js';
import { AppConfigStore } from '../config-store.js';
import { OPENAI_SPEECH_PLUGIN_ID, PluginHost } from '../plugin-host.js';
import { SpeechRecognitionService } from '../speech-recognition.js';
import type { RecognitionAudioInput } from '../speech-recognition-wav.js';
import { pcm16ToWav } from '../speech-gateway.js';
import { narrationPcm } from '../wav.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { applyFixture, currentWork, tone, voiceClip, withMediaWork } from './media-fixtures.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

function cards(host: WorkbenchHostController) {
  return host
    .getSnapshot()
    .session.messages.flatMap(({ items }) =>
      items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
    );
}

const tempRoots: string[] = [];
function makeTempDir(prefix = 'lt-asr-'): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** 生成指定秒数的 16 kHz 单声道 16-bit PCM WAV（用于无 FFmpeg 时的快速单元测试）。 */
function make16kMonoWav(seconds = 1): Uint8Array {
  const sampleRate = 16_000;
  const frames = Math.round(sampleRate * seconds);
  const pcm = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000), i * 2);
  }
  return pcm16ToWav(pcm, sampleRate, 1);
}

/** 写入内存中的测试用 16 kHz WAV 准备器，避免单元测试强依赖本机 FFmpeg。 */
async function fakePrepareWav(
  audio: RecognitionAudioInput,
  outputWavPath: string,
): Promise<{ durationTicks: number }> {
  const wav =
    audio.kind === 'bytes' && audio.bytes.length >= 44 ? make16kMonoWav(2) : make16kMonoWav(1);
  writeFileSync(outputWavPath, wav);
  return { durationTicks: narrationPcm(Buffer.from(wav)).durationTicks };
}

interface FakeAsrServerOptions {
  readonly mode?:
    'ok' | 'missing_tool' | 'missing_audio_path' | 'slow' | 'is_error' | 'sentence_only';
  readonly logFile: string;
}

/** 在临时目录生成最小合规 stdio MCP 识别服务器脚本（Node，JSON-RPC 2.0 + MCP 握手）。 */
function writeFakeAsrMcpServer(dir: string, options: FakeAsrServerOptions): string {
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

async function expectProcessExited(pid: unknown) {
  if (typeof pid !== 'number') throw new Error('缺少测试进程号');
  await vi.waitFor(() =>
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' })),
  );
}

function readJsonLines(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** 定位可用于真 FFmpeg 端到端测试的随包或环境变量路径；缺失时由测试用例跳过。 */
function resolveTestFfmpegPath(): string | undefined {
  const fromEnv = process.env.LINETEST_TEST_AUDIO_FFMPEG?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const bundled = fileURLToPath(
    new URL(
      `../../../vendor/ffmpeg/${process.platform}-${process.arch}/${binary}`,
      import.meta.url,
    ),
  );
  if (existsSync(bundled)) return bundled;
  return undefined;
}

describe('SpeechRecognitionService MCP 端到端与生命周期', () => {
  it('按协议传递参数、复用长驻进程、无作品时不传 hotwords，且成败后都删除临时 WAV 目录', async () => {
    const dir = makeTempDir();
    const logFile = join(dir, 'calls.jsonl');
    const serverScript = writeFakeAsrMcpServer(dir, { mode: 'ok', logFile });
    const pluginHost = new PluginHost({});
    const shutdown = new AbortController();
    let currentConfig: SpeechRecognitionConfig = {
      driver: 'mcp',
      command: process.execPath,
      args: `"${serverScript}" --api-key=secret-mcp-token`,
      toolName: 'transcribe_audio',
      language: 'zh',
    };

    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: currentConfig }),
      pluginHost,
      shutdown: shutdown.signal,
      dependencies: { prepareWav: fakePrepareWav },
    });

    try {
      const first = await service.transcribe(
        { kind: 'bytes', filename: 'voice.wav', bytes: make16kMonoWav(1) },
        {
          pronunciationDict: [
            { id: '1', term: 'Linetest', reading: '线拍' },
            { id: '2', term: 'Linetest', reading: '重复' },
            { id: '3', term: 'Paraformer', reading: '帕拉' },
          ],
        },
      );
      expect(first.segments[0]?.text).toBe('你好世界');
      expect(first.engine).toEqual({ name: 'fake-asr', model: 'paraformer-test' });

      // 无作品（不传 pronunciationDict）时不发送 hotwords，且复用同一子进程 PID。
      await service.transcribe({ kind: 'bytes', filename: 'voice2.wav', bytes: make16kMonoWav(1) });

      const calls = readJsonLines(logFile);
      expect(calls).toHaveLength(2);
      const firstCall = calls[0] as {
        pid: number;
        name: string;
        args: Record<string, unknown>;
        exists: boolean;
        wavHeader: Record<string, unknown>;
      };
      const secondCall = calls[1] as { pid: number; args: Record<string, unknown> };
      expect(firstCall.name).toBe('transcribe_audio');
      expect(firstCall.exists).toBe(true);
      expect(firstCall.wavHeader).toEqual({
        riff: 'RIFF',
        wave: 'WAVE',
        audioFormat: 1,
        channels: 1,
        sampleRate: 16_000,
        bitsPerSample: 16,
      });
      expect(firstCall.args).toMatchObject({
        language: 'zh',
        want_words: true,
        hotwords: ['Linetest', 'Paraformer'],
      });
      expect(secondCall.pid).toBe(firstCall.pid);
      expect(Object.hasOwn(secondCall.args, 'hotwords')).toBe(false);
      // 两次调用结束后，临时 WAV 文件均已清理。
      expect(existsSync(String(firstCall.args.audio_path))).toBe(false);
      expect(existsSync(String(secondCall.args.audio_path))).toBe(false);

      // 配置变更回收旧进程，新调用拉起新 PID；服务端报错同样清理临时 WAV 且脱敏凭据。
      const errorScript = writeFakeAsrMcpServer(dir, { mode: 'is_error', logFile });
      currentConfig = {
        ...currentConfig,
        args: `"${errorScript}" --token secret-mcp-token`,
      };
      service.onConfigChanged();
      await expect(
        service.transcribe({ kind: 'bytes', filename: 'err.wav', bytes: make16kMonoWav(1) }),
      ).rejects.toThrow('语音识别服务返回错误');

      const afterErrorCalls = readJsonLines(logFile);
      const thirdCall = afterErrorCalls[2] as { pid: number; args: Record<string, unknown> };
      expect(thirdCall.pid).not.toBe(firstCall.pid);
      await expectProcessExited(firstCall.pid);
      expect(existsSync(String(thirdCall.args.audio_path))).toBe(false);
    } finally {
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('按实测时长分配预算，保留 -k 5 对应的转写数字并隐藏元数据和错误中的凭据', async () => {
    let seconds = 1;
    const token = 'synthetic secret+value';
    const pluginHost = new PluginHost({});
    const service = new SpeechRecognitionService({
      config: () => ({
        speechRecognition: {
          driver: 'mcp',
          command: 'node',
          args: 'server -k 5 --token "Bearer ' + token + '"',
          language: 'auto',
          toolName: 'transcribe_audio',
        },
      }),
      pluginHost,
      shutdown: new AbortController().signal,
      dependencies: { prepareWav: async () => ({ durationTicks: seconds * 60_000 }) },
    });
    const call = vi.spyOn(McpSpeechClient.prototype, 'callToolRaw').mockResolvedValue({
      structuredContent: {
        language: 'zh-5',
        engine: { name: 'fixture-5', model: token },
        segments: [
          {
            start: 0,
            end: 1,
            text: '我有 5 个苹果，2025 年',
            words: [{ start: 0, end: 1, text: '2025' }],
          },
        ],
      },
    });
    const audio = { kind: 'bytes', filename: 'voice.wav', bytes: make16kMonoWav() } as const;
    try {
      const transcript = await service.transcribe(audio);
      expect(transcript.engine).toEqual({ name: 'fixture-[已隐藏]', model: '[已隐藏]' });
      expect(transcript.language).toBe('zh-[已隐藏]');
      expect(transcript.segments[0]?.text).toBe('我有 5 个苹果，2025 年');
      expect(transcript.segments[0]?.words[0]?.text).toBe('2025');
      expect(JSON.stringify(transcript)).not.toContain(token);
      expect(call.mock.lastCall?.[3]).toBe(300_000);
      seconds = 180;
      call.mockRejectedValueOnce(new Error('服务错误 -k 5 ' + encodeURIComponent(token)));
      const error: unknown = await service.transcribe(audio).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error('缺少服务错误');
      expect(error.message).toBe('语音识别服务返回错误');
      expect(error.cause).toBeUndefined();
      expect(call.mock.lastCall?.[3]).toBe(360_000);
    } finally {
      call.mockRestore();
      service.dispose();
      pluginHost.dispose();
    }
  });

  it.each([
    { label: '占用两次后释放', releasesLock: true, serviceFails: false },
    { label: '持续占用时保留成功结果', releasesLock: false, serviceFails: false },
    { label: '持续占用时保留识别错误', releasesLock: false, serviceFails: true },
  ])('临时 WAV 清理：$label', async ({ releasesLock, serviceFails }) => {
    let attempts = 0;
    let directory = '';
    // 按 fs.rm 收到的重试预算模拟 Windows 文件锁，两次忙碌后释放或持续占用。
    const remove = vi.mocked(rm).mockImplementationOnce(async (path, options) => {
      directory = String(path);
      tempRoots.push(directory);
      for (let retry = 0; retry <= (options?.maxRetries ?? 0); retry++) {
        attempts++;
        if (releasesLock && attempts > 2) {
          rmSync(directory, { recursive: true, force: true });
          return;
        }
      }
      throw Object.assign(new Error('临时 WAV 仍被占用'), { code: 'EBUSY' });
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const call = vi.spyOn(McpSpeechClient.prototype, 'callToolRaw');
    if (serviceFails) call.mockRejectedValue(new Error('模型不可用'));
    else
      call.mockResolvedValue({
        structuredContent: { segments: [{ start: 0, end: 1, text: '完成' }] },
      });
    const pluginHost = new PluginHost({});
    const service = new SpeechRecognitionService({
      config: () => ({
        speechRecognition: {
          driver: 'mcp',
          command: 'node',
          args: '',
          toolName: 'transcribe_audio',
          language: 'zh',
        },
      }),
      pluginHost,
      shutdown: new AbortController().signal,
      dependencies: { prepareWav: fakePrepareWav },
    });
    try {
      const result = service.transcribe({
        kind: 'bytes',
        filename: 'voice.wav',
        bytes: make16kMonoWav(),
      });
      if (serviceFails) await expect(result).rejects.toThrow('语音识别服务返回错误');
      else expect((await result).segments[0]?.text).toBe('完成');
      expect(remove).toHaveBeenCalledWith(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
      expect(attempts).toBe(releasesLock ? 3 : 6);
      expect(existsSync(directory)).toBe(!releasesLock);
      expect(warn).toHaveBeenCalledTimes(releasesLock ? 0 : 1);
    } finally {
      call.mockRestore();
      warn.mockRestore();
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('超时与主动取消均回收子进程，下次调用拉起新进程', async () => {
    const dir = makeTempDir();
    const logFile = join(dir, 'slow.jsonl');
    const slowScript = writeFakeAsrMcpServer(dir, { mode: 'slow', logFile });
    const pluginHost = new PluginHost({});
    const shutdown = new AbortController();
    const config: SpeechRecognitionConfig = {
      driver: 'mcp',
      command: process.execPath,
      args: `"${slowScript}"`,
      toolName: 'transcribe_audio',
      language: 'auto',
    };
    const preparedPaths: string[] = [];
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: config }),
      pluginHost,
      shutdown: shutdown.signal,
      dependencies: {
        prepareWav: async (_audio, outputWavPath) => {
          preparedPaths.push(outputWavPath);
          writeFileSync(outputWavPath, make16kMonoWav(0.05));
          return { durationTicks: 3_000 };
        },
        minTimeoutMs: 500,
      },
    });

    try {
      // 1. 超时触发进程回收
      await expect(
        service.transcribe({ kind: 'bytes', filename: 'slow.wav', bytes: make16kMonoWav(0.05) }),
      ).rejects.toThrow('超时');

      // 2. 主动取消触发进程回收（使用新的 PID）
      const cancel = new AbortController();
      const pending = service.transcribe(
        { kind: 'bytes', filename: 'cancel.wav', bytes: make16kMonoWav(0.05) },
        {},
        cancel.signal,
      );
      const rejected = expect(pending).rejects.toThrow('语音识别已取消');
      await vi.waitFor(() => expect(readJsonLines(logFile)).toHaveLength(2), { interval: 5 });
      // 排队的第二次识别可独立取消，不应终止正在识别的第一个请求。
      const queuedAbort = new AbortController();
      const queued = service.transcribe(
        { kind: 'bytes', filename: 'queued.wav', bytes: make16kMonoWav(0.05) },
        {},
        queuedAbort.signal,
      );
      const queuedRejected = expect(queued).rejects.toThrow('语音识别已取消');
      await vi.waitFor(() => expect(preparedPaths).toHaveLength(3), { interval: 5 });
      queuedAbort.abort();
      await queuedRejected;
      expect(existsSync(preparedPaths[2] ?? '')).toBe(false);
      const activePid = readJsonLines(logFile)[1]?.pid;
      if (typeof activePid !== 'number') throw new Error('缺少识别进程号');
      expect(() => process.kill(activePid, 0)).not.toThrow();
      cancel.abort();
      await rejected;

      const calls = readJsonLines(logFile);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.pid).not.toBe(calls[1]?.pid);
      await expectProcessExited(calls[0]?.pid);
      await expectProcessExited(calls[1]?.pid);
      expect(existsSync(String((calls[0]?.args as Record<string, unknown>)?.audio_path))).toBe(
        false,
      );
      expect(existsSync(String((calls[1]?.args as Record<string, unknown>)?.audio_path))).toBe(
        false,
      );
    } finally {
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('转码期间切换驱动，延迟完成的转码不能重新启动旧服务', async () => {
    const dir = makeTempDir();
    const logFile = join(dir, 'obsolete.jsonl');
    const script = writeFakeAsrMcpServer(dir, { logFile });
    const pluginHost = new PluginHost({});
    let config: SpeechRecognitionConfig = {
      driver: 'mcp',
      command: process.execPath,
      args: JSON.stringify(script),
      toolName: 'transcribe_audio',
      language: 'auto',
    };
    let resume: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let converting = false;
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: config }),
      pluginHost,
      shutdown: new AbortController().signal,
      dependencies: {
        prepareWav: async (audio, path) => {
          converting = true;
          await gate;
          return fakePrepareWav(audio, path);
        },
      },
    });
    try {
      const pending = service.transcribe({
        kind: 'bytes',
        filename: 'voice.wav',
        bytes: make16kMonoWav(),
      });
      await vi.waitFor(() => expect(converting).toBe(true));
      config = { driver: 'openai_plugin' };
      service.onConfigChanged();
      resume();
      await expect(pending).rejects.toThrow();
      expect(readJsonLines(logFile)).toEqual([]);
    } finally {
      resume();
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('连接测试检查 tools/list 与 audio_path，覆盖成功及三种失败场景', async () => {
    const dir = makeTempDir();
    const logFile = join(dir, 'test-conn.jsonl');
    const okScript = writeFakeAsrMcpServer(dir, { mode: 'ok', logFile });
    const missingToolScript = writeFakeAsrMcpServer(dir, { mode: 'missing_tool', logFile });
    const missingPropScript = writeFakeAsrMcpServer(dir, { mode: 'missing_audio_path', logFile });
    const pluginHost = new PluginHost({});
    const shutdown = new AbortController();

    let currentConfig: SpeechRecognitionConfig = {
      driver: 'mcp',
      command: process.execPath,
      args: `"${okScript}"`,
      toolName: 'transcribe_audio',
      language: 'auto',
    };
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: currentConfig }),
      pluginHost,
      shutdown: shutdown.signal,
    });

    try {
      // 1. 成功（只调 tools/list，不调 tools/call）
      const ok = await service.testConnection();
      expect(ok).toEqual({
        ok: true,
        message: '连接成功',
      });
      expect(readJsonLines(logFile).every((entry) => entry.event === 'tools/list')).toBe(true);

      // 2. 工具缺失
      currentConfig = { ...currentConfig, args: `"${missingToolScript}"` };
      service.onConfigChanged();
      const missingTool = await service.testConnection();
      expect(missingTool.ok).toBe(false);
      expect(missingTool.message).toContain('工具名');

      // 3. inputSchema 缺少 audio_path
      currentConfig = { ...currentConfig, args: `"${missingPropScript}"` };
      service.onConfigChanged();
      const missingProp = await service.testConnection();
      expect(missingProp.ok).toBe(false);
      expect(missingProp.message).toContain('无法接收录音');

      // 4. 命令不存在
      currentConfig = {
        ...currentConfig,
        command: '/nonexistent/linetest-missing-asr-binary',
        args: '--api-key secret-not-leaked',
      };
      service.onConfigChanged();
      const missingCmd = await service.testConnection();
      expect(missingCmd.ok).toBe(false);
      expect(missingCmd.message).toContain('无法启动');
      expect(missingCmd.message).not.toContain('secret-not-leaked');
    } finally {
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('摘要脱敏屏蔽 MCP 参数中的敏感标志，更换命令不沿用旧凭据', async () => {
    const dir = makeTempDir();
    const config = new AppConfigStore(join(dir, 'cfg'));
    const host = new WorkbenchHostController({ config });
    try {
      const rawArgs =
        'server.py --api-key secret-one --token=secret-two -k secret-three --model paraformer';
      await host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: '/opt/python',
          args: rawArgs,
          toolName: 'transcribe_audio',
          language: 'zh',
        },
      });
      const snapshot = host.getSnapshot();
      const serialized = JSON.stringify(snapshot);
      for (const leaked of ['secret-one', 'secret-two', 'secret-three']) {
        expect(serialized).not.toContain(leaked);
      }
      expect(snapshot.speechRecognition).toMatchObject({
        driver: 'mcp',
        configured: true,
        command: '/opt/python',
        hasSecret: true,
        toolName: 'transcribe_audio',
        language: 'zh',
      });
      expect(snapshot.speechRecognition.args).toContain('[已隐藏]');
      expect(snapshot.speechRecognition.args).toContain('--model paraformer');

      // 仅改语言且回传脱敏 args 时保留原完整参数
      await host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: '/opt/python',
          args: snapshot.speechRecognition.args,
          toolName: 'transcribe_audio',
          language: 'en',
        },
      });
      expect(config.read().speechRecognition).toMatchObject({
        driver: 'mcp',
        args: rawArgs,
        language: 'en',
      });

      // 更换启动命令后不把旧凭据绑定到新命令
      await expect(
        host.dispatch({
          type: 'save_speech_recognition',
          config: {
            ...config.read().speechRecognition,
            driver: 'mcp',
            command: '/other/python',
            args: snapshot.speechRecognition.args,
            language: 'en',
            toolName: 'transcribe_audio',
          },
        }),
      ).rejects.toThrow('重新填写');
      expect(config.read().speechRecognition).toMatchObject({
        command: '/opt/python',
        args: rawArgs,
      });
      await host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: '/other/python',
          args: 'other.py --model new',
          language: 'en',
          toolName: 'transcribe_audio',
        },
      });
      expect(config.read().speechRecognition).toMatchObject({
        command: '/other/python',
        args: 'other.py --model new',
      });
    } finally {
      await host.close();
    }
  });

  it('扩展密钥参数和认证头在快照与服务错误中均隐藏凭据', async () => {
    const rawArgs =
      '--hf-token hf_example --access-token access-value --key key-value --header "Authorization: Bearer header-value" --header="Authorization: Basic basic-value" --max-tokens 4096';
    const pluginHost = new PluginHost({});
    const service = new SpeechRecognitionService({
      config: () => ({
        speechRecognition: {
          driver: 'mcp',
          command: 'node',
          args: rawArgs,
          toolName: 'transcribe_audio',
          language: 'zh',
        },
      }),
      pluginHost,
      shutdown: new AbortController().signal,
    });
    const list = vi
      .spyOn(McpSpeechClient.prototype, 'listTools')
      .mockRejectedValue(
        new Error('参数错误 hf_example access-value key-value header-value basic-value 4096'),
      );
    try {
      const snapshot = service.summary();
      expect(snapshot.hasSecret).toBe(true);
      for (const secret of [
        'hf_example',
        'access-value',
        'key-value',
        'header-value',
        'basic-value',
        '4096',
      ]) {
        expect(snapshot.args).not.toContain(secret);
      }
      const error = {
        ok: false,
        message: '语音识别服务返回错误',
      };
      expect(await service.testConnection()).toEqual(error);
      expect(service.summary().testState).toMatchObject({
        status: 'error',
        message: error.message,
      });
    } finally {
      list.mockRestore();
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('连接测试允许首次握手耗时 60 秒，并使用 120 秒预算', async () => {
    const dir = makeTempDir();
    const logFile = join(dir, 'cold-start.jsonl');
    const script = writeFakeAsrMcpServer(dir, { logFile });
    const pluginHost = new PluginHost({});
    const service = new SpeechRecognitionService({
      config: () => ({
        speechRecognition: {
          driver: 'mcp',
          command: process.execPath,
          args: JSON.stringify(script),
          toolName: 'transcribe_audio',
          language: 'zh',
        },
      }),
      pluginHost,
      shutdown: new AbortController().signal,
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('超时', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      const connection = service.testConnection();
      // 让串行队列发出 initialize，然后在事件循环读取子进程回复前推进宿主时钟。
      await Promise.resolve();
      vi.advanceTimersByTime(60_000);
      expect(await connection).toMatchObject({ ok: true });
      expect(deadline).toHaveBeenCalledWith(120_000);
      expect(readJsonLines(logFile).map(({ event }) => event)).toEqual(['tools/list']);
    } finally {
      deadline.mockRestore();
      vi.useRealTimers();
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('云端驱动区分未填写与已填写但停用，均不发送连接请求', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await withMediaWork(
      async (host) => {
        await host.dispatch({ type: 'test_speech_recognition' });
        expect(host.getSnapshot().speechRecognition).toMatchObject({
          configured: false,
          openaiPluginConfigured: false,
          testState: { status: 'error' },
        });
        await host.dispatch({
          type: 'configure_plugin',
          pluginId: OPENAI_SPEECH_PLUGIN_ID,
          enabled: false,
          settings: { apiKey: 'synthetic-disabled-key' },
        });
        await host.dispatch({ type: 'test_speech_recognition' });
        expect(host.getSnapshot().speechRecognition).toMatchObject({
          configured: false,
          openaiPluginConfigured: true,
          testState: { status: 'error', message: expect.stringContaining('保存') },
        });
        expect(fetch).not.toHaveBeenCalled();
      },
      { pluginFetch: fetch },
    );
  });

  it('云端测试只检查模型列表状态，使用独立的 10 秒超时并丢弃网络错误', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const pluginFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('不要回显的网络错误'));
    const pluginHost = new PluginHost(
      { [OPENAI_SPEECH_PLUGIN_ID]: { enabled: true, settings: { apiKey: 'synthetic' } } },
      pluginFetch,
    );
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: { driver: 'openai_plugin' } }),
      pluginHost,
      shutdown: new AbortController().signal,
    });
    try {
      expect(await service.testConnection()).toEqual({
        ok: false,
        message: '连不上服务，请检查网络或服务地址',
      });
      expect(timeout).toHaveBeenCalledWith(10_000);
      expect(pluginFetch).toHaveBeenCalledExactlyOnceWith(
        'https://api.openai.com/v1/models',
        expect.objectContaining({ method: 'GET', redirect: 'manual' }),
      );
    } finally {
      timeout.mockRestore();
      service.dispose();
      pluginHost.dispose();
    }
  });

  it.each([
    [401, '语音识别鉴权失败'],
    [503, '语音识别服务返回错误'],
  ] as const)('云端识别 HTTP %i 的异常只保留类型和状态码', async (status, message) => {
    const pluginHost = new PluginHost(
      { [OPENAI_SPEECH_PLUGIN_ID]: { enabled: true, settings: { apiKey: 'synthetic' } } },
      async () => new Response('私人文本 /tmp/private.wav', { status }),
    );
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: { driver: 'openai_plugin' } }),
      pluginHost,
      shutdown: new AbortController().signal,
    });
    try {
      await expect(
        service.transcribe({ kind: 'bytes', filename: 'input.wav', bytes: make16kMonoWav() }),
      ).rejects.toMatchObject({ message, status });
    } finally {
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('云端同时请求词和句时间，按句段归入无标点中文词，跨界词只归一次，长句继续切分', async () => {
    const words = Array.from('大家好我们开始' + '讲'.repeat(32), (word, i) => ({
      word,
      start: i / 2,
      end: (i + 1) / 2,
    }));
    const pluginFetch = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        task: 'transcribe',
        language: 'chinese',
        words,
        segments: [
          { start: 0, end: 1.4, text: '大家好，' },
          { start: 1.6, end: 3.5, text: '我们开始。' },
          { start: 3.5, end: 19.5, text: '服务返回的句子不替换词文本' },
        ],
      }),
    );
    const pluginHost = new PluginHost(
      { [OPENAI_SPEECH_PLUGIN_ID]: { enabled: true, settings: { apiKey: 'synthetic' } } },
      pluginFetch,
    );
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: { driver: 'openai_plugin' } }),
      pluginHost,
      shutdown: new AbortController().signal,
    });
    try {
      const { segments } = await service.transcribe({
        kind: 'bytes',
        filename: 'voice.wav',
        bytes: make16kMonoWav(20),
      });
      const form = pluginFetch.mock.calls[0]?.[1]?.body;
      if (!(form instanceof FormData)) throw new Error('缺少转写表单');
      expect(form.get('response_format')).toBe('verbose_json');
      expect(form.getAll('timestamp_granularities[]')).toEqual(['word', 'segment']);
      expect(segments.map((s) => s.text)).toEqual([
        '大家好',
        '我们开始',
        '讲'.repeat(16),
        '讲'.repeat(16),
      ]);
      expect(segments.flatMap((s) => s.words)).toEqual(
        words.map(({ word, start, end }) => ({
          text: word,
          startTick: start * 60_000,
          endTick: end * 60_000,
        })),
      );
    } finally {
      service.dispose();
      pluginHost.dispose();
    }
  });

  it('openai_plugin 按标点与停顿切句，词文本与插件凭据相同时保留原文', async () => {
    const pluginFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        Response.json({
          words: [
            { word: '第一', start: 0.0, end: 0.3 },
            { word: '句。', start: 0.3, end: 0.6 },
            { word: '第二句', start: 1.6, end: 2.0 },
            { word: '4096', start: 3.0, end: 3.2 },
          ],
        }),
      );
    const pluginHost = new PluginHost(
      {
        [OPENAI_SPEECH_PLUGIN_ID]: {
          enabled: true,
          settings: { baseUrl: 'https://speech.example.test/v1', apiKey: '4096' },
        },
      },
      pluginFetch,
    );
    const shutdown = new AbortController();
    const service = new SpeechRecognitionService({
      config: () => ({ speechRecognition: { driver: 'openai_plugin' } }),
      pluginHost,
      shutdown: shutdown.signal,
    });
    try {
      const check = await service.testConnection();
      expect(check.ok).toBe(true);
      expect(pluginHost.redactSecrets('4096')).not.toBe('4096');
      const transcript = await service.transcribe({
        kind: 'bytes',
        filename: 'voice.wav',
        bytes: make16kMonoWav(4),
      });
      expect(transcript.engine).toBeUndefined();
      expect(transcript.segments).toEqual([
        {
          startTick: 0,
          endTick: 36_000,
          text: '第一句。',
          words: [
            { text: '第一', startTick: 0, endTick: 18_000 },
            { text: '句。', startTick: 18_000, endTick: 36_000 },
          ],
        },
        {
          startTick: 96_000,
          endTick: 120_000,
          text: '第二句',
          words: [{ text: '第二句', startTick: 96_000, endTick: 120_000 }],
        },
        {
          startTick: 180_000,
          endTick: 192_000,
          text: '4096',
          words: [{ text: '4096', startTick: 180_000, endTick: 192_000 }],
        },
      ]);
    } finally {
      service.dispose();
      pluginHost.dispose();
    }
  });

  const realFfmpeg = resolveTestFfmpegPath();
  it.skipIf(!realFfmpeg)(
    '真 FFmpeg 将 24 kHz 立体声 WAV 转为 16 kHz 单声道 16-bit PCM WAV 并送入假 MCP 识别',
    async () => {
      const dir = makeTempDir('lt-asr-ffmpeg-');
      const logFile = join(dir, 'ffmpeg-e2e.jsonl');
      const serverScript = writeFakeAsrMcpServer(dir, { mode: 'ok', logFile });
      const pluginHost = new PluginHost({});
      const shutdown = new AbortController();
      const service = new SpeechRecognitionService({
        config: () => ({
          ffmpegPath: realFfmpeg,
          speechRecognition: {
            driver: 'mcp',
            command: process.execPath,
            args: `"${serverScript}"`,
            toolName: 'transcribe_audio',
            language: 'zh',
          },
        }),
        pluginHost,
        shutdown: shutdown.signal,
      });

      try {
        // 明确提供 24 kHz 立体声，确保采样率与声道数都必须实际转换。
        const stereoWav = new Uint8Array(tone(48_000, 24_000));
        const result = await service.transcribe({
          kind: 'bytes',
          filename: 'stereo.wav',
          bytes: stereoWav,
        });
        expect(result.segments[0]?.text).toBe('你好世界');
        const calls = readJsonLines(logFile);
        expect(calls).toHaveLength(1);
        expect(calls[0]?.wavHeader).toEqual({
          riff: 'RIFF',
          wave: 'WAVE',
          audioFormat: 1,
          channels: 1,
          sampleRate: 16_000,
          bitsPerSample: 16,
        });
        const sentPath = String((calls[0]?.args as Record<string, unknown>)?.audio_path);
        expect(existsSync(sentPath)).toBe(false);
      } finally {
        service.dispose();
        pluginHost.dispose();
      }
    },
  );
});

describe('WorkbenchHostController alignVoice 统一识别服务接线', () => {
  it('仅配置本地 MCP 的录音保存入口自动用句级转写生成待审卡', async () => {
    const dir = makeTempDir();
    const logFile = join(dir, 'recorder.jsonl');
    const script = writeFakeAsrMcpServer(dir, { mode: 'sentence_only', logFile });
    const pluginFetch = vi.fn<typeof fetch>();
    await withMediaWork(
      async (host) => {
        await host.dispatch({
          type: 'save_speech_recognition',
          config: {
            driver: 'mcp',
            command: process.execPath,
            args: JSON.stringify(script),
          },
        });
        await host.dispatch({ type: 'test_speech_recognition' });
        expect(host.getSnapshot().speechRecognition.testState).toMatchObject({
          status: 'ok',
          message: '连接成功',
        });
        await host.dispatch({
          type: 'save_recorded_voice',
          startTick: 0,
          wavBase64: Buffer.from(make16kMonoWav(2)).toString('base64'),
          autoAlign: true,
        });
        expect(cards(host)[0]).toMatchObject({
          summary: '对齐口播转写',
          status: 'pending',
          commands: expect.arrayContaining([
            expect.objectContaining({
              type: 'add_take',
              take: expect.objectContaining({
                payload: expect.objectContaining({
                  text: '只有句级结果',
                  words: [{ id: 'asr-0', text: '只有句级结果', startTick: 6000, endTick: 72000 }],
                }),
              }),
            }),
          ]),
        });
        expect(readJsonLines(logFile).map((item) => item.event)).toEqual([
          'tools/list',
          'tools/call',
        ]);
        expect(pluginFetch).not.toHaveBeenCalled();
      },
      { speechRecognition: { prepareWav: fakePrepareWav }, pluginFetch },
    );
  });

  it('录音自动对齐走本地 MCP 生成待审修改卡并传递作品读音词典热词，显式插件调用独立', async () => {
    const dir = makeTempDir('lt-asr-host-');
    const logFile = join(dir, 'host-align.jsonl');
    const serverScript = writeFakeAsrMcpServer(dir, { mode: 'ok', logFile });
    const pluginFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ words: [{ word: '云端词', start: 0.2, end: 0.8 }] }));

    await withMediaWork(
      async (host, directory) => {
        await host.dispatch({
          type: 'save_speech_recognition',
          config: {
            driver: 'mcp',
            command: process.execPath,
            args: `"${serverScript}"`,
            toolName: 'transcribe_audio',
            language: 'zh',
          },
        });
        await host.dispatch({
          type: 'configure_plugin',
          pluginId: OPENAI_SPEECH_PLUGIN_ID,
          enabled: true,
          settings: { baseUrl: 'https://speech.example.test/v1', apiKey: 'cloud-secret' },
        });
        applyFixture(host, {
          type: 'set_pronunciation_dict',
          rules: [{ id: 'r1', term: 'Linetest', reading: '线拍' }],
        });

        const wav = tone(24_000);
        // 使用口播录音归档前缀，避免后台素材理解队列并行调用同一本地 MCP 干扰调用计数。
        const filePath = join(directory, 'assets', 'voice-rec-mcp.wav');
        writeFileSync(filePath, wav);
        await host.dispatch({ type: 'import_asset', filePath });
        const asset = currentWork(host).assets[0];
        if (!asset) throw new Error('缺少导入音频');
        const clip = voiceClip('mcp-spoken', '旧文字', 0);
        const payload = clip.takes[0]?.payload;
        if (payload?.kind !== 'narration') throw new Error('缺少旁白候选');
        payload.assetId = asset.id;
        clip.range.endTick = 180_000;
        applyFixture(host, { type: 'add_clip', trackId: 'voice', clip });

        await host.dispatch({
          type: 'save_recorded_voice',
          clipId: clip.id,
          startTick: 0,
          autoAlign: true,
          wavBase64: wav.toString('base64'),
        });
        expect(pluginFetch).not.toHaveBeenCalled();
        const mcpCard = cards(host)[0];
        expect(mcpCard?.commands[0]).toMatchObject({
          take: {
            payload: {
              text: '你好世界',
              words: [
                { text: '你好', startTick: 6_000, endTick: 30_000 },
                { text: '世界', startTick: 30_000, endTick: 60_000 },
              ],
            },
          },
        });
        const logged = readJsonLines(logFile);
        expect(logged).toHaveLength(1);
        expect((logged[0]?.args as Record<string, unknown>)?.hotwords).toEqual(['Linetest']);

        const words = await host.pluginHost.alignAudio(
          { kind: 'audio', filename: 'test.wav', bytes: wav },
          new AbortController().signal,
          OPENAI_SPEECH_PLUGIN_ID,
        );
        expect(pluginFetch).toHaveBeenCalledTimes(1);
        expect(words).toMatchObject([{ text: '云端词', startTick: 12000, endTick: 48000 }]);
      },
      {
        pluginFetch,
        speechRecognition: { prepareWav: fakePrepareWav },
      },
    );
  });
});

it.skipIf(!resolveTestFfmpegPath()).each(['close_work', 'exit'] as const)(
  '素材自动转写处于在途时，%s 回收本地 MCP 进程与识别 WAV',
  async (action) => {
    await withMediaWork(async (host, _directory, root) => {
      const logFile = join(root, 'slow-asset.jsonl');
      const script = writeFakeAsrMcpServer(root, { mode: 'slow', logFile });
      await host.dispatch({ type: 'set_ffmpeg_path', path: resolveTestFfmpegPath() ?? null });
      await host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: process.execPath,
          args: JSON.stringify(script),
          toolName: 'transcribe_audio',
          language: 'zh',
        },
      });
      const path = join(root, 'asset.wav');
      writeFileSync(path, tone());
      await host.dispatch({ type: 'import_asset', filePath: path });
      await vi.waitFor(
        () => expect(readJsonLines(logFile).some((row) => row.event === 'tools/call')).toBe(true),
        { timeout: 5000 },
      );
      const call = readJsonLines(logFile).find((row) => row.event === 'tools/call');
      const wav = (call?.args as Record<string, string>).audio_path;
      if (action === 'exit') await host.close();
      else await host.dispatch({ type: 'close_work' });
      await expectProcessExited(call?.pid);
      expect(wav && existsSync(wav)).toBe(false);
    });
  },
);

describe('对导演说话', () => {
  it.each(['ok', 'is_error', 'cancel', 'switch', 'close', 'timeout'] as const)(
    '本地优先，%s 后清理录音且不在作品中新增素材',
    async (mode) => {
      const pluginFetch = vi.fn<typeof fetch>();
      await withMediaWork(
        async (host, _directory, root) => {
          const logFile = join(root, 'voice.jsonl');
          const script = writeFakeAsrMcpServer(root, {
            mode: mode === 'ok' || mode === 'is_error' ? mode : 'slow',
            logFile,
          });
          await host.dispatch({
            type: 'save_speech_recognition',
            config: { driver: 'mcp', command: process.execPath, args: JSON.stringify(script) },
          });
          if (mode !== 'ok')
            await host.dispatch({
              type: 'configure_plugin',
              pluginId: OPENAI_SPEECH_PLUGIN_ID,
              enabled: true,
              settings: { apiKey: 'synthetic' },
            });
          const before = currentWork(host);
          const requestId = 'voice-1';
          const pending = host.recognizeVoice({
            requestId,
            workId: before.metadata.id,
            bytes: make16kMonoWav(),
          });
          let path: string;
          if (mode === 'ok') await expect(pending).resolves.toBe('你好世界');
          else if (mode === 'is_error')
            await expect(pending).rejects.toThrow('语音识别服务返回错误');
          else if (mode === 'timeout') await expect(pending).rejects.toThrow(/超时/);
          else {
            const rejected = expect(pending).rejects.toThrow(/取消/);
            await vi.waitFor(() => expect(readJsonLines(logFile)).toHaveLength(1), {
              timeout: 5000,
            });
            const call = readJsonLines(logFile)[0];
            path = String((call?.args as Record<string, unknown>).audio_path);
            if (process.platform !== 'win32') {
              expect(statSync(path).mode & 0o777).toBe(0o600);
              expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
            }
            if (mode === 'close') await host.close();
            else if (mode === 'switch') await host.dispatch({ type: 'create_conversation' });
            else await host.dispatch({ type: 'cancel_voice_input', requestId });
            await rejected;
          }
          const entry = readJsonLines(logFile)[0];
          path = String((entry?.args as Record<string, unknown>).audio_path);
          expect(basename(path)).toMatch(/^[a-f\d-]{36}\.wav$/);
          expect(existsSync(dirname(path))).toBe(false);
          expect(pluginFetch).not.toHaveBeenCalled();
          if (mode !== 'close') expect(currentWork(host)).toEqual(before);
        },
        { pluginFetch, ...(mode === 'timeout' && { speechRecognition: { minTimeoutMs: 400 } }) },
      );
    },
  );

  it('清理异常退出的临时录音，不进入链接或其他配置的目录', async () => {
    const root = makeTempDir();
    const configDir = join(root, 'config');
    let residual = '';
    await withVoiceWav(configDir, make16kMonoWav(), new AbortController().signal, async (file) => {
      residual = join(root, basename(dirname(file)));
      mkdirSync(residual);
      writeFileSync(join(residual, 'remnant.wav'), make16kMonoWav());
    });
    const external = join(root, 'keep');
    mkdirSync(external);
    writeFileSync(join(external, 'keep.wav'), make16kMonoWav());
    symlinkSync(external, residual.slice(0, -6) + '123456', 'junction');
    await cleanVoiceRecordings(join(root, 'other'), root);
    expect(existsSync(residual)).toBe(true);
    await cleanVoiceRecordings(configDir, root);
    expect(existsSync(residual)).toBe(false);
    expect(existsSync(join(external, 'keep.wav'))).toBe(true);
  });

  it('未配置时拒绝，云端仅授权当前端点，单次与长期授权独立于素材识别', async () => {
    const pluginFetch = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ words: [{ word: '慢一点', start: 0, end: 1 }] }),
      );
    await withMediaWork(
      async (host, _directory, root) => {
        const config = new AppConfigStore(join(root, 'config'));
        const request = {
          workId: currentWork(host).metadata.id,
          requestId: 'voice',
          bytes: make16kMonoWav(),
        };
        await expect(host.recognizeVoice(request)).rejects.toThrow('配置语音识别');
        const configure = (baseUrl: string) =>
          host.dispatch({
            type: 'configure_plugin',
            pluginId: OPENAI_SPEECH_PLUGIN_ID,
            enabled: true,
            settings: { apiKey: 'never-show', baseUrl },
          });
        await configure('https://speech.example.test/v1');
        const cloud = host.getSnapshot().speechRecognition.voiceCloud;
        expect(cloud).toMatchObject({ origin: 'https://speech.example.test', allowed: false });
        const endpointId = cloud?.endpointId;
        const call = (consent?: 'once' | 'always') =>
          host.recognizeVoice({ ...request, cloud: { endpointId, consent } });
        await expect(call()).rejects.toThrow('请先允许');
        await expect(
          host.recognizeVoice({
            ...request,
            bytes: make16kMonoWav(61),
            cloud: { endpointId, consent: 'always' },
          }),
        ).rejects.toThrow('时长');
        expect(pluginFetch).not.toHaveBeenCalled();
        await expect(call('once')).resolves.toBe('慢一点');
        expect(config.read().voiceCloudConsent).toBeUndefined();
        await expect(call()).rejects.toThrow('请先允许');
        await expect(call('always')).resolves.toBe('慢一点');
        expect(config.read().voiceCloudConsent).toBe(endpointId);
        expect(config.read().speechRecognition).toEqual({ driver: 'openai_plugin' });
        const reopened = new WorkbenchHostController({ config, pluginFetch });
        try {
          expect(reopened.getSnapshot().speechRecognition.voiceCloud?.allowed).toBe(true);
        } finally {
          await reopened.close();
        }
        await expect(call()).resolves.toBe('慢一点');
        await host.dispatch({ type: 'revoke_voice_cloud_consent' });
        expect(config.read().voiceCloudConsent).toBeUndefined();
        await expect(call()).rejects.toThrow('请先允许');
        await call('always');
        // 切换到本机后，即便尚未配置启动命令，也不能回退到之前已长期允许的云端。
        await host.dispatch({ type: 'save_speech_recognition', config: { driver: 'mcp' } });
        expect(host.getSnapshot().speechRecognition.voiceCloud).toBeUndefined();
        await expect(call()).rejects.toThrow('请先配置语音识别');
        await host.dispatch({
          type: 'save_speech_recognition',
          config: { driver: 'openai_plugin' },
          cloud: { apiKey: '', baseUrl: 'https://speech.example.test/v2', asrModel: '' },
        });
        expect(config.read().voiceCloudConsent).toBeUndefined();
        expect(host.getSnapshot().speechRecognition.voiceCloud?.allowed).toBe(false);
        await expect(call('once')).rejects.toThrow('更换');
        await configure('https://speech.example.test/v1?key=never-show');
        expect(host.getSnapshot().speechRecognition.voiceCloud).toBeUndefined();
        expect(pluginFetch).toHaveBeenCalledTimes(4);
        expect(pluginFetch.mock.calls[0]?.[0]).toBe(
          'https://speech.example.test/v1/audio/transcriptions',
        );
        expect(currentWork(host).assets).toEqual([]);
      },
      { pluginFetch },
    );
  });

  it.each([301, 302, 303, 307, 308])('云端识别不向 %i 重定向地址转发音频', async (status) => {
    const pluginFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(null, { status, headers: { location: 'https://example.test/other' } }),
      );
    const plugins = new PluginHost(
      {
        [OPENAI_SPEECH_PLUGIN_ID]: {
          enabled: true,
          settings: { baseUrl: 'https://example.test/v1' },
        },
      },
      pluginFetch,
    );
    try {
      await expect(
        plugins.alignAudio(
          { kind: 'audio', filename: 'voice.wav', bytes: make16kMonoWav() },
          new AbortController().signal,
        ),
      ).rejects.toThrow('识别服务返回重定向，已拒绝转发录音');
      expect(pluginFetch).toHaveBeenCalledExactlyOnceWith(
        'https://example.test/v1/audio/transcriptions',
        expect.objectContaining({ redirect: 'manual' }),
      );
    } finally {
      plugins.dispose();
    }
  });
});

it('残留录音有一个删除失败仍清理其他目录，仅汇报数量', async () => {
  const root = makeTempDir();
  let prefix = '';
  await withVoiceWav(root, make16kMonoWav(), new AbortController().signal, async (path) => {
    prefix = join(root, basename(dirname(path)).slice(0, -6));
  });
  const dirs = ['000000', '111111', '222222'].map((n) => prefix + n);
  for (const dir of dirs) mkdirSync(dir);
  vi.mocked(rm).mockRejectedValueOnce(new Error('private-path.wav'));
  await expect(cleanVoiceRecordings(root, root)).rejects.toThrow(
    new Error('有 1 个临时录音目录未能清理'),
  );
  expect(dirs.filter((dir) => existsSync(dir))).toHaveLength(1);
});

it('切换对话后拒绝原对话的识别请求，不能向新对话写语音批注', async () => {
  await withMediaWork(async (host) => {
    await host.dispatch({ type: 'create_conversation' });
    const conversationId = host.getSnapshot().session.activeConversationId;
    const workId = currentWork(host).metadata.id;
    await host.dispatch({ type: 'create_conversation' });
    await expect(
      host.recognizeVoice({ conversationId, workId, requestId: 'old', bytes: make16kMonoWav() }),
    ).rejects.toThrow('对话已切换');
    await expect(
      host.dispatch({
        type: 'send_prompt',
        text: '原对话',
        voiceNote: { workId, conversationId, frameIndex: 0 },
      }),
    ).rejects.toThrow('对话已切换');
    expect(currentWork(host).annotations).toEqual([]);
  });
});
