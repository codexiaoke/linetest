import {
  BuiltinApiFormatSchema,
  BuiltinDirectorConfigSchema,
  DirectorUsageStatsSchema,
} from '@linetest/contracts';
import { z } from 'zod';
import { QualitySignalsSchema } from '../runtime/quality-signals.js';

/** 端口内请求编号只增不复用，迟到的响应不能完成后来的请求。 */
const id = z.int().positive();
const turnId = z.string().min(1);
const callId = z.string().min(1);
const { provider, model, apiKey, baseUrl } = BuiltinDirectorConfigSchema.shape;
export const PROBE_TIMEOUT_MS = 20_000;
const capabilities = z.strictObject({
  supportsImages: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  contextWindow: id.optional(),
});
const providerFields = z.strictObject({
  provider,
  apiFormat: BuiltinApiFormatSchema.optional(),
  baseUrl,
  apiKey: apiKey.unwrap(),
  model,
  customModel: capabilities.optional(),
  compat: z.strictObject({ reasoningContentField: z.boolean().optional() }).optional(),
  thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  fallbackModelId: model.optional(),
  fallbackCustomModel: capabilities.optional(),
});
function endpoint(config: { provider: string; baseUrl?: string | undefined }) {
  return Boolean(config.baseUrl) || !/^(?:custom|.+[_-]compatible)$/u.test(config.provider);
}
export const WorkerProviderConfigSchema = providerFields.refine(endpoint);
const probe = providerFields
  .extend({ timeoutMs: id.max(PROBE_TIMEOUT_MS).optional() })
  .refine(endpoint);
const listConfig = providerFields.extend({ model: model.optional() }).refine(endpoint);
const image = z.strictObject({
  type: z.literal('image'),
  mimeType: z.string().regex(/^image\/(?:jpeg|png|webp|gif)$/u),
  data: z.base64().min(1),
});
const block = z.discriminatedUnion('type', [
  image,
  z.strictObject({ type: z.literal('text'), text: z.string() }),
]);
const transcript = z.array(z.json());
const args = z.record(z.string(), z.json());
const tool = z.strictObject({ name: callId, description: z.string(), parameters: args });
const start = z.strictObject({
  type: z.literal('start_turn'),
  id,
  turnId,
  conversationId: turnId,
  config: WorkerProviderConfigSchema,
  systemPrompt: z.string(),
  tools: z.array(tool),
  transcript,
  userMessage: z.strictObject({ text: z.string(), images: z.array(image).optional() }),
  maxAutoFixRounds: z.int().min(0).max(2).optional(),
});
const compact = z.strictObject({
  type: z.literal('compact_turn'),
  id,
  turnId,
  transcript,
  contextWindow: id,
  config: WorkerProviderConfigSchema.optional(),
});
const vision = z.strictObject({
  type: z.literal('vision_analyze'),
  id,
  turnId: turnId.optional(),
  visionConfig: WorkerProviderConfigSchema,
  images: z.array(image).min(1),
  prompt: z.string().min(1),
});
const receipt = z.strictObject({
  type: z.literal('tool_result'),
  id,
  turnId,
  callId,
  content: z.array(block),
  isError: z.boolean(),
  quality: QualitySignalsSchema.optional(),
});

/** 只在宿主显式开启的测试进程中注入异常，客户端消息不能打开测试模式。 */
const simulation = z.enum(['simulate_stream_error', 'simulate_rejection', 'simulate_fatal_error']);

/** 旧占位消息仍能解码，但没有完整配置的请求不能发起模型调用。 */
export const WorkerRequestSchema = z.union([
  z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('ping'), id }),
    z.strictObject({ type: z.literal('probe_connection'), id, config: probe }),
    z.strictObject({ type: z.literal('fetch_models'), id, config: listConfig }),
    z.strictObject({ type: z.literal('test_error_isolation'), id, action: simulation }),
    z.strictObject({ type: z.literal('dispose'), id }),
    start,
    compact,
    vision,
    receipt,
    z.strictObject({ type: z.literal('cancel_turn'), id, turnId }),
    z.strictObject({ type: z.literal('steer_turn'), id, turnId, text: z.string().min(1) }),
  ]),
  z.strictObject({ type: z.literal('start_turn'), id, turnId, prompt: z.string().min(1) }),
  z.strictObject({
    type: z.literal('tool_result'),
    id,
    turnId,
    callId,
    result: z.json(),
    isError: z.boolean(),
  }),
]);

