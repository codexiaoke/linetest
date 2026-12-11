import { z } from 'zod';
import { IdSchema } from './fields.js';
import { TICKS_PER_SECOND } from './time.js';

/** 语音配置档所用的云端、本机或自定义驱动标识。 */
export const SpeechDriverKindSchema = z.enum([
  'openai_compat',
  'doubao_tts',
  'minimax_tts',
  'dashscope_cosyvoice',
  'azure_speech',
  'elevenlabs_tts',
  'fish_audio',
  'google_tts',
  'mcp_speech',
  'system_say',
  'custom_http',
]);
/** 自定义 HTTP 驱动读取响应音频的编码方式。 */
export const CustomHttpResponseModeSchema = z.enum([
  'binary_wav',
  'pcm_16le',
  'json_base64',
  'json_hex',
]);

const publicSpeechProfileFields = {
  id: IdSchema,
  name: z.string().trim().min(1).max(80),
  driver: SpeechDriverKindSchema,
  voice: z.string().optional(),
  model: z.string().optional(),
  speed: z.number().min(0.5).max(2).optional(),
  baseUrl: z.string().optional(),
  region: z.string().optional(),
  appId: z.string().optional(),
  resourceId: z.string().optional(),
  groupId: z.string().optional(),
  emotion: z.string().optional(),
  language: z.string().optional(),
  responseMode: CustomHttpResponseModeSchema.optional(),
  responseAudioPath: z.string().optional(),
  sampleRate: z.int().min(8_000).max(96_000).optional(),
};

/** 完整语音配置只落盘到本机 config.json，凭据与任意请求参数不得进入工作台快照。 */
export const SpeechProfileSchema = z.strictObject({
  ...publicSpeechProfileFields,
  enabled: z.boolean().default(true),
  apiKey: z.string().optional(),
  accessToken: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  bodyTemplate: z.string().optional(),
  extra: z.record(z.string(), z.json()).optional(),
});

/** 工作台只接收公开字段和主进程计算的状态，误传凭据或任意请求参数时拒绝整个摘要。 */
export const SpeechProfileSummarySchema = z.strictObject({
  ...publicSpeechProfileFields,
  enabled: z.boolean(),
  configured: z.boolean(),
  hasSecret: z.boolean(),
  supportsTimestamps: z.boolean(),
});

/** 配音前替换术语或多音字的读音，规则 ID 在作品词典内唯一。 */
export const PronunciationRuleSchema = z.strictObject({
  id: IdSchema,
  term: z.string().trim().min(1).max(80),
  reading: z.string().trim().min(1).max(120),
  caseSensitive: z.boolean().optional(),
});

/** 新旁白超出原时长时选择顺延后续片段，或保持总长并压缩停顿。 */
export const NarrationRetimeStrategySchema = z.enum(['ripple', 'compress_gaps']);

/** 内置氛围底乐的稳定标识。 */
export const BgmPresetIdSchema = z.enum([
  'cosmic_pad',
  'tech_pulse',
  'minimal_focus',
  'documentary_bass',
  'coastal_breeze',
  'sunset_lofi',
  'ocean_ambience',
]);

/** 内置氛围底乐目录，每款以固定的 16 秒为一轮无缝循环。 */
export const BGM_PRESET_CATALOG: readonly {
  readonly id: BgmPresetId;
  readonly label: string;
  readonly description: string;
  readonly durationTicks: number;
  /** 有固定拍速的底乐同时提供每分钟拍数和每小节拍数。 */
  readonly bpm?: number;
  readonly beatsPerBar?: number;
  /** 纯环境铺底音。 */
  readonly ambience?: boolean;
}[] = [
  {
    id: 'cosmic_pad',
    label: '宇宙氛围',
    description: '舒缓延展的合成音色，适合空间感和系统全景',
    durationTicks: 16 * TICKS_PER_SECOND,
  },
  {
    id: 'tech_pulse',
    label: '科技脉冲',
    description: '规律的电子节拍，适合流程演示和技术拆解',
    bpm: 120,
    beatsPerBar: 4,
    durationTicks: 16 * TICKS_PER_SECOND,
  },
  {
    id: 'minimal_focus',
    label: '极简专注',
    description: '留白充足的轻柔背景，适合密集旁白与代码阅读',
    durationTicks: 16 * TICKS_PER_SECOND,
  },
  {
    id: 'documentary_bass',
    label: '纪实低音',
    description: '沉稳的低频节奏，适合案例回顾与纪实叙述',
    bpm: 120,
    beatsPerBar: 4,
    durationTicks: 16 * TICKS_PER_SECOND,
  },
  {
    id: 'coastal_breeze',
    label: '海风轻律动',
    description: '清亮拨弦搭配柔和低音，适合海边漫步、自驾与航拍',
    durationTicks: 16 * TICKS_PER_SECOND,
    bpm: 120,
    beatsPerBar: 4,
  },
  {
    id: 'sunset_lofi',
    label: '日落微醺',
    description: '温暖电钢七和弦搭配舒缓节拍，适合日落与慢节奏旅行片段',
    durationTicks: 16 * TICKS_PER_SECOND,
    bpm: 90,
    beatsPerBar: 4,
  },
  {
    id: 'ocean_ambience',
    label: '海浪潮汐',
    description: '柔和的双声道海浪起伏，适合铺在海边空镜底层',
    durationTicks: 16 * TICKS_PER_SECOND,
    ambience: true,
  },
];

/** 语音服务驱动标识。 */
export type SpeechDriverKind = z.infer<typeof SpeechDriverKindSchema>;
/** 自定义 HTTP 音频响应编码。 */
export type CustomHttpResponseMode = z.infer<typeof CustomHttpResponseModeSchema>;
/** 校验并补齐默认值后的本机语音配置。 */
export type SpeechProfile = z.infer<typeof SpeechProfileSchema>;
/** 可发送给工作台的语音配置摘要。 */
export type SpeechProfileSummary = z.infer<typeof SpeechProfileSummarySchema>;
/** 单条术语或多音字的读音替换规则。 */
export type PronunciationRule = z.infer<typeof PronunciationRuleSchema>;
/** 旁白重配超出原时长时的排时策略。 */
export type NarrationRetimeStrategy = z.infer<typeof NarrationRetimeStrategySchema>;
/** 可插入音轨的内置底乐标识。 */
export type BgmPresetId = z.infer<typeof BgmPresetIdSchema>;
