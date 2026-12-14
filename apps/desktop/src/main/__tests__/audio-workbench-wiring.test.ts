import { acceptCardRequest, applyFixture, acceptEdit, callDirector } from './media-fixtures.js';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  SingleNarration,
  ClipSchema,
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
  applyFixture(host, {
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
      baseUrl: 'https://speech.example.test/private-path/v1?token=url-secret',
      bodyTemplate: '{"input":"{{text}}","apiKey":"body-secret"}',
      extra: { auth: { token: 'extra-secret', endpoint: 'kept' } },
    };
    await host.dispatch({ type: 'save_speech_profile', profile: first });
    expect(host.getSnapshot().activeSpeechProfileId).toBe(first.id);
    expect(config.read().speechProfiles).toEqual([first]);
    await host.dispatch({
      type: 'save_speech_profile',
      profile: {
        ...profile(),
        baseUrl: 'https://speech.example.test',
        name: '新名称',
        apiKey: ' ',
      },
      preserveSecret: true,
    });
    expect(config.read().speechProfiles[0]).toMatchObject({
      apiKey: first.apiKey,
      accessToken: first.accessToken,
      headers: first.headers,
      bodyTemplate: first.bodyTemplate,
      extra: first.extra,
      baseUrl: first.baseUrl,
    });
    await host.dispatch({
      type: 'save_speech_profile',
      preserveSecret: true,
      profile: {
        ...profile(),
        baseUrl: 'https://speech.example.test',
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
      headers: { authorization: 'Bearer replaced-header' },
      bodyTemplate: '{"input":"{{voice}}","apiKey":""}',
      extra: { auth: { token: 'extra-secret', endpoint: 'changed' } },
    });
    expect(snapshots[0]?.speechProfiles[0]?.baseUrl).toBe('https://speech.example.test');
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
      'private-path',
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

it.each(['origin', 'path', 'query', 'region'] as const)(
  '改动 %s 时要求重新提交凭据，并隔离旧地址专用数据',
  async (change) => {
    const fetch = fakeSpeech();
    await withHost(
      async (host, _directory, config) => {
        const first: SpeechProfile = {
          id: 'voice',
          name: '外部配音',
          driver: 'custom_http',
          enabled: true,
          baseUrl: 'https://old.test/private-route?token=old-query',
          apiKey: 'old-key',
          accessToken: 'old-access',
          headers: { Authorization: 'Bearer old-header', 'X-Keep': 'old-keep' },
          bodyTemplate: '{"input":"{{text}}","data":"old-body"}',
          extra: { token: 'old-extra' },
          region: 'eastus',
        };
        await host.dispatch({ type: 'save_speech_profile', profile: first });
        const baseUrls = {
          origin: 'https://new.test/private-route',
          path: 'https://old.test/new-route?token=old-query',
          query: 'https://old.test/private-route?token=new-query',
          region: 'https://old.test',
        };
        const edited = {
          id: first.id,
          name: first.name,
          driver: first.driver,
          enabled: true,
          baseUrl: baseUrls[change],
          region: change === 'region' ? 'westus' : 'eastus',
        };
        const request = { type: 'save_speech_profile', profile: edited, preserveSecret: true };
        await expect(host.dispatch(request)).rejects.toThrow(
          '修改语音服务地址或区域后请重新填写密钥或请求头',
        );
        expect(config.read().speechProfiles).toEqual([first]);
        await host.dispatch({
          ...request,
          profile: {
            ...edited,
            headers: { Authorization: 'Bearer replacement' },
          },
        });
        expect(config.read().speechProfiles).toEqual([
          {
            ...edited,
            baseUrl: change === 'region' ? first.baseUrl : edited.baseUrl,
            headers: { Authorization: 'Bearer replacement' },
          },
        ]);
        await host.previewSpeechProfile(first.id);
        const [url, init] = fetch.mock.calls[0] ?? [];
        expect(String(url)).toBe(change === 'region' ? first.baseUrl : edited.baseUrl);
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer replacement');
        expect(String(init?.body)).not.toContain('old-body');
        await expect(
          host.dispatch({
            ...request,
            profile: { ...edited, driver: 'openai_compat' },
          }),
        ).rejects.toThrow('不能更换服务驱动');
      },
      { speechGateway: { fetch } },
    );
  },
);

it('同一地址下新增普通请求头，保留其他头、凭据和原请求体', async () => {
  await withHost(async (host, _directory, config) => {
    const first = {
      ...profile(),
      driver: 'custom_http' as const,
      headers: { Authorization: 'Bearer keep', 'X-Remove': 'previous' },
      bodyTemplate: '{"input":"{{text}}"}',
    };
    await host.dispatch({ type: 'save_speech_profile', profile: first });
    await host.dispatch({
      type: 'save_speech_profile',
      preserveSecret: true,
      profile: {
        ...profile(),
        driver: first.driver,
        apiKey: ' ',
        headers: { 'x-remove': '', 'X-Add': 'new' },
      },
    });
    expect(config.read().speechProfiles).toEqual([
      {
        ...first,
        headers: { Authorization: 'Bearer keep', 'X-Add': 'new' },
      },
    ]);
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
        await acceptEdit(host, 'propose_narration', {
          mode: 'synthesize',
          clipIds: ['首句旁白'],
          profileId: 'speech-b',
          speed: 1.5,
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
          acceptEdit(host, 'propose_narration', {
            mode: 'synthesize',
            clipIds: ['首句旁白'],
            retimeStrategy,
          }),
        ).rejects.toThrow(/定稿锁.*下一句/u);
        expect(readFileSync(manifest, 'utf8')).toBe(locked);
        expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
          voice: 'speech-a',
          speed: 1,
        });
        await expect(
          acceptEdit(host, 'propose_narration', {
            mode: 'synthesize',
            clipIds: ['首句旁白'],
            profileId: 'missing',
          }),
        ).rejects.toThrow('找不到');
        await host.dispatch({
          type: 'save_speech_profile',
          profile: { ...profile('speech-b'), enabled: false },
        });
        await expect(
          acceptEdit(host, 'propose_narration', {
            mode: 'synthesize',
            clipIds: ['首句旁白'],
            profileId: 'speech-b',
          }),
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
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'approval_required' });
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
          name: 'propose_narration',
          input: {
            mode: 'synthesize',
            clipIds: ['第一句'],
            profileId: 'speech-b',
            speed: 1.6,
            retimeStrategy: 'ripple',
          },
        });
        const result = await read();
        expect(result.error).toBeUndefined();
        const { card, audioAssetId } = SingleNarration.output.parse(result.output);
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
            mode: 'text',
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
        await host.dispatch(acceptCardRequest(host, card.cardId));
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
    applyFixture(host, { type: 'remove_track', trackId: 'audio' });
    const before = opened(host.getSnapshot()).work;
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '铺底乐',
      bgm: { presetId: 'minimal_focus' },
    });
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
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '铺底乐',
      bgm: {
        presetId: 'minimal_focus',
        trackId: track.id,
        loopToEnd: false,
      },
    });
    const again = opened(host.getSnapshot()).work;
    expect(again.assets).toEqual([asset]);
    const second = again.tracks.find(({ kind, id }) => kind === 'audio' && id !== track.id)
      ?.clips[0];
    expect(second?.takes[0]?.payload).not.toHaveProperty('playback.loop', true);
    expect(
      again.tracks.find(({ kind, id }) => kind === 'audio' && id !== track.id)?.clips[0],
    ).toMatchObject({
      range: { startTick: 0, endTick: 960_000 },
      takes: [{ payload: { assetId: asset.id } }],
    });
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((path) =>
        path.endsWith('.wav'),
      ),
    ).toHaveLength(1);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(work);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(before);
    await host.dispatch({ type: 'redo' });
    expect(opened(host.getSnapshot()).work).toEqual(work);
    // 退回未登记状态后模拟归档目标已被占用，验收不能覆盖已有文件。
    await host.dispatch({ type: 'undo' });
    const filePath = join(directory, asset.location.path);
    const manifest = join(directory, 'linetest.json');
    const state = readFileSync(manifest, 'utf8');
    writeFileSync(filePath, 'synthetic conflicting bytes');
    await expect(
      acceptEdit(host, 'propose_auto_edit', {
        kind: 'audio_package',
        summary: '铺底乐',
        bgm: { presetId: 'minimal_focus' },
      }),
    ).rejects.toThrow('正式音频归档已被其他内容占用');
    expect(readFileSync(filePath, 'utf8')).toBe('synthetic conflicting bytes');
    expect(readFileSync(manifest, 'utf8')).toBe(state);
  });
});

