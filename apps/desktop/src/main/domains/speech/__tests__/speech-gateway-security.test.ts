import { expect, it, vi } from 'vitest';
import { SpeechProfileSummarySchema, type SpeechProfile } from '@linetest/contracts';
import {
  pcm16ToWav,
  prepareReadingText,
  readJsonPath,
  redactSecretText,
  speechProfileEndpointOrigin,
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
  synthesizeWithSpeechGateway,
} from '../tts/speech-gateway.js';

const pcm = Buffer.from([0x42, 0, 0x20, 0, 0xf0, 0xff, 0x61, 0]);
const wav = Buffer.from(pcm16ToWav(pcm, 24_000));

function profile(
  driver: SpeechProfile['driver'],
  fields: Partial<SpeechProfile> = {},
): SpeechProfile {
  return { id: 'profile', name: '测试语音', driver, enabled: true, ...fields };
}

function mockFetch(...responses: Response[]) {
  return vi.fn<typeof fetch>(async () => {
    const response = responses.shift();
    if (!response) throw Error('测试收到了额外请求');
    return response;
  });
}

function requestAt(fetchMock: ReturnType<typeof mockFetch>, index = 0) {
  const call = fetchMock.mock.calls[index];
  if (!call) throw Error('缺少请求');
  const [url, req] = call;
  return { url: String(url), req, headers: new Headers(req?.headers), body: String(req?.body) };
}

it('JSON 点路径只读取自有数据，不读原型键、继承属性或 getter', () => {
  const getter = vi.fn(() => '不应读取');
  const root = Object.create({ inherited: '不应读取' }) as object;
  Object.defineProperty(root, 'getter', { get: getter });
  expect(readJsonPath({ a: [{ b: 3 }] }, 'a.0.b')).toBe(3);
  expect(
    readJsonPath(
      JSON.parse(
        '{"data":{"__proto__":{"audio":"x"},"constructor":{"audio":"z"},"prototype":{"audio":"y"}}}',
      ),
      'data.__proto__.audio',
    ),
  ).toBeUndefined();
  expect(readJsonPath({ constructor: { audio: 'x' } }, 'constructor.audio')).toBeUndefined();
  expect(readJsonPath({ prototype: { audio: 'x' } }, 'prototype.audio')).toBeUndefined();
  expect(readJsonPath(root, 'inherited')).toBeUndefined();
  expect(readJsonPath(root, 'getter')).toBeUndefined();
  expect(getter).not.toHaveBeenCalled();
});

it('拒绝错误响应、异常中的凭据和取消原因，且无可泄密的底层 cause', async () => {
  const req = {
    profile: profile('custom_http', {
      baseUrl: 'https://mock.example/tts',
      apiKey: 'secret-key',
      accessToken: 'secret-token',
      headers: { Authorization: 'Bearer key +?"' },
      responseMode: 'json_hex',
      responseAudioPath: '__proto__.audio',
    }),
    text: '错误样例',
  };
  const sensitive =
    'secret-key secret-token key +?" ' + encodeURIComponent('key +?"') + ' key +?\\"';
  expect(redactSecretText(sensitive, req.profile)).toBe(
    '[已隐藏] [已隐藏] [已隐藏] [已隐藏] [已隐藏]',
  );
  const fetch = mockFetch(new Response(sensitive, { status: 401 }));
  await expect(synthesizeWithSpeechGateway(req, { fetch })).rejects.toMatchObject({
    reason: 'auth',
  });
  const failure: unknown = await synthesizeWithSpeechGateway(req, {
    fetch: vi.fn().mockRejectedValue(new Error(sensitive)),
  }).catch((error: unknown) => error);
  expect(failure).toMatchObject({
    reason: 'network',
    message: '连不上自定义 HTTP 接口，请检查网络或代理。请用户在「设置 → 配音」中检查配置并试听。',
  });
  expect(failure).not.toHaveProperty('cause');
  const blocked = mockFetch(Response.json(JSON.parse('{"__proto__":{"audio":"abcd"}}')));
  await expect(synthesizeWithSpeechGateway(req, { fetch: blocked })).rejects.toThrow('编码音频');
  const abort = mockFetch();
  await expect(
    synthesizeWithSpeechGateway(
      { ...req, signal: AbortSignal.abort(new Error(sensitive)) },
      { fetch: abort },
    ),
  ).rejects.toThrow('已取消');
  const timeout = Object.assign(new Error(sensitive), { name: 'TimeoutError' });
  await expect(
    synthesizeWithSpeechGateway({ ...req, signal: AbortSignal.abort(timeout) }, { fetch: abort }),
  ).rejects.toMatchObject({
    name: 'TimeoutError',
    reason: 'network',
    message: expect.not.stringContaining('secret'),
  });
  expect(abort).not.toHaveBeenCalled();
});

