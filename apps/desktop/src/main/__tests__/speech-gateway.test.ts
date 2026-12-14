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
} from '../speech-gateway.js';
import { narrationPcm } from '../wav.js';

const pcm = Buffer.from([0x42, 0, 0x20, 0, 0xf0, 0xff, 0x61, 0]);
const wav = Buffer.from(pcm16ToWav(pcm, 24_000));
const wavResponse = () =>
  new Response(new Uint8Array(wav), { headers: { 'Content-Type': 'audio/wav' } });
const pcmResponse = () =>
  new Response(new Uint8Array(pcm), { headers: { 'Content-Type': 'audio/pcm' } });

function profile(
  driver: SpeechProfile['driver'],
  fields: Partial<SpeechProfile> = {},
): SpeechProfile {
  return { id: 'profile', name: '测试语音', driver, enabled: true, ...fields };
}

function requestAt(fetchMock: ReturnType<typeof mockFetch>, index = 0) {
  const call = fetchMock.mock.calls[index];
  if (!call) throw Error('缺少请求');
  const [url, req] = call;
  return { url: String(url), req, headers: new Headers(req?.headers), body: String(req?.body) };
}

function mockFetch(...responses: Response[]) {
  return vi.fn<typeof fetch>(async () => {
    const response = responses.shift();
    if (!response) throw Error('测试收到了额外请求');
    return response;
  });
}

function expectPcm(bytes: Uint8Array, sampleRate = 24_000, channels = 1) {
  const audio = narrationPcm(Buffer.from(bytes));
  expect(audio).toMatchObject({ sampleRate, channels, bits: 16, samples: pcm });
}

it('PCM 封装包含标准 44 字节头，拒绝不完整的采样帧', () => {
  const stereo = pcm16ToWav(pcm, 48_000, 2);
  expect(stereo.length).toBe(44 + pcm.length);
  expectPcm(stereo, 48_000, 2);
  expect(() => pcm16ToWav(pcm.subarray(1), 48_000, 2)).toThrow('样本长度');
});

it('OpenAI 兼容驱动在代理前缀下请求 WAV，使用调用方覆盖的声线和倍速', async () => {
  const fetch = mockFetch(wavResponse());
  const signal = new AbortController().signal;
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('openai_compat', {
        apiKey: 'mock-openai',
        baseUrl: 'https://proxy.example/compatible/v1/',
        model: 'custom-model',
        voice: 'default',
        speed: 0.8,
      }),
      text: '合成测试',
      voice: 'override',
      speed: 1.1,
      signal,
    },
    { fetch },
  );
  const { url, req, headers, body } = requestAt(fetch);
  expect(url).toBe('https://proxy.example/compatible/v1/audio/speech');
  expect(req).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), redirect: 'error' });
  expect(headers.get('authorization')).toBe('Bearer mock-openai');
  expect(JSON.parse(body)).toEqual({
    input: '合成测试',
    voice: 'override',
    speed: 1.1,
    model: 'custom-model',
    response_format: 'wav',
  });
  expectPcm(result.wav);
});

it('豆包新版用旧版控制台凭据鉴权，拼接 JSON 行中的 PCM 并转换倍速', async () => {
  const chunks = [pcm.subarray(0, 3), pcm.subarray(3)].map((part) =>
    JSON.stringify({ code: 0, data: part.toString('base64') }),
  );
  const fetch = mockFetch(new Response([...chunks, '{"code":20000000}'].join('\n')));
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('doubao_tts', {
        appId: 'app',
        accessToken: 'mock-token',
        resourceId: 'seed-tts-2.0',
        voice: 'speaker',
        speed: 1.5,
        emotion: 'happy',
      }),
      text: '豆包',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://openspeech.bytedance.com/api/v3/tts/unidirectional');
  expect(headers.get('x-api-app-id')).toBe('app');
  expect(headers.get('x-api-access-key')).toBe('mock-token');
  expect(headers.get('x-api-resource-id')).toBe('seed-tts-2.0');
  expect(JSON.parse(body)).toMatchObject({
    req_params: {
      text: '豆包',
      speaker: 'speaker',
      audio_params: { format: 'pcm', sample_rate: 24_000, emotion: 'happy', speech_rate: 50 },
    },
  });
  expectPcm(result.wav);
});