it('导演分段换乐、留半秒空白、高潮提增益，混用自带音频与 64 个音效可整卡撤销', async () => {
  await withHost(async (host, directory, _config, root) => {
    await host.dispatch({ type: 'create_work', directory, title: '叙事配乐' });
    await addVoice(host, '解说', 0, 1_800_000);
    const path = join(root, '自带音乐.wav');
    const bytes = wav(2);
    writeFileSync(path, bytes);
    applyFixture(host, {
      type: 'register_asset',
      asset: {
        id: 'own',
        kind: 'audio',
        durationTicks: 120_000,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        licenseStatus: 'licensed',
        location: { kind: 'external', path },
      },
    });
    const before = opened(host.getSnapshot()).work;
    const pulse = { presetId: 'pulse_investigation', trackId: 'audio' };
    const result = await callDirector(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '揭秘前留半秒，高潮提升 4 dB',
      bgmSegments: [
        { ...pulse, startTick: 0, endTick: 300_000, gainDb: 0, fadeOutTicks: 18_000 },
        { ...pulse, startTick: 330_000, endTick: 600_000, gainDb: 4, fadeInTicks: 6_000 },
        { assetId: 'own', startTick: 600_000, endTick: 720_000, loop: false, fadeOutTicks: 3_000 },
        { presetId: 'editorial_groove', startTick: 720_000, endTick: 1_800_000 },
      ],
      sfx: Array.from({ length: 64 }, (_, i) => ({
        sfxId: 'bubble',
        startTick: 330_000 + i * 20_000,
      })),
      audioMix: { duckingEnabled: true, duckingGainDb: -7 },
    });
    if (!('card' in result) || !result.card) throw new Error('缺少配乐卡');
    expect(result.card.status).toBe('pending');
    expect(opened(host.getSnapshot()).work).toEqual(before);
    await host.dispatch(acceptCardRequest(host, result.card.cardId));
    const { work } = opened(host.getSnapshot());
    expect(work.audioMix).toMatchObject({ duckingGainDb: -7 });
    expect(work.assets).toHaveLength(4);
    expect(work.assets).toContainEqual(before.assets[0]);
    const music = work.tracks.find(({ id }) => id === 'audio')?.clips;
    expect(music).toMatchObject([
      {
        range: { startTick: 0, endTick: 300_000 },
        effects: [{ kind: 'gain', gainDb: 0, fadeOutTicks: 18_000 }],
      },
      {
        range: { startTick: 330_000, endTick: 600_000 },
        effects: [
          {
            kind: 'gain',
            gainDb: 4,
            fadeInTicks: 6_000,
            range: { startTick: 0, endTick: 270_000 },
          },
        ],
      },
      {
        range: { startTick: 600_000, endTick: 720_000 },
        takes: [{ payload: { assetId: 'own' } }],
        effects: [{ kind: 'gain', gainDb: 0, fadeOutTicks: 3_000 }],
      },
      {
        range: { startTick: 720_000, endTick: 1_800_000 },
        takes: [{ payload: { playback: { loop: true } } }],
      },
    ]);
    expect(music?.[2]?.takes[0]?.payload).not.toHaveProperty('playback.loop', true);
    const ids = music?.map((clip) => {
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'media') throw new Error('缺少底乐素材');
      return payload.assetId;
    });
    expect(ids?.[0]).toBe(ids?.[1]);
    expect(ids?.[0]).not.toBe(ids?.[3]);
    expect(
      work.tracks.filter((t) => t.kind === 'audio' && t.id !== 'audio').flatMap((t) => t.clips),
    ).toHaveLength(64);
    await host.dispatch({ type: 'undo' });
    expect(opened(host.getSnapshot()).work).toEqual(before);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });
});

