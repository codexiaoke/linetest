import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  SpeechProfileSummarySchema,
  TICKS_PER_SECOND,
  type NarrationWord,
  type PronunciationRule,
  type SpeechProfile,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import { McpSpeechClient, parseArgsString, type McpSpeechConfig } from './mcp-speech-client.js';
import { narrationPcm } from './wav.js';

/** 网关统一返回 16 位 PCM WAV，词时间以本段音频起点为零点。 */
export type SpeechSynthesisResult = { wav: Uint8Array; words?: NarrationWord[] };

/** 一次合成只使用主进程提供的语音配置，调用方可覆盖音色和倍速。 */
export type SpeechSynthesisRequest = {
  text: string;
  profile: SpeechProfile;
  voice?: string;
  speed?: number;
  signal?: AbortSignal;
};

/** 单测可用内存响应替代网络和本机子进程。 */
export interface SpeechGatewayDependencies {
  fetch?: typeof fetch;
  mcpSynthesizer?: (
    text: string,
    config: McpSpeechConfig,
    signal?: AbortSignal,
  ) => Promise<SpeechSynthesisResult>;
  saySynthesizer?: (
    text: string,
    voice?: string,
    speed?: number,
    signal?: AbortSignal,
  ) => Promise<Uint8Array>;
}

class SpeechGatewayError extends Error {}
const redactMarker = '[已隐藏]';
const unsafePathParts = new Set(['__proto__', 'prototype', 'constructor']);
const defaultSampleRate = 24_000;
const run = promisify(execFile);
const wordSegments = new Intl.Segmenter('zh', { granularity: 'word' });

/** 封装交错的有符号 little-endian PCM 样本，RIFF 大小和帧宽均按实际字节数写入。 */
export function pcm16ToWav(pcm: Uint8Array, sampleRate: number, channels = 1): Uint8Array {
  const blockAlign = channels * 2;
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isInteger(channels) ||
    channels <= 0 ||
    blockAlign > 0xffff ||
    sampleRate * blockAlign > 0xffffffff ||
    pcm.length > 0xffffffff - 36 ||
    pcm.length % blockAlign !== 0
  )
    throw new SpeechGatewayError('PCM 采样率、声道数或样本长度无效');
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * blockAlign, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  wav.set(pcm, 44);
  return wav;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function secretsOf(profile?: SpeechProfile): string[] {
  if (!profile) return [];
  const values = [profile.apiKey, profile.accessToken, ...Object.values(profile.headers ?? {})];
  return values.flatMap((value) => {
    const secret = value?.trim();
    if (!secret) return [];
    const credential = /^(?:Bearer|Basic)[\s;]+(.+)$/i.exec(secret)?.[1];
    return credential ? [secret, credential] : [secret];
  });
}

/** 屏蔽配置中的密钥、令牌和自定义头值，包括常见的 JSON、URL 转义形式。 */
export function redactSecretText(message: string, profile?: SpeechProfile): string {
  const variants = new Set(
    secretsOf(profile).flatMap((value) => [
      value,
      JSON.stringify(value).slice(1, -1),
      new URLSearchParams({ value }).toString().slice('value='.length),
      encodeURIComponent(Buffer.from(value).toString('utf8')),
    ]),
  );
  if (variants.size === 0) return message;
  const pattern = [...variants]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|');
  return message.replace(new RegExp(pattern, 'g'), () => redactMarker);
}

/** 只读取 JSON 自有数据属性，拒绝原型链键及 getter。数组元素可用数字段访问。 */
export function readJsonPath(root: unknown, path: string): unknown {
  let value = root;
  for (const key of path.split('.')) {
    if (!key || unsafePathParts.has(key) || value === null || typeof value !== 'object')
      return undefined;
    const entry = Object.getOwnPropertyDescriptor(value, key);
    if (!entry || !Object.hasOwn(entry, 'value')) return undefined;
    value = entry.value;
  }
  return value;
}

