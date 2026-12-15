import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import {
  COSMIC_SCIFI_PACK_PLUGIN_ID,
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  MCP_SPEECH_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
  PluginHost,
} from '../plugin-host.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import {
  applyFixture,
  acceptEdit,
  tone,
  voiceClip,
} from '../../../__tests__/fixtures/media-fixtures.js';

const roots: string[] = [];
function tempDir() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-plugin-')));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('遗留 mcp_speech 不再暴露或允许经插件入口配置，但其参数中的凭据仍参与全局脱敏', () => {
  const args = 'tts.py --api-key="key with spaces" --token=token.+ --api-key next-key -k short-key';
  const host = new PluginHost({
    [MCP_SPEECH_PLUGIN_ID]: { enabled: false, settings: { command: 'python', args } },
    [OPENAI_IMAGE_GEN_PLUGIN_ID]: {
      enabled: false,
      settings: { apiKey: 'next-key-suffix', service: { clientSecret: 'nested-secret' } },
    },
  });
  expect(host.summaries().find(({ id }) => id === MCP_SPEECH_PLUGIN_ID)).toBeUndefined();
  expect(
    host.redactSecrets('key with spaces token.+ next-key-suffix next-key short-key nested-secret'),
  ).toBe(Array.from({ length: 6 }, () => '[REDACTED]').join(' '));
  expect(() => host.mergeSettings(MCP_SPEECH_PLUGIN_ID, true, { command: 'python' })).toThrow(
    '配音',
  );
});

it('PluginHost 实例化语音与素材库插件，密钥严禁进入快照摘要，且素材检索拦截越界路径', async () => {
  const root = tempDir();
  const library = join(root, 'lib');
  mkdirSync(join(library, 'diagrams'), { recursive: true });
  writeFileSync(join(library, 'diagrams/arch.png'), Buffer.from('png-data'));
  writeFileSync(join(library, 'notes.txt'), 'ignored');

  const wavBytes = tone();
  const fakeFetch = vi.fn<typeof fetch>(async (input) => {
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
  });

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

  // 语音插件仅负责 ASR 词级时间戳提取，不再作为独立 TTS 入口。
  const words = await host.alignAudio(
    { filename: 'test.wav', kind: 'audio', bytes: wavBytes },
    new AbortController().signal,
  );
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
  expect(JSON.stringify(found)).not.toContain(library);
  expect(found.items).toEqual([{ id: 'diagrams/arch.png', title: 'arch.png', kind: 'image' }]);

  const media = host.activeMediaSource();
  await expect(media?.fetch('../outside.png', new AbortController().signal)).rejects.toThrow();
});

it('OpenAI 兼容图片生成通过确认工具解码 Base64，也支持下载 URL 成品', async () => {
  const signal = new AbortController().signal;
  const image = Buffer.from('synthetic PNG bytes');
  const url = 'https://media.example.test/render.jpg';
  const fakeFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: image.toString('base64') }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ url }] }))
    .mockResolvedValueOnce(new Response(image, { headers: { 'content-type': 'image/jpeg' } }));
  const host = new PluginHost(
    {
      [OPENAI_IMAGE_GEN_PLUGIN_ID]: {
        enabled: true,
        settings: {
          baseUrl: 'https://images.example.test/v1/',
          apiKey: 'synthetic-image-credential',
          token: 'hidden-token',
          secret: 'hidden-secret',
        },
      },
    },
    fakeFetch,
  );
  const summary = host.summaries().find((entry) => entry.id === OPENAI_IMAGE_GEN_PLUGIN_ID);
  expect(summary).toMatchObject({
    enabled: true,
    configured: true,
    hasSecret: true,
    tools: ['generate_image'],
  });
  expect(summary?.publicSettings).toEqual({
    baseUrl: 'https://images.example.test/v1',
    model: 'gpt-image-1',
    size: '1536x1024',
  });
  expect(JSON.stringify(host.summaries())).not.toMatch(
    /synthetic-image-credential|hidden-token|hidden-secret/,
  );

  const tool = host.listAgentTools().find((t) => t.name === 'generate_image');
  if (!tool) throw new Error('缺少图片生成工具');
  expect(tool.requiresConfirmation).toBe(true);
  await expect(tool.invoke({ prompt: '星球' }, { signal })).rejects.toThrow('创作者确认');
  expect(fakeFetch).not.toHaveBeenCalled();
  await expect(tool.invoke({ prompt: '星球' }, { signal, confirmed: true })).resolves.toEqual({
    kind: 'image',
    filename: 'generated-image.png',
    bytes: image,
  });
  expect(fakeFetch).toHaveBeenNthCalledWith(
    1,
    'https://images.example.test/v1/images/generations',
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic-image-credential',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'gpt-image-1', size: '1536x1024', prompt: '星球' }),
      redirect: 'error',
      signal,
    },
  );
  await expect(host.generateMedia(OPENAI_IMAGE_GEN_PLUGIN_ID, '星球', signal)).resolves.toEqual({
    kind: 'image',
    filename: 'generated-image.jpg',
    bytes: new Uint8Array(image),
  });
  expect(fakeFetch).toHaveBeenNthCalledWith(3, url, { signal });
  host.reload({});
  await expect(tool.invoke({ prompt: '星球' }, { signal, confirmed: true })).rejects.toThrow(
    '停用',
  );
});