it('语音摘要通过严格验证，剥离凭据、请求参数以及 URL 查询信息', () => {
  const setup = profile('elevenlabs_tts', {
    id: 'narrator',
    baseUrl: 'https://EXAMPLE.test:443/private-path/v1?token=query-secret#private',
    voice: 'voice',
    apiKey: 'secret-key',
    accessToken: 'secret-token',
    headers: { Authorization: 'Bearer header-secret' },
    bodyTemplate: 'private-template',
    extra: { verbose: 'arbitrary-value' },
    model: 'secret-key',
  });
  const summary = SpeechProfileSummarySchema.parse(summarizeSpeechProfile(setup));
  expect(summary).toMatchObject({
    id: 'narrator',
    driver: 'elevenlabs_tts',
    voice: 'voice',
    configured: true,
    hasSecret: true,
    supportsTimestamps: true,
    baseUrl: 'https://example.test',
    model: '[已隐藏]',
  });
  expect(JSON.stringify(summary)).not.toMatch(
    /apiKey|accessToken|headers|bodyTemplate|extra|secret|private|arbitrary/,
  );
  expect(summarizeSpeechProfile(profile('azure_speech', { apiKey: 'secret-key' })).configured).toBe(
    false,
  );
  expect(
    summarizeSpeechProfile(profile('custom_http', { baseUrl: 'https://speech.test' })),
  ).toMatchObject({
    configured: true,
    hasSecret: false,
    supportsTimestamps: false,
  });
  expect(
    summarizeSpeechProfile(
      profile('custom_http', {
        baseUrl: 'https://name:password@example.test/private',
      }),
    ).baseUrl,
  ).toBe('https://example.test');
  expect(
    summarizeSpeechProfile(profile('custom_http', { baseUrl: '无效地址' })).baseUrl,
  ).toBeUndefined();
});

it('ACP 语音摘要省略请求结构，并过滤其他配置档的凭据及其转义形式', () => {
  const credentials = profile('custom_http', {
    apiKey: 'placeholder-key',
    accessToken: 'token with space',
    headers: { Authorization: 'Bearer header-value' },
  });
  const publicProfile = profile('custom_http', {
    id: 'director-voice',
    name: 'placeholder-key 配音',
    voice: 'header-value',
    model: 'token%20with%20space',
    emotion: 'token+with+space',
    language: 'placeholder-key',
    baseUrl: 'https://placeholder-key.example.test/hidden',
    region: 'region',
    appId: 'app',
    resourceId: 'resource',
    groupId: 'group',
    responseMode: 'json_hex',
    responseAudioPath: 'result.wav',
    sampleRate: 24000,
  });
  const summary = summarizeSpeechProfileForAcp(publicProfile, [credentials]);
  expect(SpeechProfileSummarySchema.parse(summary)).toMatchObject({
    id: publicProfile.id,
    name: '[已隐藏] 配音',
    voice: '[已隐藏]',
    model: '[已隐藏]',
    emotion: '[已隐藏]',
    language: '[已隐藏]',
  });
  for (const field of [
    'baseUrl',
    'region',
    'appId',
    'resourceId',
    'groupId',
    'responseMode',
    'responseAudioPath',
    'sampleRate',
  ])
    expect(summary).not.toHaveProperty(field);
  expect(() =>
    summarizeSpeechProfileForAcp({ ...publicProfile, id: 'voice-placeholder-key' }, [credentials]),
  ).toThrow('本机凭据');
});