function endpoint(base: string | undefined, fallback?: string, suffix?: string): URL {
  const input = base?.trim() || fallback;
  const url = input ? URL.parse(input) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new SpeechGatewayError('请配置有效的 HTTP 或 HTTPS 语音服务地址');
  if (suffix) {
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = path.endsWith(suffix) ? path : path + suffix;
  }
  url.hash = '';
  return url;
}

function textValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function profileConfigured(profile: SpeechProfile): boolean {
  if (profile.baseUrl?.trim()) {
    try {
      endpoint(profile.baseUrl);
    } catch {
      return false;
    }
  }
  const apiKey = textValue(profile.apiKey);
  const accessToken = textValue(profile.accessToken);
  switch (profile.driver) {
    case 'system_say':
      return true;
    case 'mcp_speech':
      return Boolean(textValue(profile.extra?.command));
    case 'custom_http':
      return Boolean(textValue(profile.baseUrl));
    case 'doubao_tts': {
      const legacy = profile.baseUrl?.includes('/api/v1/tts');
      return Boolean((legacy ? undefined : apiKey) || (textValue(profile.appId) && accessToken));
    }
    case 'azure_speech':
      return Boolean(apiKey && (textValue(profile.baseUrl) || textValue(profile.region)));
    case 'google_tts':
      return Boolean(apiKey || accessToken);
    default:
      return Boolean(apiKey);
  }
}

/** 严格白名单构造工作台摘要；URL 只公开端点，凭据、查询参数和片段留在主进程。 */
export function summarizeSpeechProfile(profile: SpeechProfile): SpeechProfileSummary {
  const clean = (value: string | undefined) =>
    value === undefined ? undefined : redactSecretText(value, profile);
  const url = profile.baseUrl ? URL.parse(profile.baseUrl) : null;
  const publicUrl =
    url && ['https:', 'http:'].includes(url.protocol) ? url.origin + url.pathname : undefined;
  return SpeechProfileSummarySchema.parse({
    id: clean(profile.id),
    name: clean(profile.name)?.slice(0, 80),
    driver: profile.driver,
    enabled: profile.enabled,
    voice: clean(profile.voice),
    model: clean(profile.model),
    speed: profile.speed,
    baseUrl: clean(publicUrl),
    region: clean(profile.region),
    appId: clean(profile.appId),
    resourceId: clean(profile.resourceId),
    groupId: clean(profile.groupId),
    emotion: clean(profile.emotion),
    language: clean(profile.language),
    responseMode: profile.responseMode,
    responseAudioPath: clean(profile.responseAudioPath),
    sampleRate: profile.sampleRate,
    configured: profileConfigured(profile),
    hasSecret: secretsOf(profile).length > 0,
    supportsTimestamps: profile.driver === 'elevenlabs_tts' || profile.driver === 'mcp_speech',
  });
}

type Substitution = {
  start: number;
  end: number;
  readingStart: number;
  readingEnd: number;
};