it('Pexels 查询图片和视频，按稳定标识拉取最高分辨率 MP4 及原图', async () => {
  const signal = new AbortController().signal;
  const photo = {
    id: 61,
    alt: '日落',
    src: {
      original: 'https://cdn.example.test/photo.jpg',
      medium: 'https://cdn.example.test/medium.jpg',
    },
  };
  const video = { id: 61, image: 'https://cdn.example.test/poster.jpg' };
  const originalVideo = 'https://cdn.example.test/video.mp4';
  const fakeFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ photos: [photo] }))
    .mockResolvedValueOnce(Response.json({ videos: [video] }))
    .mockResolvedValueOnce(Response.json({ photos: [photo] }))
    .mockResolvedValueOnce(Response.json({ videos: [video] }))
    .mockResolvedValueOnce(Response.json(photo))
    .mockResolvedValueOnce(new Response(new Uint8Array([1, 2])))
    .mockResolvedValueOnce(
      Response.json({
        video_files: [
          {
            file_type: 'video/mp4',
            width: 320,
            height: 240,
            link: 'https://cdn.example.test/low.mp4',
          },
          { file_type: 'video/mp4', width: 1920, height: 1080, link: originalVideo },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(new Uint8Array([3, 4])));
  const host = new PluginHost(
    {
      [PEXELS_MEDIA_PLUGIN_ID]: {
        enabled: true,
        settings: {
          baseUrl: 'https://stock.example.test/v1/',
          apiKey: 'synthetic-stock-credential',
        },
      },
    },
    fakeFetch,
  );
  const items = [
    { id: 'image:61', title: '日落', kind: 'image', previewUrl: photo.src.medium },
    { id: 'video:61', title: 'Pexels 视频 #61', kind: 'video', previewUrl: video.image },
  ];
  await expect(host.searchMedia(PEXELS_MEDIA_PLUGIN_ID, 'red & blue', signal)).resolves.toEqual(
    items,
  );
  const tool = host.listAgentTools().find((t) => t.name === 'search_stock_media');
  if (!tool) throw new Error('缺少素材检索工具');
  expect(tool.requiresConfirmation).toBe(false);
  await expect(tool.invoke({ query: 'red & blue' }, { signal })).resolves.toEqual({ items });
  const apiOptions = {
    headers: { authorization: 'synthetic-stock-credential' },
    signal,
    redirect: 'error',
  };
  expect(fakeFetch).toHaveBeenNthCalledWith(
    1,
    'https://stock.example.test/v1/search?query=red+%26+blue&per_page=25',
    apiOptions,
  );
  expect(fakeFetch).toHaveBeenNthCalledWith(
    2,
    'https://stock.example.test/v1/videos/search?query=red+%26+blue&per_page=25',
    apiOptions,
  );
  await expect(host.fetchMedia(PEXELS_MEDIA_PLUGIN_ID, 'image:61', signal)).resolves.toEqual({
    kind: 'image',
    filename: 'pexels-photo-61.jpg',
    bytes: new Uint8Array([1, 2]),
  });
  await expect(host.fetchMedia(PEXELS_MEDIA_PLUGIN_ID, 'video:61', signal)).resolves.toEqual({
    kind: 'video',
    filename: 'pexels-video-61.mp4',
    bytes: new Uint8Array([3, 4]),
  });
  expect(fakeFetch).toHaveBeenNthCalledWith(
    5,
    'https://stock.example.test/v1/photos/61',
    apiOptions,
  );
  expect(fakeFetch).toHaveBeenNthCalledWith(6, photo.src.original, { signal });
  expect(fakeFetch).toHaveBeenNthCalledWith(
    7,
    'https://stock.example.test/v1/videos/videos/61',
    apiOptions,
  );
  expect(fakeFetch).toHaveBeenNthCalledWith(8, originalVideo, { signal });
  await expect(host.fetchMedia(PEXELS_MEDIA_PLUGIN_ID, '../private', signal)).rejects.toThrow(
    '素材标识',
  );
  expect(fakeFetch).toHaveBeenCalledTimes(8);
  expect(JSON.stringify(host.summaries())).not.toContain('synthetic-stock-credential');
});

it('在线插件缺少密钥时显式拒绝，内置原语包只读且无凭据', async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  const signal = new AbortController().signal;
  const host = new PluginHost(
    {
      [OPENAI_IMAGE_GEN_PLUGIN_ID]: { enabled: true, settings: {} },
      [PEXELS_MEDIA_PLUGIN_ID]: {
        enabled: true,
        settings: { baseUrl: 'https://stock.example.test?token=never-expose-url-token' },
      },
      [COSMIC_SCIFI_PACK_PLUGIN_ID]: {
        enabled: false,
        settings: { apiKey: 'never-expose-pack-secret' },
      },
    },
    fetchImpl,
  );
  for (const id of [OPENAI_IMAGE_GEN_PLUGIN_ID, PEXELS_MEDIA_PLUGIN_ID])
    expect(host.summaries().find((entry) => entry.id === id)).toMatchObject({
      enabled: true,
      configured: false,
      hasSecret: false,
      tools: [],
    });
  await expect(host.generateMedia(OPENAI_IMAGE_GEN_PLUGIN_ID, '星球', signal)).rejects.toThrow(
    'API 密钥',
  );
  await expect(host.searchMedia(PEXELS_MEDIA_PLUGIN_ID, '星球', signal)).rejects.toThrow(
    'API 密钥',
  );
  await expect(host.fetchMedia(PEXELS_MEDIA_PLUGIN_ID, 'image:61', signal)).rejects.toThrow(
    'API 密钥',
  );
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(JSON.stringify(host.summaries())).not.toContain('never-expose');
  expect(host.summaries().find((entry) => entry.id === COSMIC_SCIFI_PACK_PLUGIN_ID)).toMatchObject({
    kind: 'scene_pack',
    enabled: true,
    configured: true,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  });
  expect(() => host.mergeSettings(COSMIC_SCIFI_PACK_PLUGIN_ID, false, {})).toThrow('只读');
});