it.each(['json', 'binary'])('豆包旧版支持代理返回 %s 音频', async (format) => {
  const fetch = mockFetch(
    format === 'json'
      ? new Response(JSON.stringify({ code: 3000, data: wav.toString('base64') }, null, 2), {
          headers: { 'Content-Type': 'application/json' },
        })
      : wavResponse(),
  );
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('doubao_tts', {
        baseUrl: 'https://tts.example/api/v1/tts',
        appId: 'app',
        accessToken: 'mock-token',
        voice: 'legacy',
      }),
      text: '豆包',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://tts.example/api/v1/tts');
  expect(headers.get('authorization')).toBe('Bearer;mock-token');
  expect(JSON.parse(body)).toMatchObject({
    app: { appid: 'app', cluster: 'volcano_tts' },
    request: { text: '豆包', operation: 'query' },
  });
  expectPcm(result.wav);
});

it.each(['pcm', 'wav'])('MiniMax 读取 data.audio 的十六进制 %s', async (format) => {
  const audio = (format === 'pcm' ? pcm : wav).toString('hex');
  const fetch = mockFetch(Response.json({ data: { audio }, base_resp: { status_code: 0 } }));
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('minimax_tts', {
        apiKey: 'mock-mini',
        groupId: 'group+1',
        model: 'speech-2.8-hd',
        voice: 'speaker',
        speed: 0.9,
        emotion: 'calm',
        sampleRate: 24_000,
      }),
      text: 'MiniMax',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://api.minimax.io/v1/t2a_v2?GroupId=group%2B1');
  expect(headers.get('authorization')).toBe('Bearer mock-mini');
  expect(JSON.parse(body)).toMatchObject({
    model: 'speech-2.8-hd',
    stream: false,
    output_format: 'hex',
    voice_setting: { voice_id: 'speaker', speed: 0.9, emotion: 'calm' },
    audio_setting: { format: 'wav', sample_rate: 24_000, channel: 1 },
  });
  expectPcm(result.wav);
});

it('DashScope 请求云端模型并将直接返回的 PCM 封装为 WAV', async () => {
  const fetch = mockFetch(pcmResponse());
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('dashscope_cosyvoice', {
        apiKey: 'mock-dash',
        voice: 'custom-voice',
        speed: 1.2,
        model: 'cosyvoice-v3-plus',
      }),
      text: '百炼',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
  expect(headers.get('authorization')).toBe('Bearer mock-dash');
  expect(JSON.parse(body)).toEqual({
    model: 'cosyvoice-v3-plus',
    input: { text: '百炼', voice: 'custom-voice', format: 'wav', sample_rate: 24_000, rate: 1.2 },
  });
  expectPcm(result.wav);
});

it('DashScope 从工作空间端点取得签名音频下载地址，下载不带认证头', async () => {
  const location =
    'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/signed.wav?signature=mock';
  const fetch = mockFetch(
    Response.json({ output: { audio: { url: location.replace('https:', 'http:') } } }),
    wavResponse(),
  );
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('dashscope_cosyvoice', {
        apiKey: 'mock-dash',
        baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com',
      }),
      text: '百炼',
    },
    { fetch },
  );
  expect(requestAt(fetch).url).toBe(
    'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
  );
  expect(requestAt(fetch, 1)).toMatchObject({ url: location, req: { redirect: 'error' } });
  expect(requestAt(fetch, 1).req?.headers).toBeUndefined();
  expectPcm(result.wav);
});

