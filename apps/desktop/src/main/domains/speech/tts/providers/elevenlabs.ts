import { TICKS_PER_SECOND, type NarrationWord } from '@linetest/contracts';
import { postJson } from './http-client.js';
import {
  decodeAudio,
  DEFAULT_SAMPLE_RATE,
  endpoint,
  httpEndpointOrigin,
  readJsonPath,
  textValue,
  wavOrPcm,
  type SpeechProvider,
} from './types.js';

const ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io/v1';
const WORD_SEGMENTS = new Intl.Segmenter('zh', { granularity: 'word' });

interface AlignmentArrays {
  chars: string[];
  starts: unknown[];
  ends: unknown[];
  indices: number[];
}

function parseAlignmentArrays(alignment: unknown): AlignmentArrays | undefined {
  const chars = readJsonPath(alignment, 'characters');
  const starts = readJsonPath(alignment, 'character_start_times_seconds');
  const ends = readJsonPath(alignment, 'character_end_times_seconds');
  const valid =
    Array.isArray(chars) &&
    Array.isArray(starts) &&
    Array.isArray(ends) &&
    chars.length === starts.length &&
    chars.length === ends.length &&
    chars.every((value): value is string => typeof value === 'string' && value.length > 0);
  if (!valid) return undefined;
  const indices: number[] = [];
  for (const [index, ch] of chars.entries()) {
    for (let unit = 0; unit < ch.length; unit++) indices.push(index);
  }
  return { chars, starts, ends, indices };
}

function validSecondsRange(start: unknown, end: unknown): [number, number] | undefined {
  if (typeof start !== 'number' || typeof end !== 'number') return undefined;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    return undefined;
  }
  return [start, end];
}

/** ElevenLabs 字符偏移按 UTF-16 对应分词，保留多语言词组并把秒换算为整数刻度。 */
function elevenWords(alignment: unknown): NarrationWord[] {
  const arrays = parseAlignmentArrays(alignment);
  if (!arrays) return [];
  let cursor = 0;
  const words: NarrationWord[] = [];
  for (const { segment, index, isWordLike } of WORD_SEGMENTS.segment(arrays.chars.join(''))) {
    if (!isWordLike) continue;
    const first = arrays.indices[index];
    const last = arrays.indices[index + segment.length - 1];
    if (first === undefined || last === undefined) continue;
    const seconds = validSecondsRange(arrays.starts[first], arrays.ends[last]);
    if (!seconds) continue;
    const startTick = Math.max(cursor, Math.round(seconds[0] * TICKS_PER_SECOND));
    const endTick = Math.round(seconds[1] * TICKS_PER_SECOND);
    if (!Number.isSafeInteger(endTick) || endTick <= startTick) continue;
    words.push({ id: 'eleven-' + words.length, text: segment, startTick, endTick });
    cursor = endTick;
  }
  return words;
}

export const elevenlabsProvider: SpeechProvider = {
  driver: 'elevenlabs_tts',
  supportsTimestamps: true,
  endpointOrigin: (profile) => httpEndpointOrigin(profile.baseUrl, ELEVENLABS_BASE_URL),
  isConfigured: (profile) => Boolean(textValue(profile.apiKey)),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const url = endpoint(
      profile.baseUrl,
      ELEVENLABS_BASE_URL,
      `/text-to-speech/${encodeURIComponent(voice || '21m00Tcm4TlvDq8ikWAM')}/with-timestamps`,
    );
    url.searchParams.set('output_format', 'pcm_24000');
    const response = await postJson(fetchImpl, {
      url,
      body: {
        text,
        model_id: profile.model || 'eleven_multilingual_v2',
        language_code: profile.language,
        voice_settings: { speed },
      },
      headers: { 'xi-api-key': profile.apiKey ?? '' },
      signal,
    });
    const payload: unknown = await response.json();
    const wav = wavOrPcm(
      decodeAudio(readJsonPath(payload, 'audio_base64'), 'base64'),
      DEFAULT_SAMPLE_RATE,
    );
    const words = elevenWords(
      readJsonPath(payload, 'alignment') ?? readJsonPath(payload, 'normalized_alignment'),
    );
    return words.length ? { wav, words } : { wav };
  },
};