it('在线请求保留取消信号，失败响应正文不会带出凭据', async () => {
  const apiKey = 'synthetic-sensitive-value';
  const controller = new AbortController();
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(apiKey, { status: 401 }))
    .mockImplementationOnce(async (_url, init) => {
      expect(init?.signal).toBe(controller.signal);
      controller.abort(new Error('已取消'));
      return Response.json({});
    });
  const host = new PluginHost(
    {
      [OPENAI_IMAGE_GEN_PLUGIN_ID]: { enabled: true, settings: { apiKey } },
      [PEXELS_MEDIA_PLUGIN_ID]: { enabled: true, settings: { apiKey } },
    },
    fetchImpl,
  );
  await expect(
    host.generateMedia(OPENAI_IMAGE_GEN_PLUGIN_ID, '星球', controller.signal),
  ).rejects.toThrow(/^图片生成失败 \(401\)$/);
  await expect(host.searchMedia(PEXELS_MEDIA_PLUGIN_ID, '星球', controller.signal)).rejects.toThrow(
    '已取消',
  );
  await expect(
    host.generateMedia(OPENAI_IMAGE_GEN_PLUGIN_ID, '星球', controller.signal),
  ).rejects.toThrow('已取消');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('在线插件经工作台配置入口保存密钥，更新公开参数时保留原密钥', async () => {
  const config = new AppConfigStore(join(tempDir(), 'cfg'));
  const host = new WorkbenchHostController({ config, pluginFetch: vi.fn<typeof fetch>() });
  try {
    for (const pluginId of [OPENAI_IMAGE_GEN_PLUGIN_ID, PEXELS_MEDIA_PLUGIN_ID]) {
      const apiKey = 'synthetic-key-for-' + pluginId;
      await host.dispatch({
        type: 'configure_plugin',
        pluginId,
        enabled: true,
        settings: { apiKey },
      });
      await host.dispatch({
        type: 'configure_plugin',
        pluginId,
        enabled: true,
        settings: { apiKey: '', baseUrl: 'https://custom.example.test' },
      });
      expect(config.read().plugins[pluginId]?.settings).toMatchObject({
        apiKey,
        baseUrl: 'https://custom.example.test',
      });
      expect(JSON.stringify(host.getSnapshot())).not.toContain(apiKey);
    }
  } finally {
    await host.close();
  }
});

it('经桌面请求 configure_plugin 持久化 ASR 语音插件配置，密钥留空保留原值且仅驱动对齐不劫持配音', async () => {
  const root = tempDir();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const wavBytes = tone();
  const pluginFetch = vi.fn<typeof fetch>(async (input) => {
    if (String(input).endsWith('/audio/transcriptions')) {
      return Response.json({ words: [{ word: '你好', start: 0, end: 0.4 }] });
    }
    return new Response(Buffer.from(wavBytes), { status: 200 });
  });
  const mcpSynthesizer = vi.fn(async () => ({ wav: wavBytes }));

  const host = new WorkbenchHostController({
    config,
    pluginFetch,
    speechGateway: { mcpSynthesizer },
  });
  try {
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: OPENAI_SPEECH_PLUGIN_ID,
      enabled: true,
      settings: {
        baseUrl: 'https://tts.local.test/v1',
        apiKey: 'sk-keep-me',
        asrModel: 'whisper-1',
      },
    });
    expect(JSON.stringify(host.getSnapshot())).not.toContain('sk-keep-me');
    expect(config.read().plugins[OPENAI_SPEECH_PLUGIN_ID]?.settings.apiKey).toBe('sk-keep-me');

    // 更新转写模型时 apiKey 留空，原有密钥必须保留。
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: OPENAI_SPEECH_PLUGIN_ID,
      enabled: true,
      settings: { asrModel: 'whisper-large', apiKey: '' },
    });
    expect(config.read().plugins[OPENAI_SPEECH_PLUGIN_ID]?.settings).toMatchObject({
      apiKey: 'sk-keep-me',
      asrModel: 'whisper-large',
    });

    await host.dispatch({ type: 'create_work', title: '配音插件测试', directory: workDir });
    applyFixture(host, {
      type: 'add_clip',
      trackId: 'voice',
      clip: voiceClip('v1', '你好。'),
    });
    // 转写插件不能代替配音配置，也不能接收到待合成的文本。
    await expect(
      acceptEdit(host, 'propose_narration', { mode: 'synthesize', clipIds: ['v1'] }),
    ).rejects.toThrow('尚未配置配音服务');
    expect(mcpSynthesizer).not.toHaveBeenCalled();
    expect(pluginFetch).not.toHaveBeenCalled();
    await host.dispatch({
      type: 'save_speech_profile',
      profile: {
        id: 'local',
        name: '本地配音',
        driver: 'mcp_speech',
        extra: { command: 'fixture' },
      },
    });
    await acceptEdit(host, 'propose_narration', { mode: 'synthesize', clipIds: ['v1'] });
    expect(mcpSynthesizer).toHaveBeenCalledTimes(1);
    expect(pluginFetch).not.toHaveBeenCalled();

    // 而口播词级对齐仍由 openai_speech 插件正常驱动。
    await host.dispatch({
      type: 'save_recorded_voice',
      clipId: 'v1',
      startTick: 0,
      wavBase64: wavBytes.toString('base64'),
      autoAlign: true,
    });
    expect(pluginFetch).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});