it('整片底乐只引用已登记音频，不生成 WAV，拒绝跨作品 ID、图片和非法分段', async () => {
  await withHost(async (host, directory, _config, root) => {
    await host.dispatch({ type: 'create_work', directory, title: '自带配乐' });
    await addVoice(host, '解说', 0, 300_000);
    for (const kind of ['audio', 'image']) {
      const bytes = kind === 'audio' ? wav(1) : Buffer.from('image');
      const path = join(root, kind === 'audio' ? '配乐.wav' : '图.png');
      writeFileSync(path, bytes);
      applyFixture(host, {
        type: 'register_asset',
        asset: {
          id: kind,
          kind,
          ...(kind === 'audio' && { durationTicks: 60_000 }),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          licenseStatus: 'owned',
          location: { kind: 'external', path },
        },
      });
    }
    const before = opened(host.getSnapshot()).work;
    const request = { kind: 'audio_package', summary: '自带配乐' };
    const bgm = { assetId: 'audio' };
    const segment = { ...bgm, startTick: 0, endTick: 120_000 };
    for (const assetId of ['unknown', 'image']) {
      for (const fields of [{ bgm: { assetId } }, { bgmSegments: [{ ...segment, assetId }] }])
        await expect(
          callDirector(host, 'propose_auto_edit', { ...request, ...fields }),
        ).rejects.toThrow('已登记的音频素材');
    }
    await expect(
      callDirector(host, 'propose_auto_edit', { ...request, bgm, bgmSegments: [segment] }),
    ).rejects.toThrow('互斥');
    await expect(
      callDirector(host, 'propose_auto_edit', { ...request, bgmSegments: [segment, segment] }),
    ).rejects.toThrow('重叠');
    expect(cards(host)).toEqual([]);
    await acceptEdit(host, 'propose_auto_edit', {
      ...request,
      bgm: { ...bgm, fadeInTicks: 6_000, fadeOutTicks: 12_000 },
    });
    await acceptEdit(host, 'propose_auto_edit', { ...request, bgm: { ...bgm, loopToEnd: false } });
    const work = opened(host.getSnapshot()).work;
    expect(work.assets).toEqual(before.assets);
    expect(work.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips)).toMatchObject([
      {
        range: { startTick: 0, endTick: 300_000 },
        takes: [{ payload: { assetId: 'audio', playback: { loop: true } } }],
        effects: [{ kind: 'gain', gainDb: 0, fadeInTicks: 6_000, fadeOutTicks: 12_000 }],
      },
      { range: { startTick: 0, endTick: 60_000 }, takes: [{ payload: { assetId: 'audio' } }] },
    ]);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((name) =>
        name.endsWith('.wav'),
      ),
    ).toEqual([]);
  });
});

