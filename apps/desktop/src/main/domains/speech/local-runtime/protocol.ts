import type { SpeechRecognitionLanguage } from '@linetest/contracts';
import { z } from 'zod';

/** 文件路径均由主进程在授权目录内解析。识别与合成分别使用工作器的两份缓存。 */
export interface AsrSettings {
  architecture: 'sensevoice' | 'paraformer';
  tokens: string;
  model: string;
  language?: SpeechRecognitionLanguage;
  vadModel?: string;
  punctModel?: string;
  numThreads?: number;
}

/** 仅支持词典前端，不允许通过设置引入 dataDir。 */
export type TtsSettings = {
  tokens: string;
  lexicon?: string;
  dictDir?: string;
  ruleFsts?: string;
  numThreads?: number;
} & (
  | { architecture: 'kokoro'; model: string; voices: string }
  | { architecture: 'matcha'; model: string; vocoder: string }
  | { architecture: 'zipvoice'; encoder: string; decoder: string; vocoder: string }
  | { architecture: 'vits'; model: string }
);

/** 可在同一请求内按实际路径加载模型，避免单独加载与推理之间被其他任务换模。 */
export interface TranscribeRequest {
  wavPath: string;
  asr?: AsrSettings;
}
export interface SynthesizeRequest {
  outputWavPath: string;
  text: string;
  speed?: number;
  sid?: number;
  tts?: TtsSettings;
  refAudioPath?: string;
  refText?: string;
}

const key = z.string().nullable();
const timed = z.object({ startMs: z.number(), endMs: z.number(), text: z.string() });
const sampleRate = z.int().positive();
const durationMs = z.int().nonnegative();

/** 协议结果与 id、ok 同级，校验后去掉信封和所有未知字段。 */
export const replies = {
  ping: z.object({ loaded: z.object({ asr: key, tts: key }) }),
  empty: z.object({}),
  loadTts: z.object({ sampleRate, numSpeakers: z.int().nonnegative() }),
  transcribe: z.object({
    durationMs,
    segments: z.array(timed.extend({ words: z.array(timed).default([]) })),
  }),
  synthesize: z.object({ sampleRate, durationMs, outputWavPath: z.string().min(1) }),
};