/** 仅返回固定错误码，禁止把 SDK 错误正文、请求头或环境值带回宿主。 */
const errorCode = z.enum([
  'invalid_request',
  'unsupported',
  'connection_failed',
  'timeout',
  'stream_error',
]);
const pong = z.strictObject({
  type: z.literal('pong'),
  id,
  piAiVersion: z.string().min(1),
  cleanEnv: z.boolean(),
  netFetchAvailable: z.boolean(),
  agentCoreAvailable: z.boolean(),
  providers: z.array(z.string().min(1)),
});
const ended = z.strictObject({
  type: z.literal('turn_ended'),
  id,
  turnId,
  stopReason: z.enum(['stop', 'length', 'aborted', 'error', 'toolUse']),
  finalTranscript: transcript,
  usage: DirectorUsageStatsSchema,
  errorCode: errorCode.optional(),
  undeliveredSteers: z.array(z.string()).optional(),
});
/** 主动事件不带 RPC 编号，只有最终回执能结算 start_turn。 */
export const WorkerReplySchema = z.discriminatedUnion('type', [
  pong,
  ended,
  z.strictObject({ type: z.literal('ack'), id }),
  z.strictObject({ type: z.literal('turn_started'), turnId }),
  z.strictObject({ type: z.literal('models_result'), id, models: z.array(model) }),
  z.strictObject({ type: z.literal('vision_result'), id, report: z.string() }),
  z.strictObject({
    type: z.literal('compact_result'),
    id,
    transcript,
    summary: z.string(),
    usage: DirectorUsageStatsSchema.optional(),
    mode: z.enum(['llm', 'fallback']).optional(),
    fallbackReason: z
      .enum(['no_config', 'no_history', 'truncated', 'empty', 'stream_error'])
      .optional(),
  }),
  z.strictObject({ type: z.literal('transcript_snapshot'), turnId, transcript }),
  z.strictObject({ type: z.literal('usage_update'), turnId, usage: DirectorUsageStatsSchema }),
  z.strictObject({ type: z.literal('steer_drained'), turnId, count: id }),
  z.strictObject({ type: z.literal('probe_result'), id }),
  z.strictObject({ type: z.literal('disposed'), id }),
  z.strictObject({ type: z.literal('error'), id, code: errorCode }),
  z.strictObject({ type: z.literal('fatal'), code: z.literal('worker_failed') }),
  z.strictObject({ type: z.literal('tool_call'), turnId, callId, name: callId, args }),
  z.strictObject({
    type: z.literal('stream_event'),
    turnId,
    event: z.enum(['text', 'thinking', 'status', 'done']),
    delta: z.string(),
  }),
]);

export type WorkerRequest = z.infer<typeof WorkerRequestSchema>;
export type WorkerReply = z.infer<typeof WorkerReplySchema>;
export type WorkerPong = z.infer<typeof pong>;
export type WorkerProbe = z.infer<typeof probe>;
export type WorkerSimulation = z.infer<typeof simulation>;
export type WorkerErrorCode = z.infer<typeof errorCode>;
export type WorkerProviderConfig = z.infer<typeof WorkerProviderConfigSchema>;
export type WorkerListConfig = z.infer<typeof listConfig>;
export type WorkerTurn = z.infer<typeof start>;
export type WorkerVision = z.infer<typeof vision>;
export type WorkerCompact = z.infer<typeof compact>;
export type WorkerToolResult = z.infer<typeof receipt>;
export type WorkerTurnEvent = Extract<WorkerReply, { turnId: string }>;
export type WorkerPayload<T> = Omit<T, 'id' | 'type'>;
