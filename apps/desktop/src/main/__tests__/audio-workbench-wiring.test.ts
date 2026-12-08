import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  ClipSchema,
  VideoToolSchemas,
  type SpeechProfile,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { AppConfigStore } from '../config-store.js';
import { OPENAI_SPEECH_PLUGIN_ID } from '../plugin-host.js';
import { pcm16ToWav } from '../speech-gateway.js';
import { narrationPcm } from '../wav.js';
import { WorkbenchHostController } from '../workbench-controller.js';

const profile = (id = 'speech-a'): SpeechProfile => ({
  id,
  name: id,
  enabled: true,
  driver: 'openai_compat',
  voice: id,
  baseUrl: 'https://speech.example.test/v1',
  apiKey: 'test-key-' + id,
});

const wav = (seconds: number, fill = 15) => pcm16ToWav(Buffer.alloc(seconds * 16_000, fill), 8000);

async function withHost(
  run: (
    host: WorkbenchHostController,
    directory: string,
    config: AppConfigStore,
    root: string,
  ) => Promise<void>,
  options: ConstructorParameters<typeof WorkbenchHostController>[0] = {},
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-audio-wiring-')));
  const config = new AppConfigStore(join(root, 'config'));
  const host = new WorkbenchHostController({ ...options, config });
  try {
    await run(host, join(root, 'work'), config, root);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function opened(snapshot: WorkbenchSnapshot) {
  if (snapshot.view.status === 'empty') throw new Error('缺少作品');
  return snapshot.view;
}

function cards(host: WorkbenchHostController) {
  return host
    .getSnapshot()
    .session.messages.flatMap(({ items }) =>
      items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
    );
}

async function addVoice(
  host: WorkbenchHostController,
  id: string,
  startTick: number,
  endTick: number,
) {
  await host.dispatch({
    type: 'command',
    command: {
      type: 'add_clip',
      trackId: 'voice',
      clip: ClipSchema.parse({
        id,
        title: id,
        range: { startTick, endTick },
        activeTakeId: 'original',
        takes: [
          { id: 'original', label: '初稿', payload: { kind: 'narration', text: id, words: [] } },
        ],
      }),
    },
  });
}

function voice(host: WorkbenchHostController, id: string) {
  const clip = opened(host.getSnapshot())
    .work.tracks.find(({ kind }) => kind === 'voice')
    ?.clips.find((item) => item.id === id);
  if (!clip) throw new Error('缺少旁白 ' + id);
  return clip;
}

function fakeSpeech() {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    return new Response(Uint8Array.from(wav(2, body.includes('speech-b') ? 16 : 15)));
  });
}

it('语音配置的落盘、逐项保留和替换凭据、选默认、删除与脱敏广播', async () => {
  await withHost(async (host, _directory, config) => {
    const snapshots: WorkbenchSnapshot[] = [];
    host.subscribe((snapshot) => snapshots.push(snapshot));
    const first = {
      ...profile(),
      accessToken: 'test-access-token',
      headers: { Authorization: 'Bearer header-secret', 'X-Secret': 'other-header-secret' },
      baseUrl: 'https://username:password@speech.example.test/v1?token=url-secret',
      bodyTemplate: '{"input":"{{text}}","apiKey":"body-secret"}',
      extra: { auth: { token: 'extra-secret', endpoint: 'kept' } },
    };
    await host.dispatch({ type: 'save_speech_profile', profile: first });
    expect(host.getSnapshot().activeSpeechProfileId).toBe(first.id);
    expect(config.read().speechProfiles).toEqual([first]);
    await host.dispatch({
      type: 'save_speech_profile',
      profile: { ...profile(), name: '新名称', apiKey: ' ' },
      preserveSecret: true,
    });
    expect(config.read().speechProfiles[0]).toMatchObject({
      apiKey: first.apiKey,
      accessToken: first.accessToken,
      headers: first.headers,
      bodyTemplate: first.bodyTemplate,
      extra: first.extra,
    });
    await host.dispatch({
      type: 'save_speech_profile',
      preserveSecret: true,
      profile: {
        ...profile(),
        apiKey: 'replaced-secret',
        accessToken: ' ',
        headers: { authorization: 'Bearer replaced-header', 'x-secret': ' ' },
        bodyTemplate: '{"input":"{{voice}}","apiKey":""}',
        extra: { auth: { token: ' ', endpoint: 'changed' } },
      },
    });
    expect(config.read().speechProfiles[0]).toMatchObject({
      apiKey: 'replaced-secret',
      accessToken: first.accessToken,
      headers: { authorization: 'Bearer replaced-header', 'X-Secret': 'other-header-secret' },
      bodyTemplate: '{"input":"{{voice}}","apiKey":"body-secret"}',
      extra: { auth: { token: 'extra-secret', endpoint: 'changed' } },
    });
    expect(snapshots[0]?.speechProfiles[0]?.baseUrl).toBe('https://speech.example.test/v1');
    const serialized = JSON.stringify(snapshots);
    for (const secret of [
      first.apiKey,
      first.accessToken,
      'header-secret',
      'other-header-secret',
      'body-secret',
      'extra-secret',
      'replaced-secret',
      'replaced-header',
      'url-secret',
    ])
      expect(serialized).not.toContain(secret);
    expect(snapshots.at(-1)?.speechProfiles[0]).toMatchObject({
      hasSecret: true,
      configured: true,
    });
    await host.dispatch({ type: 'set_active_speech_profile', profileId: null });
    await host.dispatch({ type: 'save_speech_profile', profile: profile('speech-b') });
    expect(host.getSnapshot().activeSpeechProfileId).toBeNull();
    await expect(
      host.dispatch({ type: 'set_active_speech_profile', profileId: 'missing' }),
    ).rejects.toThrow('找不到');
    await host.dispatch({ type: 'set_active_speech_profile', profileId: 'speech-b' });
    expect(config.read().activeSpeechProfileId).toBe('speech-b');
    await host.dispatch({ type: 'delete_speech_profile', profileId: 'speech-b' });
    expect(host.getSnapshot().activeSpeechProfileId).toBeNull();
    expect(config.read().speechProfiles.map(({ id }) => id)).toEqual([first.id]);
  });
});