/** 在原文上找替换位置；同起点优先用较长词条，替换结果不会再次进入词典。 */
export function applyPronunciation(text: string, rules: readonly PronunciationRule[] = []) {
  const matches = rules
    .filter((rule) => rule.term.length > 0)
    .flatMap(({ term, reading, caseSensitive }) =>
      [...text.matchAll(new RegExp(escapeRegex(term), caseSensitive ? 'gu' : 'giu'))].map(
        ({ index, 0: match }) => ({ start: index, end: index + match.length, reading }),
      ),
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const substitutions: Substitution[] = [];
  let cursor = 0;
  let readingText = '';
  for (const { start, end, reading } of matches) {
    if (start < cursor) continue;
    readingText += text.slice(cursor, start);
    const readingStart = readingText.length;
    readingText += reading;
    substitutions.push({ start, end, readingStart, readingEnd: readingText.length });
    cursor = end;
  }
  return { readingText: readingText + text.slice(cursor), substitutions };
}

/** 朗读使用独立文本，字幕原文中的高亮标记和术语拼写由调用方原样保留。 */
export function prepareReadingText(displayText: string, rules?: readonly PronunciationRule[]) {
  return applyPronunciation(displayText.replace(/\*\*([^*\n]+)\*\*/gu, '$1'), rules).readingText;
}

type RequestOptions = SpeechSynthesisRequest & { voice: string; speed: number };

async function post(
  fetchImpl: typeof fetch,
  url: URL,
  body: string,
  headers: Record<string, string> | Headers,
  signal?: AbortSignal,
) {
  // 禁止重定向携带第三方 API 密钥，错误仅保留状态码。
  const response = await fetchImpl(url, {
    method: 'POST',
    body,
    headers,
    redirect: 'error',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new SpeechGatewayError(`语音服务请求失败（HTTP ${response.status}）`);
  }
  return response;
}

function postJson(
  fetchImpl: typeof fetch,
  url: URL,
  body: object,
  headers: Record<string, string>,
  signal?: AbortSignal,
) {
  return post(
    fetchImpl,
    url,
    JSON.stringify(body),
    { 'Content-Type': 'application/json', ...headers },
    signal,
  );
}

function bearer(apiKey: string | undefined) {
  return apiKey ? { Authorization: 'Bearer ' + apiKey } : {};
}

/** JSON 音频解码拒绝 Node Buffer 会静默截断的无效编码。 */
function decodeAudio(value: unknown, encoding: 'base64' | 'hex') {
  const text = typeof value === 'string' ? value.replace(/\s/g, '') : '';
  const valid =
    encoding === 'hex'
      ? /^(?:[\da-f]{2})+$/i.test(text)
      : /^(?:[a-z\d+/]{4})*(?:[a-z\d+/]{2}={0,2}|[a-z\d+/]{3}=?)?$/i.test(text);
  if (!text || !valid || (text.includes('=') && text.length % 4 !== 0))
    throw new SpeechGatewayError('语音服务未返回有效的编码音频');
  return Buffer.from(text, encoding);
}

function wavOrPcm(audio: Buffer, sampleRate: number) {
  return audio.toString('ascii', 0, 4) === 'RIFF' ? audio : pcm16ToWav(audio, sampleRate);
}

async function responseBytes(response: Response) {
  return Buffer.from(await response.arrayBuffer());
}

async function openAi(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const response = await postJson(
    fetchImpl,
    endpoint(profile.baseUrl, 'https://api.openai.com/v1', '/audio/speech'),
    {
      model: profile.model || 'tts-1',
      input: text,
      voice: voice || 'alloy',
      speed,
      response_format: 'wav',
    },
    bearer(profile.apiKey),
    signal,
  );
  return { wav: await responseBytes(response) };
}

async function doubao(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const sampleRate = profile.sampleRate ?? defaultSampleRate;
  const legacy =
    profile.baseUrl?.includes('/api/v1/tts') ||
    (!profile.resourceId && !profile.apiKey && !profile.baseUrl?.includes('/api/v3/'));
  const url = endpoint(
    profile.baseUrl,
    'https://openspeech.bytedance.com',
    legacy ? '/api/v1/tts' : '/api/v3/tts/unidirectional',
  );
  const response = legacy
    ? await postJson(
        fetchImpl,
        url,
        {
          app: {
            appid: profile.appId,
            token: profile.accessToken,
            cluster: profile.resourceId || 'volcano_tts',
          },
          user: { uid: 'linetest' },
          audio: {
            voice_type: voice || 'BV001_streaming',
            encoding: 'wav',
            rate: sampleRate,
            speed_ratio: speed,
            emotion: profile.emotion,
          },
          request: { reqid: randomUUID(), text, operation: 'query' },
        },
        { Authorization: 'Bearer;' + profile.accessToken },
        signal,
      )
    : await postJson(
        fetchImpl,
        url,
        {
          user: { uid: 'linetest' },
          req_params: {
            text,
            speaker: voice || 'zh_female_vv_uranus_bigtts',
            model: profile.model,
            audio_params: {
              format: 'pcm',
              sample_rate: sampleRate,
              speech_rate: Math.round((speed - 1) * 100),
              emotion: profile.emotion,
            },
          },
        },
        {
          ...(profile.apiKey
            ? { 'X-Api-Key': profile.apiKey }
            : {
                'X-Api-App-Id': profile.appId ?? '',
                'X-Api-Access-Key': profile.accessToken ?? '',
              }),
          'X-Api-Resource-Id': profile.resourceId || 'seed-tts-2.0',
          'X-Api-Request-Id': randomUUID(),
        },
        signal,
      );
  const audio = await responseBytes(response);
  // 豆包旧版返回单个 JSON；新版将 base64 PCM 依序放入 JSON 行或 SSE 的 data 行。
  const wire = audio.toString('utf8').trimStart();
  if (
    !/json|event-stream/i.test(response.headers.get('content-type') ?? '') &&
    !/^(?:\{|(?:data|event):)/.test(wire)
  )
    return { wav: wavOrPcm(audio, sampleRate) };
  const chunks: Buffer[] = [];
  for (const payload of doubaoRecords(wire)) {
    const code = readJsonPath(payload, 'code');
    if (code !== undefined && code !== 0 && code !== 3000 && code !== 20000000)
      throw new SpeechGatewayError('豆包语音服务返回合成错误');
    const data = readJsonPath(payload, 'data');
    if (data) chunks.push(decodeAudio(data, 'base64'));
  }
  if (chunks.length === 0) throw new SpeechGatewayError('豆包语音服务未返回音频');
  return { wav: wavOrPcm(Buffer.concat(chunks), sampleRate) };
}

function doubaoRecords(wire: string): unknown[] {
  if (wire.startsWith('{')) {
    try {
      return [JSON.parse(wire)];
    } catch {
      // 多个 JSON 对象按行传输时，继续读取各行。
    }
  }
  return wire.split(/\r?\n/u).flatMap((line) => {
    const record = line.trim().replace(/^data:\s*/, '');
    return record.startsWith('{') ? [JSON.parse(record)] : [];
  });
}

async function minimax(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const sampleRate = profile.sampleRate ?? 32_000;
  const url = endpoint(profile.baseUrl, 'https://api.minimax.io/v1', '/t2a_v2');
  if (profile.groupId) url.searchParams.set('GroupId', profile.groupId);
  const response = await postJson(
    fetchImpl,
    url,
    {
      text,
      model: profile.model || 'speech-2.8-hd',
      stream: false,
      output_format: 'hex',
      voice_setting: { voice_id: voice || 'female-shaonv', speed },
      audio_setting: { format: 'wav', sample_rate: sampleRate, channel: 1 },
    },
    bearer(profile.apiKey),
    signal,
  );
  const payload: unknown = await response.json();
  const code = readJsonPath(payload, 'base_resp.status_code');
  if (code !== undefined && code !== 0) throw new SpeechGatewayError('MiniMax 返回合成错误');
  return { wav: wavOrPcm(decodeAudio(readJsonPath(payload, 'data.audio'), 'hex'), sampleRate) };
}

async function dashscope(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const sampleRate = profile.sampleRate ?? defaultSampleRate;
  const url = endpoint(
    profile.baseUrl,
    'https://dashscope.aliyuncs.com',
    '/api/v1/services/audio/tts/SpeechSynthesizer',
  );
  const response = await postJson(
    fetchImpl,
    url,
    {
      model: profile.model || 'cosyvoice-v3-flash',
      input: {
        text,
        voice: voice || 'longanyang',
        format: 'wav',
        sample_rate: sampleRate,
        rate: speed,
      },
    },
    bearer(profile.apiKey),
    signal,
  );
  if (!response.headers.get('content-type')?.includes('json'))
    return { wav: wavOrPcm(await responseBytes(response), sampleRate) };
  const payload: unknown = await response.json();
  const data = readJsonPath(payload, 'output.audio.data');
  if (data) return { wav: wavOrPcm(decodeAudio(data, 'base64'), sampleRate) };
  const audioUrl = textValue(readJsonPath(payload, 'output.audio.url'));
  if (!audioUrl) throw new SpeechGatewayError('DashScope 未返回合成音频');
  const download = endpoint(audioUrl);
  // 阿里云历史响应可使用 HTTP 签名链接；存储域名改用 TLS，下载不携带请求头。
  if (download.origin !== url.origin) {
    if (download.port || !/^[\w-]+\.oss-[\w-]+\.aliyuncs\.com$/.test(download.hostname))
      throw new SpeechGatewayError('DashScope 返回的音频下载地址不受信任');
    download.protocol = 'https:';
  }
  const audio = await fetchImpl(download, { redirect: 'error', ...(signal ? { signal } : {}) });
  if (!audio.ok) throw new SpeechGatewayError(`语音下载失败（HTTP ${audio.status}）`);
  return { wav: wavOrPcm(await responseBytes(audio), sampleRate) };
}

function xml(value: string) {
  const entities = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' };
  // XML 1.0 拒绝非法控制字符和孤立代理项，避免将合法的 JavaScript 字符串拼成非法 SSML。
  // eslint-disable-next-line no-control-regex -- 此处按 XML 1.0 的 Char 产生式过滤。
  const illegal = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
  return value
    .replace(illegal, '')
    .replace(/[<>&"']/g, (ch) => entities[ch as keyof typeof entities]);
}

async function azure(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const region = profile.region?.trim();
  if (!profile.baseUrl && !/^[a-z\d]+$/i.test(region ?? ''))
    throw new SpeechGatewayError('请配置有效的 Azure Speech 区域');
  const url = endpoint(
    profile.baseUrl,
    `https://${region}.tts.speech.microsoft.com`,
    '/cognitiveservices/v1',
  );
  const language = profile.language || voiceLanguage(voice) || 'zh-CN';
  const name = voice || 'zh-CN-XiaoxiaoNeural';
  const percent = Math.round((speed - 1) * 1000) / 10;
  const rate = (percent >= 0 ? '+' : '') + percent + '%';
  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xml(language)}">` +
    `<voice name="${xml(name)}"><prosody rate="${rate}">${xml(text)}</prosody></voice></speak>`;
  const response = await post(
    fetchImpl,
    url,
    ssml,
    {
      'Content-Type': 'application/ssml+xml',
      'User-Agent': 'Linetest',
      'Ocp-Apim-Subscription-Key': profile.apiKey ?? '',
      'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
    },
    signal,
  );
  return { wav: await responseBytes(response) };
}

function voiceLanguage(voice: string) {
  return /^[a-z]{2,3}-[a-z]{2}(?=-|$)/i.exec(voice)?.[0];
}

/** ElevenLabs 字符偏移按 UTF-16 对应分词，保留多语言词组并把秒换算为整数刻度。 */
function elevenWords(alignment: unknown): NarrationWord[] {
  const chars = readJsonPath(alignment, 'characters');
  const starts = readJsonPath(alignment, 'character_start_times_seconds');
  const ends = readJsonPath(alignment, 'character_end_times_seconds');
  if (
    !Array.isArray(chars) ||
    !Array.isArray(starts) ||
    !Array.isArray(ends) ||
    chars.length !== starts.length ||
    chars.length !== ends.length ||
    !chars.every((value): value is string => typeof value === 'string' && value.length > 0)
  )
    return [];
  const indices: number[] = [];
  for (const [index, ch] of chars.entries()) {
    for (let unit = 0; unit < ch.length; unit++) indices.push(index);
  }
  let cursor = 0;
  const words: NarrationWord[] = [];
  for (const { segment, index, isWordLike } of wordSegments.segment(chars.join(''))) {
    if (!isWordLike) continue;
    const first = indices[index];
    const last = indices[index + segment.length - 1];
    if (first === undefined || last === undefined) continue;
    const start: unknown = starts[first];
    const end: unknown = ends[last];
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start
    )
      continue;
    const startTick = Math.max(cursor, Math.round(start * TICKS_PER_SECOND));
    const endTick = Math.round(end * TICKS_PER_SECOND);
    if (!Number.isSafeInteger(endTick) || endTick <= startTick) continue;
    words.push({ id: 'eleven-' + words.length, text: segment, startTick, endTick });
    cursor = endTick;
  }
  return words;
}

async function elevenlabs(
  req: RequestOptions,
  fetchImpl: typeof fetch,
): Promise<SpeechSynthesisResult> {
  const { text, profile, voice, speed, signal } = req;
  const url = endpoint(
    profile.baseUrl,
    'https://api.elevenlabs.io/v1',
    `/text-to-speech/${encodeURIComponent(voice || '21m00Tcm4TlvDq8ikWAM')}/with-timestamps`,
  );
  url.searchParams.set('output_format', 'pcm_24000');
  const response = await postJson(
    fetchImpl,
    url,
    {
      text,
      model_id: profile.model || 'eleven_multilingual_v2',
      language_code: profile.language,
      voice_settings: { speed },
    },
    { 'xi-api-key': profile.apiKey ?? '' },
    signal,
  );
  const payload: unknown = await response.json();
  const wav = wavOrPcm(
    decodeAudio(readJsonPath(payload, 'audio_base64'), 'base64'),
    defaultSampleRate,
  );
  const words = elevenWords(
    readJsonPath(payload, 'alignment') ?? readJsonPath(payload, 'normalized_alignment'),
  );
  return words.length ? { wav, words } : { wav };
}

async function fish(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const response = await postJson(
    fetchImpl,
    endpoint(profile.baseUrl, 'https://api.fish.audio/v1', '/tts'),
    {
      text,
      reference_id: voice || undefined,
      format: 'wav',
      sample_rate: profile.sampleRate,
      prosody: { speed },
    },
    { ...bearer(profile.apiKey), ...(profile.model ? { model: profile.model } : {}) },
    signal,
  );
  return { wav: await responseBytes(response) };
}

async function google(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const sampleRate = profile.sampleRate ?? defaultSampleRate;
  const url = endpoint(
    profile.baseUrl,
    'https://texttospeech.googleapis.com/v1',
    '/text:synthesize',
  );
  const name = voice || profile.model || 'cmn-CN-Wavenet-A';
  const response = await postJson(
    fetchImpl,
    url,
    {
      input: { text },
      voice: { languageCode: profile.language || voiceLanguage(name) || 'cmn-CN', name },
      audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: sampleRate, speakingRate: speed },
    },
    {
      ...bearer(profile.accessToken),
      ...(profile.apiKey ? { 'X-Goog-Api-Key': profile.apiKey } : {}),
    },
    signal,
  );
  const payload: unknown = await response.json();
  return {
    wav: wavOrPcm(decodeAudio(readJsonPath(payload, 'audioContent'), 'base64'), sampleRate),
  };
}

function mcpConfig(profile: SpeechProfile): McpSpeechConfig {
  const extra = profile.extra;
  const command = textValue(extra?.command);
  if (!command) throw new SpeechGatewayError('请配置本地 MCP 语音启动命令');
  const rawArgs = extra?.args;
  const args =
    Array.isArray(rawArgs) && rawArgs.every((arg): arg is string => typeof arg === 'string')
      ? rawArgs
      : parseArgsString(textValue(rawArgs) ?? '');
  const rawSeed = extra?.seed;
  const seed = typeof rawSeed === 'number' || textValue(rawSeed) ? Number(rawSeed) : undefined;
  return {
    command,
    args,
    toolName: textValue(extra?.toolName) || 'generate_voiceover',
    processing: textValue(extra?.processing) || 'clarity',
    language: profile.language || textValue(extra?.language) || 'Chinese',
    seed: Number.isSafeInteger(seed) ? seed : undefined,
  };
}

async function speakWithMcp(text: string, config: McpSpeechConfig, signal?: AbortSignal) {
  const client = new McpSpeechClient(config);
  try {
    return await client.synthesize(text, signal);
  } finally {
    // 本次合成拥有子进程，失败或取消时也必须回收。
    client.dispose();
  }
}

let installedVoices: { name: string; locale: string }[] | undefined;

/** 选择 macOS 已装音色，保留旧入口对不存在音色的中文回退和历史句缓存。 */
export async function resolveSystemVoice(requested?: string) {
  if (process.platform !== 'darwin')
    throw new SpeechGatewayError('本机免费配音需要 macOS 系统语音服务');
  if (!installedVoices) {
    const { stdout } = await run('/usr/bin/say', ['-v', '?'], { timeout: 10_000 }).catch(() => {
      throw new SpeechGatewayError('无法读取 macOS 系统语音列表');
    });
    installedVoices = [...stdout.matchAll(/^(.+?)\s+([a-z]{2,3}[_-][\w-]+)\s+#/gm)].flatMap(
      ([, name, locale]) => (name && locale ? [{ name: name.trim(), locale }] : []),
    );
  }
  return (
    installedVoices.find((v) => v.name === requested) ??
    installedVoices.find((v) => v.name === 'Tingting') ??
    installedVoices.find((v) => v.locale.startsWith('zh'))
  )?.name;
}

async function speakWithSay(
  text: string,
  requested?: string,
  speed?: number,
  signal?: AbortSignal,
) {
  const voice = await resolveSystemVoice(requested);
  const dir = mkdtempSync(join(tmpdir(), 'linetest-say-'));
  const path = join(dir, 'sentence.wav');
  try {
    await run(
      '/usr/bin/say',
      [
        ...(voice ? ['-v', voice] : []),
        ...(speed === undefined ? [] : ['-r', String(Math.round(speed * 175))]),
        '-o',
        path,
        '--data-format=LEI16@44100',
        '--',
        text,
      ],
      { timeout: 120_000, killSignal: 'SIGKILL', ...(signal ? { signal } : {}) },
    );
    return readFileSync(path);
  } catch {
    throw new SpeechGatewayError('系统配音失败，请检查 macOS 已安装的声线');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function customBody(template: string, values: Record<string, string | number>, json: boolean) {
  const placeholder = /\{\{\s*(text|voice|speed|model|language|emotion)\s*\}\}/gu;
  // 双引号串内替换 JSON 转义后的内容；串外替换完整 JSON 值，倍速仍然是数字。
  const body = json
    ? template.replace(
        /"(?:[^"\\]|\\[\s\S])*"|\{\{\s*(text|voice|speed|model|language|emotion)\s*\}\}/gu,
        (token, key: string | undefined) =>
          key
            ? JSON.stringify(values[key])
            : token.replace(placeholder, (_, name: string) =>
                JSON.stringify(String(values[name])).slice(1, -1),
              ),
      )
    : template.replace(placeholder, (_, key: string) => String(values[key]));
  if (json) {
    try {
      JSON.parse(body);
    } catch {
      throw new SpeechGatewayError('自定义语音请求的 JSON 模板无效');
    }
  }
  return body;
}

async function custom(req: RequestOptions, fetchImpl: typeof fetch) {
  const { text, profile, voice, speed, signal } = req;
  const sampleRate = profile.sampleRate ?? defaultSampleRate;
  const headers = new Headers(profile.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const values = {
    text,
    voice,
    speed,
    model: profile.model ?? '',
    language: profile.language ?? '',
    emotion: profile.emotion ?? '',
  };
  const json = /(?:\/|\+)json(?:\s*;|$)/i.test(headers.get('Content-Type') ?? '');
  const matchesJson = /^\s*[[{]/u.test(profile.bodyTemplate ?? '');
  const body =
    profile.bodyTemplate === undefined
      ? JSON.stringify(values)
      : customBody(profile.bodyTemplate, values, json || matchesJson);
  const response = await post(fetchImpl, endpoint(profile.baseUrl), body, headers, signal);
  switch (profile.responseMode ?? 'binary_wav') {
    case 'binary_wav':
      return { wav: await responseBytes(response) };
    case 'pcm_16le':
      return { wav: pcm16ToWav(await responseBytes(response), sampleRate) };
    case 'json_base64':
    case 'json_hex': {
      const payload: unknown = await response.json();
      const audio = readJsonPath(payload, profile.responseAudioPath ?? 'audio');
      return {
        wav: wavOrPcm(
          decodeAudio(audio, profile.responseMode === 'json_hex' ? 'hex' : 'base64'),
          sampleRate,
        ),
      };
    }
  }
}

/** 只在此处将服务和本机错误转成可展示信息，避免响应、命令参数或错误原因带出凭据。 */
export async function synthesizeWithSpeechGateway(
  request: SpeechSynthesisRequest,
  deps: SpeechGatewayDependencies = {},
): Promise<SpeechSynthesisResult> {
  const { profile, text, signal } = request;
  const requestSpeed = request.speed ?? profile.speed;
  const req: RequestOptions = {
    ...request,
    voice: request.voice ?? profile.voice ?? '',
    speed: requestSpeed ?? 1,
  };
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  try {
    signal?.throwIfAborted();
    if (!text.trim()) throw new SpeechGatewayError('旁白文本为空');
    if (!profile.enabled) throw new SpeechGatewayError('语音配置已停用');
    if (!profileConfigured(profile)) throw new SpeechGatewayError('语音配置缺少必要参数');
    if (!Number.isFinite(req.speed) || req.speed < 0.5 || req.speed > 2)
      throw new SpeechGatewayError('语音倍速必须在 0.5 到 2 之间');
    let result: SpeechSynthesisResult;
    switch (profile.driver) {
      case 'openai_compat':
        result = await openAi(req, fetchImpl);
        break;
      case 'doubao_tts':
        result = await doubao(req, fetchImpl);
        break;
      case 'minimax_tts':
        result = await minimax(req, fetchImpl);
        break;
      case 'dashscope_cosyvoice':
        result = await dashscope(req, fetchImpl);
        break;
      case 'azure_speech':
        result = await azure(req, fetchImpl);
        break;
      case 'elevenlabs_tts':
        result = await elevenlabs(req, fetchImpl);
        break;
      case 'fish_audio':
        result = await fish(req, fetchImpl);
        break;
      case 'google_tts':
        result = await google(req, fetchImpl);
        break;
      case 'mcp_speech':
        result = await (deps.mcpSynthesizer ?? speakWithMcp)(text, mcpConfig(profile), signal);
        break;
      case 'system_say':
        result = {
          wav: await (deps.saySynthesizer ?? speakWithSay)(
            text,
            req.voice || undefined,
            requestSpeed,
            signal,
          ),
        };
        break;
      case 'custom_http':
        result = await custom(req, fetchImpl);
        break;
    }
    signal?.throwIfAborted();
    // 对声称返回 WAV 的服务也验证样本格式，错误载荷不能进入缓存。
    try {
      narrationPcm(Buffer.from(result.wav));
    } catch {
      throw new SpeechGatewayError('语音服务没有返回有效的 16 位 PCM WAV');
    }
    return result;
  } catch (error) {
    const message = signal?.aborted
      ? '语音合成已取消'
      : error instanceof SpeechGatewayError
        ? error.message
        : '语音合成失败，请检查服务地址、配置和响应格式';
    // eslint-disable-next-line preserve-caught-error -- 原始异常可包含凭据，禁止挂载到公开错误。
    throw new Error(redactSecretText(message, profile));
  }
}
