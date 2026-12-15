import type { SpeechProfile } from '@linetest/contracts';
import { speechFailureReason } from '../speech-failure.js';
import { bearer, postJson } from './http-client.js';
import {
  decodeAudio,
  endpoint,
  readJsonPath,
  SpeechGatewayError,
  textValue,
  wavOrPcm,
  type SpeechProvider,
} from './types.js';

// 新档显式写入国内站，未标站点的旧档继续请求海外站。端点校验与合成共用解析规则。
function miniMaxUrl(profile: SpeechProfile): URL {
  const base = profile.site === 'cn' ? 'https://api.minimaxi.com/v1' : 'https://api.minimax.io/v1';
  return endpoint(profile.baseUrl, base, '/t2a_v2');
}

export const minimaxProvider: SpeechProvider = {
  driver: 'minimax_tts',
  endpointOrigin(profile) {
    try {
      return miniMaxUrl(profile).origin;
    } catch {
      return undefined;
    }
  },
  isConfigured: (profile) => Boolean(textValue(profile.apiKey)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const sampleRate = profile.sampleRate ?? 32_000;
    const url = miniMaxUrl(profile);
    if (profile.groupId) url.searchParams.set('GroupId', profile.groupId);
    const response = await postJson(fetchImpl, {
      url,
      body: {
        text,
        model: profile.model || 'speech-2.8-hd',
        stream: false,
        output_format: 'hex',
        voice_setting: {
          voice_id: voice || 'female-shaonv',
          speed,
          ...(profile.emotion ? { emotion: profile.emotion } : {}),
        },
        audio_setting: { format: 'wav', sample_rate: sampleRate, channel: 1 },
      },
      headers: bearer(profile.apiKey),
      signal,
    });
    const payload: unknown = await response.json();
    const code = readJsonPath(payload, 'base_resp.status_code');
    if (code !== undefined && code !== 0) {
      throw new SpeechGatewayError(
        'MiniMax 返回合成错误',
        speechFailureReason(profile.driver, response.status, code),
      );
    }
    return { wav: wavOrPcm(decodeAudio(readJsonPath(payload, 'data.audio'), 'hex'), sampleRate) };
  },
};
