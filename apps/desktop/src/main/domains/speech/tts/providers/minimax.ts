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

const MINIMAX_CORE_EMOTIONS = new Set([
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'calm',
]);
const MINIMAX_LEGACY_EMOTIONS = new Set(['fluent', 'whisper']);
const MINIMAX_EMOTION_ALIASES: Readonly<Record<string, string>> = {
  excited: 'happy',
  cheerful: 'happy',
  upbeat: 'happy',
  enthusiastic: 'happy',
  energetic: 'happy',
  urgent: 'fearful',
  tense: 'fearful',
  anxious: 'fearful',
  warning: 'angry',
  serious: 'calm',
  neutral: 'calm',
  confident: 'calm',
  shocked: 'surprised',
  curious: 'surprised',
};

/** 归一化导演或配置档传入的情感词；speech-2.8 系列仅透传官方支持的 7 种情感，其余映射或安全省略，避免 2013 参数报错。 */
function resolveMiniMaxEmotion(raw: string | undefined, model: string): string | undefined {
  const key = raw?.trim().toLowerCase();
  if (!key || key === 'auto') return undefined;
  const mapped = MINIMAX_EMOTION_ALIASES[key] ?? key;
  if (MINIMAX_CORE_EMOTIONS.has(mapped)) return mapped;
  if (MINIMAX_LEGACY_EMOTIONS.has(mapped) && !model.startsWith('speech-2.8')) return mapped;
  return undefined;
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
    const { text, profile, voice, speed, emotion, pitch, signal } = req;
    const sampleRate = profile.sampleRate ?? 32_000;
    const model = profile.model || 'speech-2.8-hd';
    const resolvedEmotion = resolveMiniMaxEmotion(emotion ?? profile.emotion, model);
    const url = miniMaxUrl(profile);
    if (profile.groupId) url.searchParams.set('GroupId', profile.groupId);
    const response = await postJson(fetchImpl, {
      url,
      body: {
        text,
        model,
        stream: false,
        output_format: 'hex',
        voice_setting: {
          voice_id: voice || 'female-shaonv',
          speed,
          ...(pitch !== undefined && pitch !== 0 ? { pitch } : {}),
          ...(resolvedEmotion ? { emotion: resolvedEmotion } : {}),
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