it('Azure 在 SSML 中转义文本、声线与语言，并请求 24 kHz 单声道 PCM WAV', async () => {
  const fetch = mockFetch(wavResponse());
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('azure_speech', {
        apiKey: 'mock-azure',
        region: 'eastasia',
        voice: 'a"b&c',
        language: "x'y",
        speed: 1.25,
      }),
      text: '文字 <tag> & "quote" \'single\'',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1');
  expect(headers.get('ocp-apim-subscription-key')).toBe('mock-azure');
  expect(headers.get('x-microsoft-outputformat')).toBe('riff-24khz-16bit-mono-pcm');
  expect(headers.get('content-type')).toBe('application/ssml+xml');
  expect(body).toContain('xml:lang="x&apos;y"');
  expect(body).toContain(
    '<voice name="a&quot;b&amp;c"><prosody rate="+25%">文字 &lt;tag&gt; &amp; &quot;quote&quot; &apos;single&apos;</prosody></voice>',
  );
  expectPcm(result.wav);
});

it('ElevenLabs 聚合字符时间戳，保留中英文词序，响应缺少对齐时仍返回音频', async () => {
  const text = '你好 world!';
  const characters = Array.from(text);
  const alignment = {
    characters,
    character_start_times_seconds: characters.map((_, i) => i * 0.1),
    character_end_times_seconds: characters.map((_, i) => (i + 1) * 0.1),
  };
  const fetch = mockFetch(
    Response.json({ audio_base64: pcm.toString('base64'), alignment }),
    Response.json({ audio_base64: pcm.toString('base64'), alignment: null }),
  );
  const req = {
    text,
    profile: profile('elevenlabs_tts', {
      apiKey: 'mock-eleven',
      voice: 'voice/1',
      model: 'eleven_multilingual_v2',
      speed: 0.9,
    }),
  };
  const result = await synthesizeWithSpeechGateway(req, { fetch });
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe(
    'https://api.elevenlabs.io/v1/text-to-speech/voice%2F1/with-timestamps?output_format=pcm_24000',
  );
  expect(headers.get('xi-api-key')).toBe('mock-eleven');
  expect(JSON.parse(body)).toMatchObject({
    text,
    model_id: 'eleven_multilingual_v2',
    voice_settings: { speed: 0.9 },
  });
  expect(result.words).toEqual([
    { id: 'eleven-0', text: '你好', startTick: 0, endTick: 12_000 },
    { id: 'eleven-1', text: 'world', startTick: 18_000, endTick: 48_000 },
  ]);
  expectPcm(result.wav);
  const fallback = await synthesizeWithSpeechGateway(req, { fetch });
  expect(fallback.words).toBeUndefined();
  expectPcm(fallback.wav);
});

it('Fish Audio 将音色、模型和倍速按协议放入请求', async () => {
  const fetch = mockFetch(wavResponse());
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('fish_audio', {
        apiKey: 'mock-fish',
        voice: 'reference',
        model: 's2-pro',
        speed: 1.1,
      }),
      text: 'Fish',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://api.fish.audio/v1/tts');
  expect(headers.get('authorization')).toBe('Bearer mock-fish');
  expect(headers.get('model')).toBe('s2-pro');
  expect(JSON.parse(body)).toEqual({
    text: 'Fish',
    reference_id: 'reference',
    format: 'wav',
    prosody: { speed: 1.1 },
  });
  expectPcm(result.wav);
});

it.each([
  ['en-US-Chirp3-HD-Leda', pcm],
  ['en-US-Neural2-A', wav],
] as const)('Google 为 %s 请求 LINEAR16，兼容有无 RIFF 头', async (voice, audio) => {
  const fetch = mockFetch(Response.json({ audioContent: audio.toString('base64') }));
  const result = await synthesizeWithSpeechGateway(
    {
      profile: profile('google_tts', {
        apiKey: 'mock-google',
        voice,
        sampleRate: 24_000,
        speed: 0.7,
      }),
      text: 'Google',
    },
    { fetch },
  );
  const { url, headers, body } = requestAt(fetch);
  expect(url).toBe('https://texttospeech.googleapis.com/v1/text:synthesize');
  expect(headers.get('x-goog-api-key')).toBe('mock-google');
  expect(JSON.parse(body)).toEqual({
    input: { text: 'Google' },
    voice: { name: voice, languageCode: 'en-US' },
    audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24_000, speakingRate: 0.7 },
  });
  expectPcm(result.wav);
});

