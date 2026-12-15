import { bearer, postJson } from './http-client.js';
import {
  endpoint,
  httpEndpointOrigin,
  responseBytes,
  textValue,
  type SpeechProvider,
} from './types.js';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export const openAiCompatProvider: SpeechProvider = {
  driver: 'openai_compat',
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl, OPENAI_BASE_URL),
  isConfigured: (profile) => Boolean(textValue(profile.apiKey)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const response = await postJson(fetchImpl, {
      url: endpoint(profile.baseUrl, OPENAI_BASE_URL, '/audio/speech'),
      body: {
        model: profile.model || 'tts-1',
        input: text,
        voice: voice || 'alloy',
        speed,
        response_format: 'wav',
      },
      headers: bearer(profile.apiKey),
      signal,
    });
    return { wav: await responseBytes(response) };
  },
};
