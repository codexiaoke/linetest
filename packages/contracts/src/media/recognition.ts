import { z } from 'zod';
import { TickRangeSchema, TickSchema } from '../shared/time.js';

/** Linetest 本地语音识别 MCP 协议版本标识。 */
export const ASR_PROTOCOL_VERSION = 'linetest-asr/1' as const;

/** 本地语音识别 MCP 工具的默认名称。 */
export const DEFAULT_ASR_MCP_TOOL_NAME = 'transcribe_audio' as const;

/** 云端、本地 MCP 和离线模型分别选择，不得自动切换识别方式。 */
export const SpeechRecognitionDriverSchema = z.enum(['openai_plugin', 'mcp', 'local_model']);

/** 语音识别语言提示：中文、英文或自动检测（缺省 auto）。 */
export const SpeechRecognitionLanguageSchema = z.enum(['zh', 'en', 'auto']);

/**
 * 本机持久化的语音识别配置（保存在 `~/.linetest/config.json`，不得直接透传给渲染进程）：
 * - `openai_plugin`：沿用 plugins.openai_speech 的识别配置（缺省值，保证旧配置零迁移）；
 * - `mcp`：接入符合 `linetest-asr/1` 协议的本地 stdio MCP 服务；`args` 可含敏感标志，下发快照前须脱敏。
 */
export const SpeechRecognitionConfigSchema = z.discriminatedUnion('driver', [
  z.strictObject({
    driver: z.literal('openai_plugin'),
  }),
  z.strictObject({
    driver: z.literal('mcp'),
    /** 启动本地 stdio MCP 服务的命令路径或可执行文件名；空字符串表示尚未配置。 */
    command: z
      .string()
      .default('')
      .refine((value) => !value.includes('\u0000'), '启动命令不能包含空字节'),
    /** 启动参数文本（支持引号包裹含空格路径，由宿主按 parseArgsString 拆分）。 */
    args: z
      .string()
      .default('')
      .refine((value) => !value.includes('\u0000'), '启动参数不能包含空字节'),
    /** 识别工具名称，缺省为 `transcribe_audio`。 */
    toolName: z.string().trim().min(1).default(DEFAULT_ASR_MCP_TOOL_NAME),
    /** 识别语言提示，缺省 `auto`。 */
    language: SpeechRecognitionLanguageSchema.default('auto'),
  }),
  z.strictObject({
    driver: z.literal('local_model'),
    /** 未选模型时保留本地模式，避免回退到云端。 */
    modelId: z.string().default(''),
    language: SpeechRecognitionLanguageSchema.default('auto'),
  }),
]);

/** 每次构造独立的默认语音识别配置，默认使用 OpenAI 兼容识别。 */
export function DEFAULT_SPEECH_RECOGNITION_CONFIG(): SpeechRecognitionConfig {
  return { driver: 'openai_plugin' };
}

/** 语音识别连接测试的状态机，随工作台快照单向推送至设置页。 */
export const SpeechRecognitionTestStateSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('idle') }),
  z.strictObject({ status: z.literal('testing') }),
  z.strictObject({
    status: z.literal('ok'),
    checkedAt: z.string().min(1),
    message: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal('error'),
    checkedAt: z.string().min(1),
    message: z.string().min(1),
  }),
]);

/**
 * 下发给工作台的语音识别公开摘要。
 * `args` 必须经主进程敏感标志脱敏后填入，严禁出现任何密钥或令牌明文。
 */
export const SpeechRecognitionSummarySchema = z.strictObject({
  driver: SpeechRecognitionDriverSchema,
  /** 当前所选驱动是否已具备可用配置。 */
  configured: z.boolean(),
  /** 本地 MCP 启动命令（非 mcp 驱动时为空字符串）。 */
  command: z.string().default(''),
  /** 经敏感标志脱敏后的本地 MCP 启动参数文本。 */
  args: z.string().default(''),
  /** 本地 MCP 识别工具名。 */
  toolName: z.string().min(1).default(DEFAULT_ASR_MCP_TOOL_NAME),
  /** 离线识别仅公开模型标识，未选择时为空。 */
  localModelId: z.string().default(''),
  /** 本地识别语言提示。 */
  language: SpeechRecognitionLanguageSchema.default('auto'),
  /** 本地 MCP 启动参数中是否检测到敏感凭据标志。 */
  hasSecret: z.boolean().default(false),
  /** 是否已保存 OpenAI 兼容识别凭据或服务地址；停用插件时仍可有配置。 */
  openaiPluginConfigured: z.boolean().default(false),
  /** 语音指令授权按实际端点绑定，界面只展示来源，不含路径或密钥。 */
  voiceCloud: z
    .strictObject({
      origin: z.string().min(1),
      endpointId: z.hash('sha256'),
      allowed: z.boolean(),
    })
    .optional(),
  /** 最近一次连接测试的结果状态。 */
  testState: SpeechRecognitionTestStateSchema.default({ status: 'idle' }),
});

