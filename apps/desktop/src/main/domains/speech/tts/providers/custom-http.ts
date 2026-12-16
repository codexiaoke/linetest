import type { SpeechProfile } from '@linetest/contracts';
import { postRequest } from './http-client.js';
import {
  decodeAudio,
  DEFAULT_SAMPLE_RATE,
  endpoint,
  httpEndpointOrigin,
  pcm16ToWav,
  readJsonPath,
  responseBytes,
  SpeechGatewayError,
  textValue,
  wavOrPcm,
  type SpeechProvider,
  type SpeechSynthesisResult,
} from './types.js';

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

async function decodeCustomResponse(
  profile: SpeechProfile,
  response: Response,
  sampleRate: number,
): Promise<SpeechSynthesisResult> {
  const mode = profile.responseMode ?? 'binary_wav';
  if (mode === 'binary_wav') return { wav: await responseBytes(response) };
  if (mode === 'pcm_16le') return { wav: pcm16ToWav(await responseBytes(response), sampleRate) };
  const payload: unknown = await response.json();
  const audio = readJsonPath(payload, profile.responseAudioPath ?? 'audio');
  return {
    wav: wavOrPcm(decodeAudio(audio, mode === 'json_hex' ? 'hex' : 'base64'), sampleRate),
  };
}

export const customHttpProvider: SpeechProvider = {
  driver: 'custom_http',
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl),
  isConfigured: (profile) => Boolean(textValue(profile.baseUrl)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const sampleRate = profile.sampleRate ?? DEFAULT_SAMPLE_RATE;
    const headers = new Headers(profile.headers);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const values = {
      text,
      voice,
      speed,
      model: profile.model ?? '',
      language: profile.language ?? '',
      emotion: req.emotion ?? profile.emotion ?? '',
    };
    const json = /(?:\/|\+)json(?:\s*;|$)/i.test(headers.get('Content-Type') ?? '');
    const matchesJson = /^\s*[[{]/u.test(profile.bodyTemplate ?? '');
    const body =
      profile.bodyTemplate === undefined
        ? JSON.stringify(values)
        : customBody(profile.bodyTemplate, values, json || matchesJson);
    const response = await postRequest(fetchImpl, {
      url: endpoint(profile.baseUrl),
      body,
      headers,
      signal,
    });
    return decodeCustomResponse(profile, response, sampleRate);
  },
};