it.each([
  ['ripple', 150_000],
  ['compress_gaps', 120_000],
] as const)(
  '配音按配置档和倍速合成，%s 排时与候选一次撤销',
  async (retimeStrategy, expectedStart) => {
    const fetch = fakeSpeech();
    await withHost(
      async (host, directory) => {
        await host.dispatch({ type: 'create_work', directory, title: '配音排时' });
        await host.dispatch({ type: 'save_speech_profile', profile: profile() });
        await host.dispatch({
          type: 'save_speech_profile',
          profile: { ...profile('speech-b'), speed: 1.25 },
        });
        await addVoice(host, '首句旁白', 0, 60_000);
        await addVoice(host, '下一句', 90_000, 150_000);
        const before = opened(host.getSnapshot()).work;
        const undoCount = host.getSnapshot().undoCount;
        await host.dispatch({
          type: 'generate_tts',
          clipId: '首句旁白',
          profileId: 'speech-b',
          speed: 1.5,
          keepPreviousTake: true,
          retimeStrategy,
        });
        expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
          voice: 'speech-b',
          speed: 1.5,
        });
        expect(voice(host, '首句旁白')).toMatchObject({ range: { endTick: 120_000 } });
        expect(voice(host, '首句旁白').takes).toHaveLength(2);
        expect(voice(host, '首句旁白').activeTakeId).not.toBe('original');
        expect(voice(host, '下一句').range.startTick).toBe(expectedStart);
        expect(host.getSnapshot().undoCount).toBe(undoCount + 1);
        await host.dispatch({ type: 'undo' });
        expect(opened(host.getSnapshot()).work).toEqual(before);

        await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: '下一句' } });
        const manifest = join(directory, 'linetest.json');
        const locked = readFileSync(manifest, 'utf8');
        await expect(
          host.dispatch({ type: 'generate_tts', clipId: '首句旁白', retimeStrategy }),
        ).rejects.toThrow(/定稿锁.*下一句/u);
        expect(readFileSync(manifest, 'utf8')).toBe(locked);
        expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
          voice: 'speech-a',
          speed: 1,
        });
        await expect(
          host.dispatch({ type: 'generate_tts', clipId: '首句旁白', profileId: 'missing' }),
        ).rejects.toThrow('找不到');
        await host.dispatch({
          type: 'save_speech_profile',
          profile: { ...profile('speech-b'), enabled: false },
        });
        await expect(
          host.dispatch({ type: 'generate_tts', clipId: '首句旁白', profileId: 'speech-b' }),
        ).rejects.toThrow('已停用');
        expect(fetch).toHaveBeenCalledTimes(2);
      },
      { speechGateway: { fetch } },
    );
  },
);

