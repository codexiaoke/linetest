import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AppConfigStore } from '../config-store.js';
import {
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PluginHost,
} from '../plugin-host.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { tone, voiceClip } from './media-fixtures.js';

const roots: string[] = [];
function tempDir() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-plugin-')));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('PluginHost 实例化语音与素材库插件，密钥严禁进入快照摘要，且素材检索拦截越界路径', async () => {
  const root = tempDir();
  const library = join(root, 'lib');
  mkdirSync(join(library, 'diagrams'), { recursive: true });
  writeFileSync(join(library, 'diagrams/arch.png'), Buffer.from('png-data'));
  writeFileSync(join(library, 'notes.txt'), 'ignored');

  const wavBytes = tone();
  const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/audio/speech')) {
      return new Response(Buffer.from(wavBytes), { status: 200 });
    }
    if (url.endsWith('/audio/transcriptions')) {
      return new Response(
        JSON.stringify({
          words: [
            { word: '你好', start: 0, end: 0.4 },
            { word: '世界', start: 0.45, end: 0.9 },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;

  const host = new PluginHost(
    {
      [OPENAI_SPEECH_PLUGIN_ID]: {
        enabled: true,
        settings: {
          baseUrl: 'https://speech.example.test/v1',
          apiKey: 'sk-super-secret-value',
          ttsModel: 'tts-1',
          voice: 'nova',
        },
      },
      [LOCAL_MEDIA_LIBRARY_PLUGIN_ID]: {
        enabled: true,
        settings: { libraryDir: library },
      },
    },
    fakeFetch,
  );

  // 快照摘要绝不能泄露 API Key 明文。
  const summaries = host.summaries();
  expect(JSON.stringify(summaries)).not.toContain('sk-super-secret-value');
  expect(summaries.find((s) => s.id === OPENAI_SPEECH_PLUGIN_ID)).toMatchObject({
    enabled: true,
    configured: true,
    hasSecret: true,
    publicSettings: { baseUrl: 'https://speech.example.test/v1', ttsModel: 'tts-1', voice: 'nova' },
  });

  // 语音插件可直接合成 WAV 与提取词级时间戳。
  const synth = host.activeSpeechSynthesizer();
  expect(synth).toBeDefined();
  const audio = await synth?.('测试旁白');
  expect(audio?.byteLength).toBe(wavBytes.byteLength);
  const words = await host
    .activeSpeechPlugin()
    ?.align({ filename: 'test.wav', kind: 'audio', bytes: wavBytes }, new AbortController().signal);
  expect(words).toEqual([
    { id: 'asr-0', text: '你好', startTick: 0, endTick: 24000 },
    { id: 'asr-1', text: '世界', startTick: 27000, endTick: 54000 },
  ]);

  // 本地素材库工具自动注册到 PluginRegistry，检索并拦截越界路径。
  const tools = host.listAgentTools();
  const searchTool = tools.find((t) => t.name === 'search_media_library');
  expect(searchTool).toBeDefined();
  const found = (await searchTool?.invoke(
    { query: 'arch' },
    { signal: new AbortController().signal },
  )) as { items: { id: string; title: string }[] };
  expect(found.items).toEqual([{ id: 'diagrams/arch.png', title: 'arch.png', kind: 'image' }]);

  const media = host.activeMediaSource();
  await expect(media?.fetch('../outside.png', new AbortController().signal)).rejects.toThrow();
});

it('经桌面请求 configure_plugin 持久化插件配置，密钥留空保留原值并驱动 generate_tts', async () => {
  const root = tempDir();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const wavBytes = tone();
  const pluginFetch = vi.fn(
    async () => new Response(Buffer.from(wavBytes), { status: 200 }),
  ) as unknown as typeof fetch;

  const host = new WorkbenchHostController({ config, pluginFetch });
  try {
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: OPENAI_SPEECH_PLUGIN_ID,
      enabled: true,
      settings: {
        baseUrl: 'https://tts.local.test/v1',
        apiKey: 'sk-keep-me',
        voice: 'alloy',
      },
    });
    expect(JSON.stringify(host.getSnapshot())).not.toContain('sk-keep-me');
    expect(config.read().plugins[OPENAI_SPEECH_PLUGIN_ID]?.settings.apiKey).toBe('sk-keep-me');

    // 更新音色时 apiKey 留空，原有密钥必须保留。
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: OPENAI_SPEECH_PLUGIN_ID,
      enabled: true,
      settings: { voice: 'shimmer', apiKey: '' },
    });
    expect(config.read().plugins[OPENAI_SPEECH_PLUGIN_ID]?.settings).toMatchObject({
      apiKey: 'sk-keep-me',
      voice: 'shimmer',
    });

    await host.dispatch({ type: 'create_work', title: '配音插件测试', directory: workDir });
    await host.dispatch({
      type: 'command',
      command: {
        type: 'add_clip',
        trackId: 'voice',
        clip: voiceClip('v1', '你好。'),
      },
    });
    await host.dispatch({ type: 'generate_tts', clipId: 'v1' });
    expect(pluginFetch).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});