it('本地 MCP 读取独立配置并传出原生词时间，系统 say 支持声线、倍速和取消信号', async () => {
  const signal = new AbortController().signal;
  const words = [{ id: 'mcp-0', text: '本机', startTick: 0, endTick: 1 }];
  const mcpSynthesizer = vi.fn().mockResolvedValue({ wav, words });
  const saySynthesizer = vi.fn().mockResolvedValue(wav);
  const fetch = mockFetch();
  const local = await synthesizeWithSpeechGateway(
    {
      profile: profile('mcp_speech', {
        extra: {
          command: './mock-mcp',
          args: '--some "two words"',
          toolName: 'mockTool',
          processing: 'clarity',
          language: 'Chinese',
          seed: 9,
        },
      }),
      text: '本机',
      signal,
    },
    { mcpSynthesizer, fetch },
  );
  expect(mcpSynthesizer).toHaveBeenCalledWith(
    '本机',
    {
      command: './mock-mcp',
      args: ['--some', 'two words'],
      toolName: 'mockTool',
      processing: 'clarity',
      seed: 9,
      language: 'Chinese',
    },
    signal,
  );
  expect(local.words).toEqual(words);
  const offline = await synthesizeWithSpeechGateway(
    { profile: profile('system_say', { voice: 'Tingting' }), text: '本机', speed: 1.2, signal },
    { saySynthesizer, fetch },
  );
  expect(saySynthesizer).toHaveBeenCalledWith('本机', 'Tingting', 1.2, signal);
  expectPcm(offline.wav);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['binary_wav', () => wavResponse()],
  ['pcm_16le', () => pcmResponse()],
  ['json_base64', () => Response.json({ data: [{ audio: wav.toString('base64') }] })],
  ['json_hex', () => Response.json({ data: [{ audio: pcm.toString('hex') }] })],
] as const)(
  '自定义 HTTP 支持 %s，并按 JSON 上下文替换所有占位符',
  async (responseMode, respond) => {
    const fetch = mockFetch(respond());
    const text = '行 "一"\\ \n {{voice}}';
    const result = await synthesizeWithSpeechGateway(
      {
        text,
        profile: profile('custom_http', {
          baseUrl: 'http://localhost:1234/tts',
          headers: { 'x-custom': 'mock-header' },
          bodyTemplate:
            '{"speech":"开始 {{text}}","unquoted":{{text}},"voice":{{voice}},"rate":{{speed}},"model":"{{model}}","lang":"{{language}}","mood":"{{emotion}}"}',
          voice: '声"线',
          speed: 1.3,
          model: 'model',
          language: 'zh',
          emotion: '开心',
          responseMode,
          responseAudioPath: 'data.0.audio',
        }),
      },
      { fetch },
    );
    const { url, headers, body } = requestAt(fetch);
    expect(url).toBe('http://localhost:1234/tts');
    expect(headers.get('x-custom')).toBe('mock-header');
    expect(JSON.parse(body)).toEqual({
      speech: '开始 ' + text,
      unquoted: text,
      voice: '声"线',
      rate: 1.3,
      model: 'model',
      lang: 'zh',
      mood: '开心',
    });
    expectPcm(result.wav);
  },
);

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
  expect(summarizeSpeechProfile(profile('system_say'))).toMatchObject({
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
  'system_say',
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
      saySynthesizer: async () => dirty,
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
        { text: '朗读', profile: profile('system_say') },
        { saySynthesizer: async () => corrupt },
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
