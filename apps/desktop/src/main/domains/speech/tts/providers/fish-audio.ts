import { bearer, postJson } from './http-client.js';
import {
  endpoint,
  httpEndpointOrigin,
  responseBytes,
  textValue,
  type SpeechProvider,
} from './types.js';

const FISH_BASE_URL = 'https://api.fish.audio/v1';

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
    return { wav: await responseBytes(response) };
  },
};