it('按驱动默认地址、覆盖地址和 Azure 区域计算凭据所在来源', () => {
  expect(speechProfileEndpointOrigin(profile('openai_compat'))).toBe('https://api.openai.com');
  expect(
    speechProfileEndpointOrigin(
      profile('custom_http', {
        baseUrl: 'https://EXAMPLE.test:443/private',
      }),
    ),
  ).toBe('https://example.test');
  expect(speechProfileEndpointOrigin(profile('azure_speech', { region: ' EastUS ' }))).toBe(
    'https://eastus.tts.speech.microsoft.com',
  );
  expect(
    speechProfileEndpointOrigin(
      profile('azure_speech', {
        region: 'eastus',
        baseUrl: 'http://proxy.test:8080/azure',
      }),
    ),
  ).toBe('http://proxy.test:8080');
  expect(speechProfileEndpointOrigin(profile('mcp_speech'))).toBeUndefined();
});

it.each([
  'openai_compat',
  'doubao_tts',
  'minimax_tts',
  'dashscope_cosyvoice',
  'azure_speech',
  'elevenlabs_tts',
  'fish_audio',
  'google_tts',
  'mcp_speech',
  'custom_http',
] as const)('%s 清除合法的 RIFF 元数据块及容器外的附加字节', async (driver) => {
  const riff = Buffer.concat([wav, Buffer.from('JUNK\x03\0\0\0raw\0')]);
  riff.writeUInt32LE(riff.length - 8, 4);
  const dirty = Buffer.concat([riff, Buffer.from('trailing-token')]);
  const response = () => {
    switch (driver) {
      case 'minimax_tts':
        return Response.json({ data: { audio: dirty.toString('hex') } });
      case 'google_tts':
        return Response.json({ audioContent: dirty.toString('base64') });
      case 'elevenlabs_tts':
        return Response.json({ audio_base64: dirty.toString('base64') });
      default:
        return new Response(new Uint8Array(dirty));
    }
  };
  const output = await synthesizeWithSpeechGateway(
    {
      text: '朗读',
      profile: profile(driver, {
        apiKey: 'synthetic',
        baseUrl: 'https://speech.test',
        extra: { command: 'fixture' },
      }),
    },
    {
      fetch: mockFetch(response()),
      mcpSynthesizer: async () => ({ wav: dirty }),
    },
  );
  expect(Buffer.from(output.wav)).toEqual(wav);
});

it.each(['tail', 'JUNK\x03\0\0\0raw', 'JUNK\x08\0\0\0raw\0'])(
  '扫描完整 RIFF，拒绝 data 块后的损坏尾块 %j',
  async (tail) => {
    const corrupt = Buffer.concat([wav, Buffer.from(tail)]);
    corrupt.writeUInt32LE(corrupt.length - 8, 4);
    await expect(
      synthesizeWithSpeechGateway(
        { text: '朗读', profile: profile('mcp_speech', { extra: { command: 'fixture' } }) },
        { mcpSynthesizer: async () => ({ wav: corrupt }) },
      ),
    ).rejects.toThrow('有效的 16 位 PCM WAV');
  },
);

it('HTTP 超时会取消挂起的请求头和已经开始的响应流', async () => {
  const request = { text: '朗读', profile: profile('openai_compat', { apiKey: 'test' }) };
  const noHeaders = vi.fn<typeof fetch>(async () => new Promise(() => {}));
  await expect(
    synthesizeWithSpeechGateway(request, { fetch: noHeaders, httpTimeoutMs: 10 }),
  ).rejects.toMatchObject({ reason: 'network', message: expect.stringContaining('连不上') });
  expect(requestAt(noHeaders).req?.signal?.aborted).toBe(true);

  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ cancel });
  const noEnd = mockFetch(new Response(stream));
  await expect(
    synthesizeWithSpeechGateway(request, { fetch: noEnd, httpTimeoutMs: 10 }),
  ).rejects.toMatchObject({ reason: 'network', message: expect.stringContaining('连不上') });
  expect(cancel).toHaveBeenCalledOnce();
});

it('DashScope 的二次下载也会阻断无长度声明的超大响应', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  const cancel = vi.fn();
  const pull = vi.fn((stream: ReadableStreamDefaultController<Uint8Array>) =>
    stream.enqueue(chunk),
  );
  const oversized = new Response(new ReadableStream({ pull, cancel }));
  const fetch = mockFetch(
    Response.json({ output: { audio: { url: 'https://speech.test/audio.wav' } } }),
    oversized,
  );
  await expect(
    synthesizeWithSpeechGateway(
      {
        text: '朗读',
        profile: profile('dashscope_cosyvoice', {
          baseUrl: 'https://speech.test',
          apiKey: 'test',
        }),
      },
      { fetch },
    ),
  ).rejects.toThrow('50 MiB');
  expect(requestAt(fetch, 1).req?.signal?.aborted).toBe(true);
  expect(pull.mock.calls.length).toBeLessThan(55);
  expect(cancel).toHaveBeenCalledOnce();
});

