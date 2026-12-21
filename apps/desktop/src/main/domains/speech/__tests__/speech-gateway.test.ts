import { expect, it, vi } from 'vitest';
import type { SpeechProfile } from '@linetest/contracts';
import {
  pcm16ToWav,
  SpeechGatewayError,
  synthesizeWithSpeechGateway,
} from '../tts/speech-gateway.js';
import { retryOnRateLimit } from '../tts/narration-archive.js';
import { tightenNarrationWav } from '../../../infra/media/narration-pcm-trim.js';
import { narrationPcm } from '../../../infra/media/wav.js';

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

it('Fish Audio 仅在收到完整响应后修正流式 WAV 的成对长度占位值', async () => {
  const standard = Buffer.from(pcm16ToWav(pcm, 44_100));
  const streamed = Buffer.from(standard);
  streamed.writeUInt32LE(0xffffff24, 4);
  streamed.writeUInt32LE(0xffffff00, 40);
  const synthesize = (bytes: Buffer, driver: 'fish_audio' | 'openai_compat' = 'fish_audio') =>
    synthesizeWithSpeechGateway(
      {
        profile: profile(driver, { apiKey: 'mock-key', model: 's3-pro-free' }),
        text: '试听',
      },
      { fetch: mockFetch(new Response(new Uint8Array(bytes))) },
    );

  const result = await synthesize(streamed);
  expect(Buffer.from(result.wav)).toEqual(standard);
  expectPcm(result.wav, 44_100);
  await expect(synthesize(streamed, 'openai_compat')).rejects.toThrow('PCM WAV');
  await expect(synthesize(streamed.subarray(0, -1))).rejects.toThrow('PCM WAV');
  await expect(synthesize(standard.subarray(0, -2))).rejects.toThrow('PCM WAV');
  const mismatched = Buffer.from(streamed);
  mismatched.writeUInt32LE(pcm.length, 40);
  await expect(synthesize(mismatched)).rejects.toThrow('PCM WAV');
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

it('本地 MCP 读取独立配置、声线和取消信号，传出原生词时间与 PCM 音频', async () => {
  const signal = new AbortController().signal;
  const words = [{ id: 'mcp-0', text: '本机', startTick: 0, endTick: 1 }];
  const mcpSynthesizer = vi.fn().mockResolvedValue({ wav, words });
  const fetch = mockFetch();
  const local = await synthesizeWithSpeechGateway(
    {
      profile: profile('mcp_speech', {
        voice: 'local-voice',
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
      voice: 'local-voice',
      args: ['--some', 'two words'],
      toolName: 'mockTool',
      processing: 'clarity',
      seed: 9,
      language: 'Chinese',
    },
    signal,
  );
  expect(local.words).toEqual(words);
  expectPcm(local.wav);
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

it('遇到 rate_limit 频控自动退避重试，非频控错误与外部取消立即终止', async () => {
  let attempts = 0;
  const ok = await retryOnRateLimit(
    async () => {
      attempts++;
      if (attempts < 3) throw new SpeechGatewayError('频控', 'rate_limit');
      return 'done';
    },
    undefined,
    [1, 1],
  );
  expect(ok).toBe('done');
  expect(attempts).toBe(3);
  await expect(
    retryOnRateLimit(
      async () => {
        throw new SpeechGatewayError('认证失败', 'auth');
      },
      undefined,
      [1, 1],
    ),
  ).rejects.toThrow('认证失败');
  const ac = new AbortController();
  ac.abort(new Error('用户取消'));
  await expect(retryOnRateLimit(async () => 'never', ac.signal, [1, 1])).rejects.toThrow(
    '用户取消',
  );
});

it('MiniMax 透传单次 emotion/pitch 覆盖，映射常见情绪别名并在 speech-2.8 上安全过滤不兼容标签', async () => {
  const audio = wav.toString('hex');
  const fetch = mockFetch(
    Response.json({ data: { audio }, base_resp: { status_code: 0 } }),
    Response.json({ data: { audio }, base_resp: { status_code: 0 } }),
  );
  const baseProfile = profile('minimax_tts', {
    apiKey: 'mock-mini',
    model: 'speech-2.8-hd',
    voice: 'Chinese_casual_instructor_nv1',
    speed: 1,
    sampleRate: 24_000,
  });
  await synthesizeWithSpeechGateway(
    { profile: baseProfile, text: '真的吗？', speed: 1.18, emotion: 'urgent', pitch: 2 },
    { fetch },
  );
  expect(JSON.parse(requestAt(fetch, 0).body).voice_setting).toEqual({
    voice_id: 'Chinese_casual_instructor_nv1',
    speed: 1.18,
    pitch: 2,
    emotion: 'fearful',
  });
  await synthesizeWithSpeechGateway(
    { profile: baseProfile, text: '测试忽略', emotion: 'whisper' },
    { fetch },
  );
  expect(JSON.parse(requestAt(fetch, 1).body).voice_setting).toEqual({
    voice_id: 'Chinese_casual_instructor_nv1',
    speed: 1,
  });
});

it('tightenNarrationWav 修剪段首尾冗余静音并收紧句内长停顿，同步映射词时间且不改动全静音夹具', () => {
  const sr = 16_000;
  const makeTone = (ms: number, amp: number) => {
    const frames = Math.round((sr * ms) / 1000);
    const buf = Buffer.alloc(frames * 2);
    for (let i = 0; i < frames; i++) {
      buf.writeInt16LE(Math.round(Math.sin((i / 20) * Math.PI * 2) * amp), i * 2);
    }
    return buf;
  };
  // 200ms 段首静音 + 200ms 语音 + 600ms 死停顿 + 200ms 语音 + 300ms 段尾静音 = 1500ms
  const rawSamples = Buffer.concat([
    Buffer.alloc(Math.round(sr * 0.2) * 2),
    makeTone(200, 6000),
    Buffer.alloc(Math.round(sr * 0.6) * 2),
    makeTone(200, 6000),
    Buffer.alloc(Math.round(sr * 0.3) * 2),
  ]);
  const rawWav = Buffer.from(pcm16ToWav(rawSamples, sr));
  const tightened = tightenNarrationWav(rawWav, [
    { id: 'w1', text: '开头', startTick: 12_000, endTick: 24_000 },
    { id: 'w2', text: '结尾', startTick: 60_000, endTick: 72_000 },
  ]);
  // 保留 25ms 句首、140ms 句内和 50ms 句尾，两个词各 200ms。
  expect((tightened.pcm.frames / sr) * 1000).toBe(615);
  expect(tightened.words).toMatchObject([
    { startTick: 1_500, endTick: 13_500 },
    { startTick: 21_900, endTick: 33_900 },
  ]);

  // 恰好到阈值的自然气口不动，比阈值多一个检测窗就收紧。
  const pauseWav = (pauseMs: number, tailMs: number) =>
    Buffer.from(
      pcm16ToWav(
        Buffer.concat([
          makeTone(200, 6000),
          makeTone(pauseMs, 0),
          makeTone(200, 6000),
          makeTone(tailMs, 0),
        ]),
        sr,
      ),
    );
  const natural = pauseWav(220, 80);
  expect(tightenNarrationWav(natural).bytes).toBe(natural);
  expect(tightenNarrationWav(pauseWav(230, 90)).pcm.frames).toBe(sr * 0.59);

  // 全静音合成占位夹具必须原样返回
  const silentWav = Buffer.from(pcm16ToWav(Buffer.alloc(sr * 2), sr));
  expect(tightenNarrationWav(silentWav).pcm.frames).toBe(sr);
});