it('本地 stdio MCP 语音配置档完成握手、复用长驻进程并驱动 导演配音 生成配音', async () => {
  const root = tempDir();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const wavBase64 = Buffer.from(tone()).toString('base64');
  const callLog = join(root, 'mcp-calls.log');
  const fakeMcpScript = join(root, 'fake-tts-mcp.mjs');
  writeFileSync(
    fakeMcpScript,
    `import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const wav = Buffer.from(${JSON.stringify(wavBase64)}, 'base64');
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-tts', version: '1.0.0' } } }) + '\\n');
    return;
  }
  if (msg.method === 'tools/call') {
    const args = msg.params.arguments;
    appendFileSync(${JSON.stringify(callLog)}, process.pid + ':' + msg.params.name + ':' + (args.voice ?? '') + ':' + args.text + '\\n');
    writeFileSync(args.output_path, wav);
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        structuredContent: {
          audio_path: args.output_path,
          duration_seconds: 0.5,
          sentences: [{ text: args.text, start: 0, end: 0.5 }],
        },
        content: [{ type: 'text', text: JSON.stringify({ audio_path: args.output_path }) }],
      },
    }) + '\\n');
  }
});
`,
    'utf8',
  );

  const host = new WorkbenchHostController({ config });
  try {
    await expect(
      host.dispatch({
        type: 'configure_plugin',
        pluginId: MCP_SPEECH_PLUGIN_ID,
        enabled: true,
        settings: { command: process.execPath },
      }),
    ).rejects.toThrow('配音');

    await host.dispatch({
      type: 'save_speech_profile',
      profile: {
        id: 'local-mcp',
        name: '本地克隆语音',
        driver: 'mcp_speech',
        enabled: true,
        voice: 'clone-voice',
        language: 'Chinese',
        extra: {
          command: process.execPath,
          args: JSON.stringify(fakeMcpScript),
          toolName: 'generate_voiceover',
          processing: 'clarity',
          seed: 42,
        },
      },
    });
    const summary = host.getSnapshot().speechProfiles.find((p) => p.id === 'local-mcp');
    expect(summary).toMatchObject({
      driver: 'mcp_speech',
      enabled: true,
      configured: true,
      voice: 'clone-voice',
      language: 'Chinese',
      supportsTimestamps: true,
    });

    await host.dispatch({ type: 'create_work', title: 'MCP 配音测试', directory: workDir });
    applyFixture(host, {
      type: 'add_clip',
      trackId: 'voice',
      clip: voiceClip('v1', '第一句。第二句。'),
    });
    await acceptEdit(host, 'propose_narration', { mode: 'synthesize', clipIds: ['v1'] });

    const { readFileSync } = await import('node:fs');
    const lines = readFileSync(callLog, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    const pids = new Set(lines.map((l) => l.split(':')[0]));
    // 两句必须复用同一个长驻 MCP 子进程，避免重复冷加载大模型。
    expect(pids.size).toBe(1);
    expect(lines[0]).toContain(':generate_voiceover:clone-voice:第一句。');
    expect(lines[1]).toContain(':generate_voiceover:clone-voice:第二句。');
  } finally {
    await host.close();
  }
});

it.each([
  ['https://other.example.test/v1', false],
  ['https://speech.example.test:8080/v1', false],
  ['http://speech.example.test/v1', false],
  ['', false],
  ['https://SPEECH.example.test:443/v2/', true],
] as const)('识别服务改为 %s，留空密钥仅可在同源沿用 %s', async (baseUrl, keep) => {
  const config = new AppConfigStore(join(tempDir(), 'cfg'));
  const host = new WorkbenchHostController({ config });
  const configure = (url: string, apiKey: string) =>
    host.dispatch({
      type: 'configure_plugin',
      pluginId: OPENAI_SPEECH_PLUGIN_ID,
      enabled: true,
      settings: { baseUrl: url, apiKey },
    });
  try {
    await configure('https://speech.example.test/v1', 'synthetic-original');
    await configure(baseUrl, ' ');
    expect(config.read().plugins[OPENAI_SPEECH_PLUGIN_ID]?.settings.apiKey).toBe(
      keep ? 'synthetic-original' : undefined,
    );
    expect(
      host.getSnapshot().plugins.find((p) => p.id === OPENAI_SPEECH_PLUGIN_ID)?.hasSecret,
    ).toBe(keep);
    await configure('https://new.example.test', 'synthetic-replacement');
    expect(config.read().plugins[OPENAI_SPEECH_PLUGIN_ID]?.settings.apiKey).toBe(
      'synthetic-replacement',
    );
  } finally {
    await host.close();
  }
});