it('读音词典支持长词优先、大小写规则和字面替换，匹配结果不会再次替换', () => {
  const dict = [
    { id: 'short', term: 'GPU', reading: '显卡' },
    { id: 'long', term: 'GPU 加速', reading: '图形加速' },
    { id: 'case', term: 'API', reading: '接口', caseSensitive: true },
    { id: 'literal', term: '图形', reading: '不会二次替换' },
    { id: 'regex', term: 'C++', reading: 'C 加加' },
  ];
  expect(prepareReadingText('用 **GPU 加速** 和 gpu，API api，还有 C++。', dict)).toBe(
    '用 图形加速 和 显卡，接口 api，还有 C 加加。',
  );
});

it.each([
  ['minimax_tts', 200, { base_resp: { status_code: 1004 } }, 'auth'],
  ['minimax_tts', 200, { base_resp: { status_code: 2049 } }, 'auth'],
  ['minimax_tts', 200, { base_resp: { status_code: 1008 } }, 'quota'],
  ['minimax_tts', 200, { base_resp: { status_code: 1002 } }, 'rate_limit'],
  ['minimax_tts', 200, { base_resp: { status_code: 2013 } }, 'invalid_input'],
  ['minimax_tts', 200, { base_resp: { status_code: 2054 } }, 'invalid_input'],
  ['minimax_tts', 200, { base_resp: { status_code: 1024 } }, 'server'],
  ['minimax_tts', 200, { base_resp: { status_code: 9999 } }, 'other'],
  ['minimax_tts', 400, { base_resp: { status_code: 2049 } }, 'auth'],
  ['openai_compat', 401, {}, 'auth'],
  ['azure_speech', 403, {}, 'auth'],
  ['fish_audio', 402, {}, 'quota'],
  ['google_tts', 429, {}, 'rate_limit'],
  ['custom_http', 422, {}, 'invalid_input'],
  ['openai_compat', 408, {}, 'network'],
  ['elevenlabs_tts', 503, {}, 'server'],
  ['custom_http', 418, {}, 'other'],
  ['openai_compat', 429, { error: { code: 'insufficient_quota' } }, 'quota'],
  ['elevenlabs_tts', 401, { detail: { status: 'quota_exceeded' } }, 'quota'],
  ['elevenlabs_tts', 404, { detail: { status: 'voice_not_found' } }, 'invalid_input'],
  ['dashscope_cosyvoice', 403, { code: 'Arrearage' }, 'quota'],
  ['dashscope_cosyvoice', 200, { code: 'InvalidApiKey' }, 'auth'],
  ['doubao_tts', 200, { code: 3003 }, 'rate_limit'],
  ['doubao_tts', 200, { code: 45002000 }, 'invalid_input'],
  ['doubao_tts', 200, { code: 55000000 }, 'server'],
] as const)(
  '%s HTTP %i 业务响应 %j 归类为 %s 且不附带原文',
  async (driver, status, payload, reason) => {
    const fetch = mockFetch(
      Response.json({ ...payload, message: 'https://private.test fake-secret' }, { status }),
    );
    const error: unknown = await synthesizeWithSpeechGateway(
      {
        profile: profile(driver, { apiKey: 'fake-secret', baseUrl: 'https://private.test' }),
        text: '示例',
      },
      { fetch },
    ).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ reason, message: expect.stringContaining('设置 → 配音') });
    expect(error).not.toHaveProperty('cause');
    expect(String(error)).not.toMatch(/https|private|fake-secret/);
  },
);

it('错误响应超过读取上限时取消流并沿用 HTTP 状态', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 + 1));
    },
    cancel,
  });
  const fetch = mockFetch(new Response(stream, { status: 401 }));
  await expect(
    synthesizeWithSpeechGateway(
      {
        profile: profile('minimax_tts', { apiKey: 'fake-secret' }),
        text: '示例',
      },
      { fetch },
    ),
  ).rejects.toMatchObject({ reason: 'auth' });
  expect(cancel).toHaveBeenCalledOnce();
});