it('自录口播支持新建及绑定候选，原件按指纹复用，拒绝损坏的输入', async () => {
  await withHost(async (host, directory) => {
    const wavBase64 = Buffer.from(wav(1)).toString('base64');
    await expect(
      host.dispatch({ type: 'save_recorded_voice', startTick: 0, wavBase64 }),
    ).rejects.toThrow('请先打开作品');
    await host.dispatch({ type: 'create_work', directory, title: '口播' });
    applyFixture(host, { type: 'remove_track', trackId: 'voice' });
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
    applyFixture(host, {
      type: 'trim_clip',
      clipId: clip.id,
      range: { startTick: 30_000, endTick: 100_000 },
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
      if ('reason' in speech) throw Error('试听失败');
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
      await expect(host.previewSpeechProfile('speech-a')).resolves.toEqual({ reason: 'network' });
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

it('底乐和录音复用受限的外部登记，短片与已占用音轨保持原样', async () => {
  await withHost(async (host, directory, _config, root) => {
    await host.dispatch({ type: 'create_work', directory, title: '五秒短片' });
    await addVoice(host, '五秒', 0, 300_000);
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '音效',
      sfx: [{ sfxId: 'pop', startTick: 0, trackId: 'audio' }],
    });
    const music = host.previewAudioPreset('bgm', 'minimal_focus').bytes;
    const audio = wav(1);
    for (const [id, bytes] of [
      ['music', music],
      ['recording', audio],
    ] as const) {
      const path = join(root, id + '.wav');
      writeFileSync(path, bytes);
      applyFixture(host, {
        type: 'register_asset',
        asset: {
          id,
          kind: 'audio',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          licenseStatus: 'restricted',
          location: { kind: 'external', path },
        },
      });
    }
    const before = opened(host.getSnapshot()).work;
    await acceptEdit(host, 'propose_auto_edit', {
      kind: 'audio_package',
      summary: '铺底乐',
      bgm: { presetId: 'minimal_focus', trackId: 'audio' },
    });
    await host.dispatch({
      type: 'save_recorded_voice',
      trackId: 'voice',
      startTick: 0,
      wavBase64: Buffer.from(audio).toString('base64'),
    });
    const { work, timeline } = opened(host.getSnapshot());
    expect(work.assets).toEqual(before.assets);
    expect(work.tracks.find(({ id }) => id === 'audio')?.clips).toHaveLength(1);
    expect(work.tracks.find(({ id }) => id === 'voice')?.clips).toHaveLength(1);
    const bgm = work.tracks.find(({ kind, id }) => kind === 'audio' && id !== 'audio');
    expect(bgm?.clips[0]).toMatchObject({
      range: { startTick: 0, endTick: 300_000 },
      takes: [{ payload: { assetId: 'music' } }],
    });
    const recorded = work.tracks.find(({ kind, id }) => kind === 'voice' && id !== 'voice');
    expect(recorded?.clips[0]).toMatchObject({
      range: { startTick: 0, endTick: 60_000 },
      takes: [{ payload: { assetId: 'recording' } }],
    });
    expect(Math.max(...timeline.clips.map(({ range }) => range.endTick))).toBe(300_000);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((path) =>
        /voice-rec-|bgm-/u.test(path),
      ),
    ).toEqual([]);
  });
});

it('绑定长录音会顺延下一句，定稿阻挡时归档与清单均不落盘', async () => {
  await withHost(async (host, directory) => {
    await host.dispatch({ type: 'create_work', directory, title: '补录' });
    await addVoice(host, '开头', 0, 60_000);
    await addVoice(host, '后句', 90_000, 150_000);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: '后句' } });
    const request = {
      type: 'save_recorded_voice',
      clipId: '开头',
      startTick: 0,
      wavBase64: Buffer.from(wav(2)).toString('base64'),
    };
    const before = opened(host.getSnapshot()).work;
    await expect(host.dispatch(request)).rejects.toThrow(/定稿锁.*后句/u);
    expect(opened(host.getSnapshot()).work).toEqual(before);
    expect(
      readdirSync(join(directory, 'assets'), { recursive: true, encoding: 'utf8' }).filter((path) =>
        path.endsWith('.wav'),
      ),
    ).toEqual([]);
    await host.dispatch({ type: 'command', command: { type: 'unlock_clip', clipId: '后句' } });
    await host.dispatch(request);
    expect(voice(host, '开头').range.endTick).toBe(120_000);
    expect(voice(host, '后句').range.startTick).toBe(150_000);
  });
});