it('ACP 配音通过已鉴权的工具桥生成可试听待审卡，保留原清单直到接受', async () => {
  const fetch = fakeSpeech();
  await withHost(
    async (host, directory, _config, root) => {
      const script = join(root, 'audio-agent.mjs');
      const connection = join(root, 'connection.json');
      writeFileSync(
        script,
        `
import { writeFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
const app = agent()
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  .onRequest('session/new', ({ params }) => {
    writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(params.mcpServers[0].env.map(({ name, value }) => [name, value]))));
    return { sessionId: 'test-audio-agent' };
  });
await app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))).closed;
`,
      );
      await host.dispatch({
        type: 'set_preferred_agent',
        preferredAgent: { id: 'audio-test', command: process.execPath, args: [script, connection] },
      });
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
      await host.dispatch({ type: 'create_work', directory, title: '待审配音' });
      await vi.waitFor(() => expect(host.getSnapshot().session.connection.status).toBe('ready'), {
        timeout: 8_000,
      });
      await host.dispatch({ type: 'save_speech_profile', profile: profile() });
      await host.dispatch({ type: 'save_speech_profile', profile: profile('speech-b') });
      await addVoice(host, '第一句', 0, 60_000);
      await addVoice(host, '第二句', 90_000, 150_000);
      const manifest = join(directory, 'linetest.json');
      const before = readFileSync(manifest, 'utf8');
      const env = JSON.parse(readFileSync(connection, 'utf8')) as Record<string, string>;
      const address = env.LINETEST_SOCKET;
      if (!address || !env.LINETEST_TOKEN) throw new Error('缺少合成工具桥');
      const socket = createConnection(address);
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      const send = (message: object) => socket.write(JSON.stringify(message) + '\n');
      async function read() {
        const event = await lines.next();
        if (event.done) throw new Error('工具桥提前关闭');
        return JSON.parse(event.value) as { ready?: boolean; error?: string; output?: unknown };
      }
      try {
        send({ token: env.LINETEST_TOKEN });
        expect((await read()).ready).toBe(true);
        send({
          id: 'narrate',
          name: 'synthesize_narration',
          input: { clipId: '第一句', profileId: 'speech-b', speed: 1.6, retimeStrategy: 'ripple' },
        });
        const result = await read();
        expect(result.error).toBeUndefined();
        const { card, audioAssetId } = VideoToolSchemas.synthesize_narration.output.parse(
          result.output,
        );
        if (!audioAssetId) throw new Error('待审配音缺少素材标识');
        expect(card.status).toBe('pending');
        expect(card.commands).toContainEqual({
          type: 'move_clip',
          clipId: '第二句',
          trackId: 'voice',
          startTick: 150_000,
        });
        expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
          voice: 'speech-b',
          speed: 1.6,
        });
        expect(readFileSync(manifest, 'utf8')).toBe(before);
        await expect(host.readAsset(audioAssetId)).rejects.toThrow('素材未登记');
        send({
          id: 'reuse',
          name: 'propose_narration',
          input: {
            clipId: '第一句',
            summary: '复用待审音频',
            takeId: 'reuse',
            label: '复用',
            narration: { kind: 'narration', text: '复用', words: [], assetId: audioAssetId },
          },
        });
        expect((await read()).error).toContain('请先审阅');
        expect(readFileSync(manifest, 'utf8')).toBe(before);

        await host.dispatch({ type: 'close_work' });
        await host.dispatch({ type: 'open_work', directory });
        await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
        expect(
          narrationPcm(Buffer.from((await host.readAsset(audioAssetId)).bytes)).durationTicks,
        ).toBe(120_000);
        expect(voice(host, '第二句').range.startTick).toBe(150_000);
        expect(readFileSync(manifest, 'utf8')).toBe(before);
        await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'accept' });
        expect(opened(host.getSnapshot()).work.assets).toMatchObject([
          { id: audioAssetId, licenseStatus: 'owned' },
        ]);
        expect(readFileSync(manifest, 'utf8')).not.toBe(before);
        await host.dispatch({ type: 'undo' });
        expect(opened(host.getSnapshot()).work.assets).toEqual([]);
        expect(voice(host, '第二句').range.startTick).toBe(90_000);
      } finally {
        socket.destroy();
      }
    },
    { autoConnectAgent: true, speechGateway: { fetch } },
  );
}, 20_000);

