import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpeechRecognitionConfig } from '@linetest/contracts';
import { McpSpeechClient } from '../tts/mcp-speech-client.js';
import { PluginHost } from '../../plugins/plugin-host.js';
import { SpeechRecognitionService } from '../recognition/speech-recognition.js';
import {
  createTempDirRegistry,
  expectProcessExited,
  fakePrepareWav,
  make16kMonoWav,
  readJsonLines,
  writeFakeAsrMcpServer,
} from './speech-recognition-fixtures.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

const tempDirs = createTempDirRegistry();
afterEach(() => tempDirs.cleanup());

describe('SpeechRecognitionService MCP 端到端与生命周期', () => {
  it('按协议传递参数、复用长驻进程、无作品时不传 hotwords，且成败后都删除临时 WAV 目录', async () => {
    const dir = tempDirs.makeTempDir();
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
      tempDirs.trackTempDir(directory);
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
    const dir = tempDirs.makeTempDir();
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
    const dir = tempDirs.makeTempDir();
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
    const dir = tempDirs.makeTempDir();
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
      expect(ok).toEqual({ ok: true, message: '连接成功' });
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
});