/** 每次构造独立的默认语音识别公开摘要（未配置、默认云端识别）。 */
export function DEFAULT_SPEECH_RECOGNITION_SUMMARY(): SpeechRecognitionSummary {
  return SpeechRecognitionSummarySchema.parse({
    driver: 'openai_plugin',
    configured: false,
    openaiPluginConfigured: false,
  });
}

/**
 * 语音识别结果中的单个字/词时间戳（整数刻度，60,000 ticks/s，相对本段音频起点）。
 * 不变量：`0 <= startTick < endTick`，文本非空。
 */
export const RecognitionWordSchema = TickRangeSchema.safeExtend({
  text: z.string().trim().min(1),
});

/**
 * 语音识别结果中的单个句段（整数刻度，60,000 ticks/s，相对本段音频起点）。
 * 不变量：
 * - 句段自身满足 `0 <= startTick < endTick`，文本非空；
 * - `words` 可为空数组（表示该句段仅有句级时间戳）；
 * - `words` 非空时必须按 `startTick` 升序、互不重叠（前词 `endTick <=` 后词 `startTick`），
 *   且每个词均严格落在所属句段的 `[startTick, endTick]` 范围内。
 */
export const RecognitionSegmentSchema = TickRangeSchema.safeExtend({
  text: z.string().trim().min(1),
  words: z
    .array(RecognitionWordSchema)
    .default([])
    .refine(
      (words) =>
        words.every(
          (word, index) => index === 0 || (words[index - 1]?.endTick ?? 0) <= word.startTick,
        ),
      '句段内的词必须按时间升序且互不重叠',
    ),
}).refine(
  (segment) =>
    segment.words.every(
      (word) => word.startTick >= segment.startTick && word.endTick <= segment.endTick,
    ),
  {
    path: ['words'],
    message: '句段内的词必须落在所属句段的起止范围内',
  },
);

/** 产出本次转写的识别引擎元数据，仅用于界面展示来源。 */
export const RecognitionEngineSchema = z.strictObject({
  name: z.string().min(1),
  model: z.string().trim().min(1),
});

/**
 * 统一语音识别结果契约（对应协议 `linetest-asr/1`，所有时间统一为整数 60,000 ticks/s）。
 * 供口播对齐与后续素材转写缓存共同消费。
 * 不变量：
 * - `segments` 按 `startTick` 升序排列且互不重叠（前段 `endTick <=` 后段 `startTick`），静音或无人声时为空数组；
 * - 若提供 `durationTicks`，所有句段的 `endTick` 均不得超过 `durationTicks`；
 * - 每个句段内的 `words` 按时间升序、互不重叠，且严格落在所属句段 `[startTick, endTick]` 内；`words` 为空数组表示只有句级。
 */
export const RecognitionTranscriptSchema = z
  .strictObject({
    protocol: z.literal(ASR_PROTOCOL_VERSION).default(ASR_PROTOCOL_VERSION),
    language: z.string().min(1).optional(),
    engine: RecognitionEngineSchema.optional(),
    durationTicks: TickSchema.nonnegative().optional(),
    segments: z
      .array(RecognitionSegmentSchema)
      .refine(
        (segments) =>
          segments.every(
            (segment, index) =>
              index === 0 || (segments[index - 1]?.endTick ?? 0) <= segment.startTick,
          ),
        '句段必须按时间升序且互不重叠',
      ),
  })
  .refine(
    (transcript) =>
      transcript.durationTicks === undefined ||
      transcript.segments.every(
        (segment) => segment.endTick <= (transcript.durationTicks ?? Infinity),
      ),
    {
      path: ['segments'],
      message: '句段结束刻度不能超过音频总时长',
    },
  );

/** 语音识别驱动枚举类型。 */
export type SpeechRecognitionDriver = z.infer<typeof SpeechRecognitionDriverSchema>;
/** 语音识别语言提示类型。 */
export type SpeechRecognitionLanguage = z.infer<typeof SpeechRecognitionLanguageSchema>;
/** 持久化于本机 `config.json` 的语音识别配置。 */
export type SpeechRecognitionConfig = z.infer<typeof SpeechRecognitionConfigSchema>;
/** 语音识别连接测试状态。 */
export type SpeechRecognitionTestState = z.infer<typeof SpeechRecognitionTestStateSchema>;
/** 可安全下发给渲染进程的语音识别公开摘要。 */
export type SpeechRecognitionSummary = z.infer<typeof SpeechRecognitionSummarySchema>;
/** 单个识别词时间戳。 */
export type RecognitionWord = z.infer<typeof RecognitionWordSchema>;
/** 单个识别句段（可含词级或空词表）。 */
export type RecognitionSegment = z.infer<typeof RecognitionSegmentSchema>;
/** 识别引擎元数据。 */
export type RecognitionEngine = z.infer<typeof RecognitionEngineSchema>;
/** 统一语音识别转写结果。 */
export type RecognitionTranscript = z.infer<typeof RecognitionTranscriptSchema>;