it('BGM 自动建音轨、使用已解析片尾、去重归档并一键撤销', async () => {
  await withHost(async (host, directory) => {
    await host.dispatch({ type: 'create_work', directory, title: '底乐' });
    await addVoice(host, '片尾', 1_700_000, 1_800_000);
    await host.dispatch({ type: 'command', command: { type: 'remove_track', trackId: 'audio' } });
    const before = opened(host.getSnapshot()).work;
    await host.dispatch({ type: 'insert_bgm_preset', presetId: 'minimal_focus' });
    const work = opened(host.getSnapshot()).work;
    const track = work.tracks.find(({ kind }) => kind === 'audio');
    const asset = work.assets[0];
    if (!track || !asset) throw new Error('未登记底乐');
    expect(asset).toMatchObject({
      location: { path: /^assets\/bgm-minimal_focus-[a-f0-9]{12}\.wav$/u },
      licenseStatus: 'owned',
    });
    expect(narrationPcm(readFileSync(join(directory, asset.location.path)))).toMatchObject({
      channels: 2,
      durationTicks: 960_000,
    });
    expect(track.clips[0]).toMatchObject({
      range: { startTick: 0, endTick: 1_800_000 },
      takes: [
        {
          payload: {
            assetId: asset.id,
            playback: { mode: 'play', speed: 1, reverse: false, loop: true },
          },
        },
      ],
    });
    await host.dispatch({
      type: 'insert_bgm_preset',
      presetId: 'minimal_focus',
      trackId: track.id,
      loopToEnd: false,
    });
    const again = opened(host.getSnapshot()).work;
    expect(again.assets).toEqual([asset]);
    expect(again.tracks.find(({ id }) => id === track.id)?.clips[1]).toMatchObject({
      range: { startTick: 0, endTick: 960_000 },
      takes: [{ payload: { playback: { loop: false } } }],
    });
    expect(
      readdirSync(join(directory, 'assets')).filter((path) => path.endsWith('.wav')),
    ).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(work);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(before);
    await host.dispatch({ type: 'redo' });
    expect(opened(host.getSnapshot()).work).toEqual(work);
    const filePath = join(directory, asset.location.path);
    const manifest = join(directory, 'linetest.json');
    const state = readFileSync(manifest, 'utf8');
    writeFileSync(filePath, 'synthetic conflicting bytes');
    await expect(
      host.dispatch({ type: 'insert_bgm_preset', presetId: 'minimal_focus' }),
    ).rejects.toThrow('归档路径');
    expect(readFileSync(filePath, 'utf8')).toBe('synthetic conflicting bytes');
    expect(readFileSync(manifest, 'utf8')).toBe(state);
  });
});

it('自录口播支持新建及绑定候选，原件按指纹复用，拒绝损坏的输入', async () => {
  await withHost(async (host, directory) => {
    const wavBase64 = Buffer.from(wav(1)).toString('base64');
    await expect(
      host.dispatch({ type: 'save_recorded_voice', startTick: 0, wavBase64 }),
    ).rejects.toThrow('请先打开作品');
    await host.dispatch({ type: 'create_work', directory, title: '口播' });
    await host.dispatch({ type: 'command', command: { type: 'remove_track', trackId: 'voice' } });
    await host.dispatch({
      type: 'save_recorded_voice',
      startTick: 30_000,
      wavBase64,
      text: ' 录音文本 ',
      autoAlign: true,
    });
    const work = opened(host.getSnapshot()).work;
    const track = work.tracks.find(({ kind }) => kind === 'voice');
    const asset = work.assets[0];
    const clip = track?.clips[0];
    if (!asset || !track || !clip) throw new Error('缺少归档录音');
    expect(asset).toMatchObject({
      licenseStatus: 'owned',
      location: { path: /^assets\/voice-rec-[a-f0-9]{12}\.wav$/u },
    });
    expect(clip).toMatchObject({
      title: '录音文本',
      range: { startTick: 30_000, endTick: 90_000 },
      takes: [{ payload: { text: '录音文本', assetId: asset.id, words: [] } }],
    });
    await host.dispatch({
      type: 'command',
      command: {
        type: 'trim_clip',
        clipId: clip.id,
        range: { startTick: 30_000, endTick: 100_000 },
      },
    });
    await host.dispatch({
      type: 'save_recorded_voice',
      clipId: clip.id,
      startTick: 0,
      wavBase64,
      autoAlign: true,
    });
    expect(opened(host.getSnapshot()).work.assets).toEqual([asset]);
    expect(voice(host, clip.id).takes).toHaveLength(2);
    expect(voice(host, clip.id).range).toEqual(clip.range);
    expect(cards(host)).toEqual([]);

    const manifest = join(directory, 'linetest.json');
    const before = readFileSync(manifest, 'utf8');
    for (const input of ['AA,=', Buffer.from('invalid wave').toString('base64')]) {
      await expect(
        host.dispatch({ type: 'save_recorded_voice', startTick: 0, wavBase64: input }),
      ).rejects.toThrow(/Base64|WAV/u);
    }
    await expect(
      host.dispatch({
        type: 'save_recorded_voice',
        startTick: 0,
        wavBase64: 'A'.repeat(4 * Math.ceil((50 * 1024 * 1024) / 3)),
      }),
    ).rejects.toThrow('50 MiB');
    expect(readFileSync(manifest, 'utf8')).toBe(before);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
    await expect(
      host.dispatch({ type: 'save_recorded_voice', clipId: clip.id, startTick: 0, wavBase64 }),
    ).rejects.toThrow('已定稿');
  });
});

