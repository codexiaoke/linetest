import { z } from 'zod';
import { TICKS_PER_SECOND, type PluginStatusSummary } from '@linetest/contracts';
import type { SpeechPlugin } from '@linetest/plugin-sdk';
import { mediaMime } from '../../media/index.js';
import { publicBaseUrl } from '../http-media.js';
import {
  OPENAI_SPEECH_PLUGIN_ID,
  stringSetting,
  type FetchImpl,
  type PluginSettings,
  type StoredPlugins,
} from '../plugin-ids.js';

export const TRANSCRIPTIONS_PATH = '/audio/transcriptions';

export function speechBaseUrl(settings: PluginSettings | undefined): string {
  return (stringSetting(settings, 'baseUrl') || 'https://api.openai.com/v1').replace(/\/+$/, '');
}

/** 与配音配置档一致，凭据只绑定实际请求的协议、主机和有效端口，默认地址也参与比较。 */
export function speechOrigin(settings: PluginSettings): string | undefined {
  const base = publicBaseUrl(speechBaseUrl(settings));
  return base ? new URL(base + TRANSCRIPTIONS_PATH).origin : undefined;
}

/** 只传递 HTTP 状态码，不保留响应正文或请求头。 */
export class RecognitionHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? '语音识别鉴权失败' : '语音识别服务返回错误');
  }
}

/** 将云端返回的秒数换算为单调的词级刻度，句段时间仅用于归组，不裁剪跨界词。 */
function parseAlignedWords(payload: unknown) {
  const { words, segments } = z
    .object({
      // 兼容只提供词表或没有有效句段时间的服务。
      segments: z
        .array(z.object({ start: z.number().nonnegative(), end: z.number().nonnegative() }))
        .catch([]),
      words: z
        .array(
          z.object({
            word: z.string(),
            start: z.number().nonnegative(),
            end: z.number().nonnegative(),
          }),
        )
        .default([]),
    })
    .parse(payload);
  const ranges = segments.filter(({ start, end }) => end > start).sort((a, b) => a.start - b.start);
  // 用相邻句段间隙的中点划界。词按中点就近归属，跨界或落在空隙里的词也只保留一次。
  const boundaries = ranges
    .slice(1)
    .map(({ start }, i) =>
      Math.round((((ranges[i]?.end ?? start) + start) * TICKS_PER_SECOND) / 2),
    );
  let segmentIndex = 0;
  let cursor = 0;
  return words.flatMap((item, index) => {
    const text = item.word.trim();
    if (!text) return [];
    const startTick = Math.max(cursor, Math.round(item.start * TICKS_PER_SECOND));
    const endTick = Math.max(startTick + 1, Math.round(item.end * TICKS_PER_SECOND));
    cursor = endTick;
    const midpointTick = (startTick + endTick) / 2;
    let boundaryTick = boundaries[segmentIndex];
    while (boundaryTick !== undefined && midpointTick >= boundaryTick) {
      segmentIndex++;
      boundaryTick = boundaries[segmentIndex];
    }
    return [
      {
        id: 'asr-' + index,
        text,
        startTick,
        endTick,
        ...(ranges.length > 0 && { segmentIndex }),
      },
    ];
  });
}

/** 根据 OpenAI 兼容语音接口构建 SpeechPlugin，支持 TTS 合成与 Whisper 词级对齐。 */
export function createOpenAiSpeechPlugin(
  rawSettings: PluginSettings | undefined,
  fetchImpl: FetchImpl,
): SpeechPlugin {
  const baseUrl = speechBaseUrl(rawSettings);
  const apiKey = stringSetting(rawSettings, 'apiKey');
  const ttsModel = stringSetting(rawSettings, 'ttsModel') || 'gpt-4o-mini-tts';
  const voice = stringSetting(rawSettings, 'voice') || 'alloy';
  const asrModel = stringSetting(rawSettings, 'asrModel') || 'whisper-1';

  return {
    id: OPENAI_SPEECH_PLUGIN_ID,
    kind: 'speech',
    tools: [],
    async synthesize(text, signal) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = 'Bearer ' + apiKey;
      const response = await fetchImpl(baseUrl + '/audio/speech', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: ttsModel,
          voice,
          input: text,
          response_format: 'wav',
        }),
        signal,
      });
      if (!response.ok) throw new Error(`语音插件合成失败 (${response.status})`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        audio: { filename: 'speech.wav', kind: 'audio', bytes },
        words: [],
      };
    },
    async align(audio, signal) {
      const form = new FormData();
      const copy = new Uint8Array(audio.bytes.byteLength);
      copy.set(audio.bytes);
      form.append(
        'file',
        new Blob([copy.buffer], { type: mediaMime(audio.filename) }),
        audio.filename,
      );
      form.append('model', asrModel);
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('timestamp_granularities[]', 'segment');
      const headers: Record<string, string> = {};
      if (apiKey) headers.authorization = 'Bearer ' + apiKey;
      const response = await fetchImpl(baseUrl + TRANSCRIPTIONS_PATH, {
        method: 'POST',
        headers,
        body: form,
        signal,
        // 录音的同意仅对当前服务有效，禁止跟随任何重定向。
        redirect: 'manual',
      });
      if (response.status >= 300 && response.status < 400)
        throw new Error('识别服务返回重定向，已拒绝转发录音');
      if (!response.ok) throw new RecognitionHttpError(response.status);
      return parseAlignedWords(await response.json());
    },
  };
}

/** 构造 OpenAI 兼容云端语音对齐插件的脱敏摘要。 */
export function summarizeOpenAiSpeech(cfg: StoredPlugins[string] | undefined): PluginStatusSummary {
  const settings = cfg?.settings;
  const hasApiKey = Boolean(stringSetting(settings, 'apiKey'));
  const baseUrl = stringSetting(settings, 'baseUrl');
  const safeBaseUrl = publicBaseUrl(baseUrl);
  const ttsModel = stringSetting(settings, 'ttsModel');
  const voice = stringSetting(settings, 'voice');
  const asrModel = stringSetting(settings, 'asrModel');
  return {
    id: OPENAI_SPEECH_PLUGIN_ID,
    name: 'OpenAI 兼容语音对齐（ASR）',
    kind: 'speech',
    description: '接入 OpenAI 或任意兼容 Whisper 服务，为自录口播与音频素材生成词级字幕时间戳。',
    enabled: Boolean(cfg?.enabled),
    configured: (hasApiKey && !baseUrl) || Boolean(safeBaseUrl),
    publicSettings: {
      ...(safeBaseUrl ? { baseUrl: safeBaseUrl } : {}),
      ...(ttsModel ? { ttsModel } : {}),
      ...(voice ? { voice } : {}),
      ...(asrModel ? { asrModel } : {}),
    },
    hasSecret: hasApiKey,
    tools: [],
  };
}
