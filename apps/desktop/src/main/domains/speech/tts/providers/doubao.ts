import { randomUUID } from 'node:crypto';
import type { SpeechProfile } from '@linetest/contracts';
import { speechFailureReason } from '../speech-failure.js';
import { postJson } from './http-client.js';
import {
  decodeAudio,
  DEFAULT_SAMPLE_RATE,
  endpoint,
  httpEndpointOrigin,
  readJsonPath,
  responseBytes,
  SpeechGatewayError,
  textValue,
  wavOrPcm,
  type SpeechProvider,
  type SpeechProviderRequest,
} from './types.js';

const DOUBAO_BASE_URL = 'https://openspeech.bytedance.com';

function isLegacyDoubao(profile: SpeechProfile): boolean {
  return Boolean(
    profile.baseUrl?.includes('/api/v1/tts') ||
    (!profile.resourceId && !profile.apiKey && !profile.baseUrl?.includes('/api/v3/')),
  );
}

function postLegacyDoubao(
  req: SpeechProviderRequest,
  fetchImpl: typeof fetch,
  url: URL,
  sampleRate: number,
) {
  const { text, profile, voice, speed, signal } = req;
  return postJson(fetchImpl, {
    url,
    body: {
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
        emotion: req.emotion ?? profile.emotion,
      },
      request: { reqid: randomUUID(), text, operation: 'query' },
    },
    headers: { Authorization: 'Bearer;' + profile.accessToken },
    signal,
  });
}

function postV3Doubao(
  req: SpeechProviderRequest,
  fetchImpl: typeof fetch,
  url: URL,
  sampleRate: number,
) {
  const { text, profile, voice, speed, signal } = req;
  const authHeaders: Record<string, string> = profile.apiKey
    ? { 'X-Api-Key': profile.apiKey }
    : { 'X-Api-App-Id': profile.appId ?? '', 'X-Api-Access-Key': profile.accessToken ?? '' };
  return postJson(fetchImpl, {
    url,
    body: {
      user: { uid: 'linetest' },
      req_params: {
        text,
        speaker: voice || 'zh_female_vv_uranus_bigtts',
        model: profile.model,
        audio_params: {
          format: 'pcm',
          sample_rate: sampleRate,
          speech_rate: Math.round((speed - 1) * 100),
          emotion: req.emotion ?? profile.emotion,
        },
      },
    },
    headers: {
      ...authHeaders,
      'X-Api-Resource-Id': profile.resourceId || 'seed-tts-2.0',
      'X-Api-Request-Id': randomUUID(),
    },
    signal,
  });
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

function decodeDoubaoPayload(
  profile: SpeechProfile,
  response: Response,
  audio: Buffer,
  sampleRate: number,
) {
  // 豆包旧版返回单个 JSON；新版将 base64 PCM 依序放入 JSON 行或 SSE 的 data 行。
  const wire = audio.toString('utf8').trimStart();
  const isTextWire =
    /json|event-stream/i.test(response.headers.get('content-type') ?? '') ||
    /^(?:\{|(?:data|event):)/.test(wire);
  if (!isTextWire) return { wav: wavOrPcm(audio, sampleRate) };

  const chunks: Buffer[] = [];
  for (const payload of doubaoRecords(wire)) {
    const code = readJsonPath(payload, 'code');
    if (code !== undefined && code !== 0 && code !== 3000 && code !== 20000000) {
      throw new SpeechGatewayError(
        '豆包语音服务返回合成错误',
        speechFailureReason(profile.driver, response.status, code),
      );
    }
    const data = readJsonPath(payload, 'data');
    if (data) chunks.push(decodeAudio(data, 'base64'));
  }
  if (chunks.length === 0) throw new SpeechGatewayError('豆包语音服务未返回音频');
  return { wav: wavOrPcm(Buffer.concat(chunks), sampleRate) };
}

export const doubaoProvider: SpeechProvider = {
  driver: 'doubao_tts',
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl, DOUBAO_BASE_URL),
  isConfigured(profile) {
    const legacy = profile.baseUrl?.includes('/api/v1/tts');
    const apiKey = legacy ? undefined : textValue(profile.apiKey);
    return Boolean(apiKey || (textValue(profile.appId) && textValue(profile.accessToken)));
  },
  async synthesize(req, { fetchImpl }) {
    const { profile } = req;
    const sampleRate = profile.sampleRate ?? DEFAULT_SAMPLE_RATE;
    const legacy = isLegacyDoubao(profile);
    const url = endpoint(
      profile.baseUrl,
      DOUBAO_BASE_URL,
      legacy ? '/api/v1/tts' : '/api/v3/tts/unidirectional',
    );
    const response = legacy
      ? await postLegacyDoubao(req, fetchImpl, url, sampleRate)
      : await postV3Doubao(req, fetchImpl, url, sampleRate);
    return decodeDoubaoPayload(profile, response, await responseBytes(response), sampleRate);
  },
};