it('已配置 ASR 时保存录音后生成转写和静音粗剪待审卡', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      words: [
        { word: '第一句', start: 0.1, end: 0.5 },
        { word: '第二句', start: 1.7, end: 2 },
      ],
    }),
  );
  await withHost(
    async (host, directory) => {
      await host.dispatch({ type: 'create_work', directory, title: '自动口播对齐' });
      await host.dispatch({
        type: 'configure_plugin',
        pluginId: OPENAI_SPEECH_PLUGIN_ID,
        enabled: true,
        settings: { baseUrl: 'https://speech.example.test/v1', apiKey: 'synthetic-asr-key' },
      });
      const bytes = Buffer.from(wav(3));
      narrationPcm(bytes).samples.fill(0, 16_000 * 0.65, 16_000 * 1.65);
      await host.dispatch({
        type: 'save_recorded_voice',
        startTick: 0,
        wavBase64: bytes.toString('base64'),
        autoAlign: true,
      });
      expect(String(fetch.mock.calls[0]?.[0])).toContain('/audio/transcriptions');
      expect(cards(host).map(({ summary, status }) => [summary, status])).toEqual([
        ['对齐口播转写', 'pending'],
        ['去除口播长静音', 'pending'],
      ]);
      const work = opened(host.getSnapshot()).work;
      expect(work.tracks.find(({ kind }) => kind === 'voice')?.clips[0]?.takes).toMatchObject([
        { payload: { text: '自录口播', words: [] } },
      ]);
    },
    { pluginFetch: fetch },
  );
});

it('配置档与内置音频可以脱离作品试听，返回 WAV 且不暴露凭据', async () => {
  const fetch = fakeSpeech();
  await withHost(
    async (host, _directory, config) => {
      await host.dispatch({ type: 'save_speech_profile', profile: profile() });
      const before = readFileSync(config.path, 'utf8');
      const speech = await host.previewSpeechProfile('speech-a', ' ');
      expect(speech.mimeType).toBe('audio/wav');
      expect(narrationPcm(Buffer.from(speech.bytes)).durationTicks).toBe(120_000);
      expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
        input: '你好，这是 Linetest 语音配置试听效果。',
      });
      await host.previewSpeechProfile('speech-a', '配'.repeat(210));
      expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
        input: '配'.repeat(200),
      });
      expect(JSON.stringify(speech)).not.toContain('test-key-speech-a');
      await expect(host.previewSpeechProfile('missing')).rejects.toThrow('找不到');
      await expect(host.previewSpeechProfile('speech-a', 123)).rejects.toThrow('文本');
      fetch.mockRejectedValueOnce(new Error('provider echoed test-key-speech-a'));
      await expect(host.previewSpeechProfile('speech-a')).rejects.toThrow(/^语音合成失败/u);
      expect(narrationPcm(Buffer.from(host.previewAudioPreset('sfx', 'pop').bytes)).channels).toBe(
        1,
      );
      const preview = host.previewAudioPreset('bgm', 'cosmic_pad');
      expect(narrationPcm(Buffer.from(preview.bytes))).toMatchObject({
        channels: 2,
        durationTicks: 960_000,
      });
      preview.bytes[0] = 0;
      expect(host.previewAudioPreset('bgm', 'cosmic_pad').bytes[0]).toBe(82);
      expect(() => host.previewAudioPreset('sfx', 'cosmic_pad')).toThrow();
      expect(() => host.previewAudioPreset('other', 'pop')).toThrow('类型');
      expect(host.getSnapshot().view.status).toBe('empty');
      expect(readFileSync(config.path, 'utf8')).toBe(before);
    },
    { speechGateway: { fetch } },
  );
});