it('自录口播只归档标准 PCM，合法附加块及尾部数据被剥离，损坏块拒绝归档', async () => {
  await withHost(async (host, directory) => {
    await host.dispatch({ type: 'create_work', directory, title: '清理录音' });
    const clean = Buffer.from(wav(1));
    const damaged = Buffer.concat([clean, Buffer.from('JUNK\x07\0\0\0x')]);
    const extra = Buffer.concat([clean, Buffer.from('JUNK\x02\0\0\0ok'), Buffer.from('outside')]);
    damaged.writeUInt32LE(damaged.length - 8, 4);
    extra.writeUInt32LE(clean.length + 10 - 8, 4);
    const save = (value: Buffer) =>
      host.dispatch({
        type: 'save_recorded_voice',
        startTick: 0,
        wavBase64: value.toString('base64'),
      });
    await expect(save(damaged)).rejects.toThrow('数据块不完整');
    expect(opened(host.getSnapshot()).work.assets).toEqual([]);
    await save(extra);
    const [asset] = opened(host.getSnapshot()).work.assets;
    if (!asset) throw new Error('缺少录音归档');
    expect(readFileSync(join(directory, asset.location.path))).toEqual(clean);
  });
});

it('切换作品取消正在等待 HTTP 响应的配音，旧作品不会写入缓存或清单', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Promise(() => {}));
  await withHost(
    async (host, directory, _config, root) => {
      await host.dispatch({ type: 'create_work', directory, title: '旧作品' });
      await host.dispatch({ type: 'save_speech_profile', profile: profile() });
      await addVoice(host, '首句', 0, 60_000);
      const manifest = join(directory, 'linetest.json');
      const before = readFileSync(manifest, 'utf8');
      const generation = acceptEdit(host, 'propose_narration', {
        mode: 'synthesize',
        clipIds: ['首句'],
      });
      const cancelled = expect(generation).rejects.toThrow('已取消');
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      const signal = fetch.mock.calls[0]?.[1]?.signal;
      await host.dispatch({ type: 'create_work', directory: join(root, 'next'), title: '新作品' });
      await cancelled;
      expect(signal?.aborted).toBe(true);
      expect(opened(host.getSnapshot()).work.metadata.title).toBe('新作品');
      expect(readFileSync(manifest, 'utf8')).toBe(before);
      expect(readdirSync(join(directory, '.linetest', 'tts-cache'))).toEqual([]);
    },
    { speechGateway: { fetch } },
  );
});

