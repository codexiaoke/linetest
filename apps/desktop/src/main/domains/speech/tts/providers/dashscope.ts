import { speechFailureReason } from '../speech-failure.js';
import { bearer, postJson } from './http-client.js';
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
} from './types.js';

const DASHSCOPE_BASE_URL = 'https://dashscope.aliyuncs.com';

export const dashscopeProvider: SpeechProvider = {
  driver: 'dashscope_cosyvoice',
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl, DASHSCOPE_BASE_URL),
  isConfigured: (profile) => Boolean(textValue(profile.apiKey)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const sampleRate = profile.sampleRate ?? DEFAULT_SAMPLE_RATE;
    const url = endpoint(
      profile.baseUrl,
      DASHSCOPE_BASE_URL,
      '/api/v1/services/audio/tts/SpeechSynthesizer',
    );
    const response = await postJson(fetchImpl, {
      url,
      body: {
        model: profile.model || 'cosyvoice-v3-flash',
        input: {
          text,
          voice: voice || 'longanyang',
          format: 'wav',
          sample_rate: sampleRate,
          rate: speed,
        },
      },
      headers: bearer(profile.apiKey),
      signal,
    });
    if (!response.headers.get('content-type')?.includes('json')) {
      return { wav: wavOrPcm(await responseBytes(response), sampleRate) };
    }
    const payload: unknown = await response.json();
    const data = readJsonPath(payload, 'output.audio.data');
    if (data) return { wav: wavOrPcm(decodeAudio(data, 'base64'), sampleRate) };
    const audioUrl = textValue(readJsonPath(payload, 'output.audio.url'));
    if (!audioUrl) {
      throw new SpeechGatewayError(
        'DashScope 未返回合成音频',
        speechFailureReason(profile.driver, response.status, readJsonPath(payload, 'code')),
      );
    }
    const download = endpoint(audioUrl);
    // 阿里云历史响应可使用 HTTP 签名链接；存储域名改用 TLS，下载不携带请求头。
    if (download.origin !== url.origin) {
      if (download.port || !/^[\w-]+\.oss-[\w-]+\.aliyuncs\.com$/.test(download.hostname)) {
        throw new SpeechGatewayError('DashScope 返回的音频下载地址不受信任');
      }
      download.protocol = 'https:';
    }
    const audio = await fetchImpl(download, { redirect: 'error', ...(signal ? { signal } : {}) });
    return { wav: wavOrPcm(await responseBytes(audio), sampleRate) };
  },
};
