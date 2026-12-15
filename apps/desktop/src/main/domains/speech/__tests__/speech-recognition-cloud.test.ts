import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { tone, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import { OPENAI_SPEECH_PLUGIN_ID, PluginHost } from '../../plugins/plugin-host.js';
import { SpeechRecognitionService } from '../recognition/speech-recognition.js';
import { McpSpeechClient } from '../tts/mcp-speech-client.js';
import {
  createTempDirRegistry,
  make16kMonoWav,
  readJsonLines,
  resolveTestFfmpegPath,
  writeFakeAsrMcpServer,
} from './speech-recognition-fixtures.js';

const tempDirs = createTempDirRegistry();
afterEach(() => tempDirs.cleanup());

describe('SpeechRecognitionService 凭据脱敏、云端驱动与真实转码', () => {
  it('摘要脱敏屏蔽 MCP 参数中的敏感标志，更换命令不沿用旧凭据', async () => {
    const dir = tempDirs.makeTempDir();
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
    const dir = tempDirs.makeTempDir();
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
      const dir = tempDirs.makeTempDir('lt-asr-ffmpeg-');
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