it('开始新试听与停止当前试听都会中止对应在途请求', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Promise(() => {}));
  await withHost(
    async (host) => {
      for (const id of ['a', 'b'])
        await host.dispatch({ type: 'save_speech_profile', profile: profile(id) });
      const first = expect(host.previewSpeechProfile('a')).rejects.toThrow('已取消');
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      const firstSignal = fetch.mock.calls[0]?.[1]?.signal;
      const second = expect(host.previewSpeechProfile('b')).rejects.toThrow('已取消');
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      const secondSignal = fetch.mock.calls[1]?.[1]?.signal;
      await first;
      expect(firstSignal?.aborted).toBe(true);
      await expect(host.previewSpeechProfile('a', '\0')).rejects.toThrow('已停止试听');
      expect(secondSignal?.aborted).toBe(false);
      await expect(host.previewSpeechProfile('b', '\0')).rejects.toThrow('已停止试听');
      await second;
      expect(secondSignal?.aborted).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
    { speechGateway: { fetch } },
  );
});

it('MiniMax 新档默认国内，官方站点双向切换沿用密钥，进出手填地址必须重填', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ data: { audio: Buffer.from(wav(1)).toString('hex') } }),
  );
  await withHost(
    async (host, _directory, config) => {
      const base = { id: 'mini', driver: 'minimax_tts', enabled: true, name: '配音' } as const;
      const edit = (fields: Partial<SpeechProfile>) =>
        host.dispatch({
          type: 'save_speech_profile',
          profile: { ...base, ...fields },
          preserveSecret: true,
        });
      await host.dispatch({
        type: 'save_speech_profile',
        profile: { ...base, apiKey: 'fake-original' },
      });
      expect(config.read().speechProfiles[0]?.site).toBe('cn');
      const check = async (url: string, key: string) => {
        await expect(host.previewSpeechProfile(base.id)).resolves.toMatchObject({
          mimeType: 'audio/wav',
        });
        const [endpoint, init] = fetch.mock.calls.at(-1) ?? [];
        expect(String(endpoint)).toBe(url + '/t2a_v2');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + key);
      };
      await check('https://api.minimaxi.com/v1', 'fake-original');
      await edit({ site: 'global' });
      expect(host.getSnapshot().speechProfiles[0]?.site).toBe('global');
      await check('https://api.minimax.io/v1', 'fake-original');
      await edit({ site: 'cn' });
      await check('https://api.minimaxi.com/v1', 'fake-original');
      await expect(edit({ baseUrl: 'https://api.minimaxi.com/v1' })).rejects.toThrow('重新填写');
      const baseUrl = 'https://proxy.test/private';
      await expect(edit({ site: 'global', baseUrl })).rejects.toThrow('重新填写');
      await edit({ site: 'global', baseUrl, apiKey: 'fake-proxy' });
      await check(baseUrl, 'fake-proxy');
      await expect(edit({ site: 'cn' })).rejects.toThrow('重新填写');
      expect(config.read().speechProfiles[0]?.baseUrl).toBe(baseUrl);
      await edit({ site: 'cn', apiKey: 'fake-replacement' });
      await check('https://api.minimaxi.com/v1', 'fake-replacement');
    },
    { speechGateway: { fetch } },
  );
});

