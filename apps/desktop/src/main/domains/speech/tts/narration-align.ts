import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { mkdirSync } from 'node:fs';
import {
  TICKS_PER_SECOND,
  type NarrationPayload,
  type NarrationWord,
  type SpeechProfile,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { tightenNarrationWav } from '../../../infra/media/narration-pcm-trim.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { joinNarrationPcm } from '../../../infra/media/wav.js';
import {
  retryOnRateLimit,
  sentenceAudio,
  signalAbortError,
  withSentenceTimeout,
  type GenerateNarrationOptions,
  type NarrationSynthesizer,
} from './narration-archive.js';
import {
  applyPronunciation,
  prepareReadingText,
  redactSecretText,
  SpeechGatewayError,
  synthesizeWithSpeechGateway,
} from './speech-gateway.js';

const SENTENCES = new Intl.Segmenter('zh', { granularity: 'sentence' });
const WORD_SEGMENTS = new Intl.Segmenter('zh', { granularity: 'word' });
/** 具备自然语流上下文能力的云端 TTS 驱动：合理长度内整段一次合成，避免切碎短句打断情绪起伏并叠出死停顿。 */
const PARAGRAPH_PROSODY_DRIVERS = new Set<SpeechProfile['driver']>([
  'minimax_tts',
  'doubao_tts',
  'elevenlabs_tts',
  'dashscope_cosyvoice',
  'fish_audio',
  'openai_compat',
  'azure_speech',
  'google_tts',
]);
const MAX_WHOLE_CLIP_CHARS = 220;

type Reading = ReturnType<typeof applyPronunciation>;

function cacheKey(text: string, voice: string | undefined, options: GenerateNarrationOptions) {
  const { profile, emotion, pitch } = options;
  const speed = options.speed ?? profile?.speed;
  // 注入合成器沿用历史缓存键。配置指纹只用于文件名，缓存文件不存凭据。
  if (profile?.driver === 'mcp_speech')
    return sha256(JSON.stringify([text, voice, undefined, { ...profile, speed: undefined }]));
  if (profile || speed !== undefined || emotion !== undefined || pitch !== undefined) {
    const base: unknown[] = [text, voice, speed, profile];
    if (emotion !== undefined || pitch !== undefined) base.push(emotion, pitch);
    return sha256(JSON.stringify(base));
  }
  return sha256(text + '\0' + (voice ?? 'system-default'));
}

function findHistoricalPhrase(
  old: Map<string, string[]>,
  boundaries: ReadonlySet<number>,
  slice: { text: string; index: number; minLength: number },
): string | undefined {
  // 历史词表可能把多个自然词记为一个短语，如“说明卡”。
  return [...old.keys()].find(
    (key) =>
      key.length > slice.minLength &&
      slice.text.startsWith(key, slice.index) &&
      boundaries.has(slice.index + key.length),
  );
}

/** 先匹配原有词组的位置，再给新增文字分词。相同词按出现顺序领取旧 ID，保留跨片段锚点。 */
function tokenize(text: string, old: Map<string, string[]>) {
  const tokens: { text: string; id: string; weight: number; start: number; end: number }[] = [];
  const segments = [...WORD_SEGMENTS.segment(text)];
  const boundaries = new Set([...segments.map((segment) => segment.index), text.length]);
  for (let i = 0; i < segments.length; i++) {
    const part = segments[i];
    if (!part || !part.segment.trim()) continue;
    let token = part.segment;
    const phrase = old.has(token)
      ? undefined
      : findHistoricalPhrase(old, boundaries, { text, index: part.index, minLength: token.length });
    if (phrase) {
      token = phrase;
      while ((segments[i + 1]?.index ?? Infinity) < part.index + token.length) i++;
    }
    const ids = old.get(token);
    const id = ids?.shift() ?? randomUUID();
    if (ids && !ids.length) old.delete(token);
    tokens.push({
      id,
      text: token,
      weight: part.isWordLike ? [...token].length : 2,
      start: part.index,
      end: part.index + token.length,
    });
  }
  return tokens;
}

/** 替换词内部按字符位置插值，原词两端对应到完整读音的两端。 */
function readingOffset(offset: number, substitutions: Reading['substitutions']) {
  let shift = 0;
  for (const { start, end, readingStart, readingEnd } of substitutions) {
    if (offset < start) break;
    if (offset < end)
      return readingStart + ((offset - start) / (end - start)) * (readingEnd - readingStart);
    shift = readingEnd - end;
  }
  return offset + shift;
}

/** 用服务返回的原文或朗读文本定位时间边界，缺少的标点与空格从邻近边界插值。 */
function nativeTiming(text: string, words: NarrationWord[], duration: number) {
  const points = [{ offset: 0, tick: 0 }];
  let offset = 0;
  let cursor = 0;
  for (const word of words) {
    const fragment = word.text.trim();
    const index = text.indexOf(fragment, offset);
    if (!fragment || index < 0 || word.startTick < cursor || word.endTick > duration + 1) return;
    offset = index + fragment.length;
    cursor = Math.min(word.endTick, duration);
    points.push(
      { offset: index, tick: Math.min(word.startTick, cursor) },
      { offset, tick: cursor },
    );
  }
  if (!words.length) return;
  points.push({ offset: text.length, tick: duration });
  return (position: number, end: boolean) => {
    const upper = points.findIndex((point) =>
      end ? point.offset >= position : point.offset > position,
    );
    const left = points[upper - 1];
    const right = points[upper];
    if (!left || !right) return right?.tick ?? duration;
    const ratio = (position - left.offset) / (right.offset - left.offset);
    return Math.round(left.tick + ratio * (right.tick - left.tick));
  };
}

interface AlignSentenceInput {
  text: string;
  reading: Reading;
  native: NarrationWord[];
  start: number;
  end: number;
  old: Map<string, string[]>;
}

function alignSentence(input: AlignSentenceInput): NarrationWord[] {
  const { text, reading, native, start, end, old } = input;
  const tokens = tokenize(text, old);
  const duration = end - start;
  const available = duration - tokens.length;
  if (available < 0) throw new Error('配音样本过短，无法生成有序词时间');
  const readingTiming = nativeTiming(reading.readingText, native, duration);
  const timing = readingTiming
    ? (offset: number, isEnd: boolean) =>
        readingTiming(readingOffset(offset, reading.substitutions), isEnd)
    : nativeTiming(text, native, duration);
  const total = tokens.reduce((sum, token) => sum + token.weight, 0);
  let weight = 0;
  let cursor = start;
  return tokens.map((token, index) => {
    weight += token.weight;
    const limit = end - (tokens.length - index - 1);
    const startTick = timing
      ? Math.min(limit - 1, Math.max(cursor, start + timing(token.start, false)))
      : cursor;
    const endTick = timing
      ? Math.min(limit, Math.max(startTick + 1, start + timing(token.end, true)))
      : start + index + 1 + Math.round((available * weight) / total);
    cursor = endTick;
    return { id: token.id, text: token.text, startTick, endTick };
  });
}

function createRedactedExtensionError(profile: SpeechProfile): Error {
  // 扩展的底层异常可能包含已保存凭据，不挂接原始 cause。
  return new Error(redactSecretText('语音合成失败，请检查合成器配置', profile));
}

async function runInjectedSynthesizer(
  injected: NarrationSynthesizer,
  input: {
    text: string;
    voice: string | undefined;
    profile: SpeechProfile | undefined;
    callSignal: AbortSignal | undefined;
  },
) {
  const { text, voice, profile, callSignal } = input;
  if (callSignal?.aborted) throw signalAbortError(callSignal);
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    const response = Promise.resolve(
      callSignal ? injected(text, voice, callSignal) : injected(text, voice),
    );
    if (!callSignal) return await response;
    // 避免取消竞态胜出后，忽略信号的底层合成器迟到拒绝引发未捕获异常。
    response.catch(() => {});
    // 兼容旧扩展未消费 signal 的情况：取消或超时后立即退出等待，不再消费其返回值。
    const cancelled = new Promise<never>((_, reject) => {
      listener = addAbortListener(callSignal, () => reject(signalAbortError(callSignal)));
    });
    return await Promise.race([response, cancelled]);
  } catch (error) {
    if (!profile || callSignal?.aborted) throw error;
    throw createRedactedExtensionError(profile);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

function createSentenceSynthesizer(
  options: GenerateNarrationOptions,
  injected: NarrationSynthesizer | undefined,
) {
  const { profile, speed, emotion, pitch } = options;
  const voice = options.voice ?? profile?.voice;
  if (injected) {
    const synthesize = (text: string, callSignal?: AbortSignal) =>
      runInjectedSynthesizer(injected, { text, voice, profile, callSignal });
    return { voice, synthesize };
  }
  // 即使存在历史句缓存，也不能让缺少服务的合成请求悄悄成功。
  if (!profile) {
    throw new SpeechGatewayError('尚未配置配音服务，请先在「设置 → 配音」配置真实配音服务。');
  }
  const synthesize = (text: string, callSignal?: AbortSignal) =>
    retryOnRateLimit(
      () =>
        synthesizeWithSpeechGateway(
          { text, profile, voice, speed, emotion, pitch, signal: callSignal },
          options.gateway,
        ),
      callSignal,
      options.gateway?.rateLimitDelaysMs,
    );
  return { voice, synthesize };
}

function buildOldWordMap(words: readonly NarrationWord[]): Map<string, string[]> {
  const old = new Map<string, string[]>();
  for (const word of words) {
    const key = prepareReadingText(word.text).normalize('NFC');
    const ids = old.get(key) ?? [];
    ids.push(word.id);
    old.set(key, ids);
  }
  return old;
}

export interface AssembleNarrationInput {
  directory: string;
  displayText: string;
  original: NarrationPayload;
  options: GenerateNarrationOptions;
  injected?: NarrationSynthesizer | undefined;
}

interface AssembledPart {
  bytes: Buffer;
  pcm: Awaited<ReturnType<typeof sentenceAudio>>['pcm'];
  words: NarrationWord[];
  text: string;
  reading: Reading;
}

function finalizeAssembledNarration(
  parts: readonly AssembledPart[],
  originalWords: readonly NarrationWord[],
) {
  const first = parts[0];
  if (!first) throw new Error('旁白文本为空');
  const bytes = parts.length === 1 ? first.bytes : joinNarrationPcm(parts.map((p) => p.pcm));
  const old = buildOldWordMap(originalWords);
  let frames = 0;
  let durationTicks = 0;
  const words = parts.flatMap(({ pcm, text, reading, words: native }) => {
    const start = durationTicks;
    frames += pcm.frames;
    durationTicks = Math.round((frames * TICKS_PER_SECOND) / pcm.sampleRate);
    return alignSentence({ text, reading, native, start, end: durationTicks, old });
  });
  return { bytes, durationTicks, words };
}

function splitSynthesisUnits(
  display: string,
  profile: SpeechProfile | undefined,
  injected: NarrationSynthesizer | undefined,
): string[] {
  const whole = !injected && profile && PARAGRAPH_PROSODY_DRIVERS.has(profile.driver);
  if (whole && display.length <= MAX_WHOLE_CLIP_CHARS) return [display];
  return [...SENTENCES.segment(display)].map((s) => s.segment.trim()).filter(Boolean);
}

type UnitSynthesizer = ReturnType<typeof createSentenceSynthesizer>['synthesize'];

async function synthesizeAlignedUnit(input: {
  directory: string;
  text: string;
  voice: string | undefined;
  options: GenerateNarrationOptions;
  shouldTighten: boolean;
  synthesize: UnitSynthesizer;
}): Promise<AssembledPart> {
  const { directory, text, voice, options, shouldTighten, synthesize } = input;
  const { pronunciationDict, signal, sentenceTimeoutMs } = options;
  if (signal?.aborted) throw signalAbortError(signal);
  const reading = applyPronunciation(text, pronunciationDict);
  const key = cacheKey(reading.readingText, voice, options);
  const { callSignal, clear } = withSentenceTimeout(signal, sentenceTimeoutMs);
  try {
    const rawAudio = await sentenceAudio({
      directory,
      key,
      freshTake: options.freshTake,
      text,
      reading: reading.readingText,
      synthesize: () => synthesize(reading.readingText, callSignal),
      signal: callSignal,
    });
    if (callSignal?.aborted) throw signalAbortError(callSignal);
    const audio = shouldTighten ? tightenNarrationWav(rawAudio.bytes, rawAudio.words) : rawAudio;
    return { ...audio, text, reading };
  } finally {
    clear();
  }
}

/** 合成、缓存并组装整段旁白 WAV；云端情感驱动在合理长度内整段一次合成并自动收紧死停顿，保留连贯语气。 */
export async function assembleNarration(input: AssembleNarrationInput) {
  const { directory, displayText, original, options, injected } = input;
  const { profile, signal, onSentenceComplete } = options;
  const display = prepareReadingText(displayText).normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!display) throw new Error('旁白文本为空');
  if (profile && !profile.enabled) throw new Error('语音配置已停用');
  if (signal?.aborted) throw signalAbortError(signal);
  const { voice, synthesize } = createSentenceSynthesizer(options, injected);
  mkdirSync(workPath(directory, '.linetest/tts-cache'), { recursive: true });
  const shouldTighten = Boolean(!injected && profile && profile.driver !== 'mcp_speech');
  const parts: AssembledPart[] = [];
  for (const text of splitSynthesisUnits(display, profile, injected)) {
    parts.push(
      await synthesizeAlignedUnit({ directory, text, voice, options, shouldTighten, synthesize }),
    );
    onSentenceComplete?.();
  }
  return finalizeAssembledNarration(parts, original.words);
}
