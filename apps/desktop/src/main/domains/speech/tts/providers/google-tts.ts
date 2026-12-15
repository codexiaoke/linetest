import { bearer, postJson } from './http-client.js';
import {
  decodeAudio,
  DEFAULT_SAMPLE_RATE,
  endpoint,
  httpEndpointOrigin,
  readJsonPath,
  textValue,
  voiceLanguage,
  wavOrPcm,
  type SpeechProvider,
} from './types.js';

const GOOGLE_BASE_URL = 'https://texttospeech.googleapis.com/v1';

export const googleTtsProvider: SpeechProvider = {
  driver: 'google_tts',
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl, GOOGLE_BASE_URL),
  isConfigured: (profile) => Boolean(textValue(profile.apiKey) || textValue(profile.accessToken)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const sampleRate = profile.sampleRate ?? DEFAULT_SAMPLE_RATE;
    const url = endpoint(profile.baseUrl, GOOGLE_BASE_URL, '/text:synthesize');
    const name = voice || profile.model || 'cmn-CN-Wavenet-A';
    const response = await postJson(fetchImpl, {
      url,
      body: {
        input: { text },
        voice: { languageCode: profile.language || voiceLanguage(name) || 'cmn-CN', name },
        audioConfig: {
          audioEncoding: 'LINEAR16',
          sampleRateHertz: sampleRate,
          speakingRate: speed,
        },
      },
      headers: {
        ...bearer(profile.accessToken),
        ...(profile.apiKey ? { 'X-Goog-Api-Key': profile.apiKey } : {}),
      },
      signal,
    });
    const payload: unknown = await response.json();
    return {
      wav: wavOrPcm(decodeAudio(readJsonPath(payload, 'audioContent'), 'base64'), sampleRate),
    };
  },
};
