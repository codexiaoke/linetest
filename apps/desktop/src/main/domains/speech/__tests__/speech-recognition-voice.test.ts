import { existsSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import {
  applyFixture,
  currentWork,
  tone,
  voiceClip,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';
import { OPENAI_SPEECH_PLUGIN_ID, PluginHost } from '../../plugins/plugin-host.js';
import { cleanVoiceRecordings, withVoiceWav } from '../recognition/voice-input.js';
import {
  cards,
  createTempDirRegistry,
  expectProcessExited,
  fakePrepareWav,
  make16kMonoWav,
  readJsonLines,
  resolveTestFfmpegPath,
  writeFakeAsrMcpServer,
} from './speech-recognition-fixtures.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

const tempDirs = createTempDirRegistry();
afterEach(() => tempDirs.cleanup());

describe('WorkbenchHostController alignVoice 统一识别服务接线', () => {
  it('仅配置本地 MCP 的录音保存入口自动用句级转写生成待审卡', async () => {
    const dir = tempDirs.makeTempDir();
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
    const dir = tempDirs.makeTempDir('lt-asr-host-');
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
    const root = tempDirs.makeTempDir();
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
  const root = tempDirs.makeTempDir();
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
