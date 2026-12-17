import { createConnection } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { VideoToolSchemas, type SpeechProfile, type WorkbenchSnapshot } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { acceptCardRequest, acceptEdit } from '../../__tests__/fixtures/media-fixtures.js';
import { narrationPcm } from '../../infra/media/wav.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import {
  addVoice,
  cards,
  fakeSpeech,
  opened,
  profile,
  voice,
  wav,
  withHost,
} from './audio-wiring-helpers.js';

function secretProfile() {
  return {
    ...profile(),
    accessToken: 'test-access-token',
    headers: { Authorization: 'Bearer header-secret', 'X-Secret': 'other-header-secret' },
    baseUrl: 'https://speech.example.test/private-path/v1?token=url-secret',
    bodyTemplate: '{"input":"{{text}}","apiKey":"body-secret"}',
    extra: { auth: { token: 'extra-secret', endpoint: 'kept' } },
  };
}

it('语音配置的落盘、逐项保留和替换凭据、选默认、删除与脱敏广播', async () => {
  await withHost(async (host, _directory, config) => {
    const snapshots: WorkbenchSnapshot[] = [];
    host.subscribe((snapshot) => snapshots.push(snapshot));
    const first = secretProfile();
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
        await acceptEdit(host, 'speak_narration', {
          synthesize: true,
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
          acceptEdit(host, 'speak_narration', {
            synthesize: true,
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
          acceptEdit(host, 'speak_narration', {
            synthesize: true,
            clipIds: ['首句旁白'],
            profileId: 'missing',
          }),
        ).rejects.toThrow('找不到');
        await host.dispatch({
          type: 'save_speech_profile',
          profile: { ...profile('speech-b'), enabled: false },
        });
        await expect(
          acceptEdit(host, 'speak_narration', {
            synthesize: true,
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

async function openAudioSession(host: WorkbenchHostController, directory: string, root: string) {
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
  return connection;
}

function reuseDraftRequest(audioAssetId: string) {
  return {
    id: 'reuse',
    name: 'edit_timeline',
    input: {
      summary: '复用待审音频',
      commands: [
        {
          type: 'add_take',
          clipId: '第一句',
          take: {
            id: 'reuse',
            label: '复用',
            payload: { kind: 'narration', text: '复用', words: [], assetId: audioAssetId },
          },
        },
      ],
    },
  };
}

function pendingNarration(output: unknown) {
  const { card, synthesizedClipIds, durationSecByClip } =
    VideoToolSchemas.speak_narration.output.parse(output);
  expect(synthesizedClipIds).toEqual(['第一句']);
  expect(durationSecByClip).toEqual({ 第一句: 2 });
  const take = card.commands.find((c) => c.type === 'add_take' && c.clipId === '第一句');
  const audioAssetId =
    take?.type === 'add_take' &&
    take.take.payload.kind === 'narration' &&
    take.take.payload.assetId;
  if (!audioAssetId) throw new Error('待审配音缺少素材标识');
  expect(card.status).toBe('pending');
  expect(card.commands).toContainEqual({
    type: 'move_clip',
    clipId: '第二句',
    trackId: 'voice',
    startTick: 150_000,
  });
  return { card, audioAssetId };
}

it('ACP 配音通过已鉴权的工具桥生成可试听待审卡，保留原清单直到接受', async () => {
  const fetch = fakeSpeech();
  await withHost(
    async (host, directory, _config, root) => {
      const connection = await openAudioSession(host, directory, root);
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
          name: 'speak_narration',
          input: {
            synthesize: true,
            clipIds: ['第一句'],
            profileId: 'speech-b',
            speed: 1.6,
            retimeStrategy: 'ripple',
          },
        });
        const result = await read();
        expect(result.error).toBeUndefined();
        const { card, audioAssetId } = pendingNarration(result.output);
        expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
          voice: 'speech-b',
          speed: 1.6,
        });
        expect(readFileSync(manifest, 'utf8')).toBe(before);
        await expect(host.readAsset(audioAssetId)).rejects.toThrow('素材未登记');
        send(reuseDraftRequest(audioAssetId));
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
        const failure: unknown = await acceptEdit(host, 'speak_narration', {
          synthesize: true,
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