it('旧 MiniMax 档留空仍走海外，试听只给原因码，导演单句和批量错误不带服务商原文', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      base_resp: {
        status_code: 2049,
        status_msg: 'private-message https://private.test fake-secret',
      },
    }),
  );
  await withHost(async (_host, directory, config) => {
    const base = {
      id: 'mini',
      driver: 'minimax_tts',
      enabled: true,
      name: 'https://private.test',
    } as const;
    config.write({
      ...config.read(),
      speechProfiles: [{ ...base, baseUrl: ' ', apiKey: 'fake-secret' }],
    });
    const host = new WorkbenchHostController({ config, speechGateway: { fetch } });
    try {
      await expect(host.previewSpeechProfile(base.id)).resolves.toEqual({ reason: 'auth' });
      expect(String(fetch.mock.calls[0]?.[0])).toBe('https://api.minimax.io/v1/t2a_v2');
      await host.dispatch({ type: 'create_work', directory, title: '测试' });
      await addVoice(host, '旁白', 0, 60_000);
      for (const clipIds of [['旁白'], undefined]) {
        const failure: unknown = await acceptEdit(host, 'propose_narration', {
          mode: 'synthesize',
          profileId: base.id,
          clipIds,
        }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect(String(failure)).toMatch(/MiniMax说密钥无效.*站点选错.*设置 → 配音/u);
        expect(String(failure)).not.toMatch(/private|https|fake-secret/);
      }
      expect(cards(host)).toEqual([]);
      await host.dispatch({
        type: 'save_speech_profile',
        profile: { ...base, site: 'cn' },
        preserveSecret: true,
      });
      expect(config.read().speechProfiles[0]).toMatchObject({ site: 'cn', apiKey: 'fake-secret' });
    } finally {
      await host.close();
    }
  });
});
