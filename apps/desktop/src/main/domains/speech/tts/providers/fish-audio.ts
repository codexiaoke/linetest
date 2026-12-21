import { bearer, postJson } from './http-client.js';
import {
  endpoint,
  httpEndpointOrigin,
  responseBytes,
  textValue,
  type SpeechProvider,
} from './types.js';

const FISH_BASE_URL = 'https://api.fish.audio/v1';

/**
 * Fish Audio 流式输出时无法预知样本数，会给标准 PCM 头写入一对固定占位值。
 * 仅在 HTTP 正常读完后按实际长度回填，声道、位深和采样帧完整性仍由网关统一校验。
 */
function finalizeFishWav(wav: Buffer): Buffer {
  const streamingDataSize = 0xffffff00;
  if (
    wav.length >= 44 &&
    wav.toString('latin1', 0, 4) === 'RIFF' &&
    wav.toString('latin1', 8, 16) === 'WAVEfmt ' &&
    wav.readUInt32LE(16) === 16 &&
    wav.readUInt16LE(20) === 1 &&
    wav.toString('latin1', 36, 40) === 'data' &&
    wav.readUInt32LE(4) === streamingDataSize + 36 &&
    wav.readUInt32LE(40) === streamingDataSize
  ) {
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.writeUInt32LE(wav.length - 44, 40);
  }
  return wav;
}

export const fishAudioProvider: SpeechProvider = {
  driver: 'fish_audio',
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl, FISH_BASE_URL),
  isConfigured: (profile) => Boolean(textValue(profile.apiKey)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const response = await postJson(fetchImpl, {
      url: endpoint(profile.baseUrl, FISH_BASE_URL, '/tts'),
      body: {
        text,
        reference_id: voice || undefined,
        format: 'wav',
        sample_rate: profile.sampleRate,
        prosody: { speed },
      },
      headers: { ...bearer(profile.apiKey), ...(profile.model ? { model: profile.model } : {}) },
      signal,
    });
    return { wav: finalizeFishWav(await responseBytes(response)) };
  },
};
