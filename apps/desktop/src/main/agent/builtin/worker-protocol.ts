import { BuiltinDirectorConfigSchema } from '@linetest/contracts';
import { z } from 'zod';

/** 端口内请求编号只增不复用，迟到的响应不能完成后来的请求。 */
const id = z.int().positive();
const turnId = z.string().min(1);
const callId = z.string().min(1);
const { provider, model, apiKey, baseUrl } = BuiltinDirectorConfigSchema.shape;
export const PROBE_TIMEOUT_MS = 20_000;

/** 沿用设置页的地址和 Key 校验。端口允许将目录请求定向到本机测试服务。 */
const probe = z
  .strictObject({
    provider,
    model,
    apiKey: apiKey.unwrap(),
    baseUrl,
    timeoutMs: z.int().positive().max(PROBE_TIMEOUT_MS).optional(),
  })
  .refine((config) => config.provider !== 'openai_compatible' || Boolean(config.baseUrl));

/** 只在宿主显式开启的测试进程中注入异常，客户端消息不能打开测试模式。 */
const simulation = z.enum(['simulate_stream_error', 'simulate_rejection', 'simulate_fatal_error']);

/** 主进程发往 Worker 的命令。预留的回合和工具消息必须明确报未支持，不能静默确认。 */
export const WorkerRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ping'), id }),
  z.strictObject({ type: z.literal('probe_connection'), id, config: probe }),
  z.strictObject({ type: z.literal('test_error_isolation'), id, action: simulation }),
  z.strictObject({ type: z.literal('dispose'), id }),
  z.strictObject({ type: z.literal('start_turn'), id, turnId, prompt: z.string().min(1) }),
  z.strictObject({ type: z.literal('cancel_turn'), id, turnId }),
  z.strictObject({ type: z.literal('steer_turn'), id, turnId, text: z.string().min(1) }),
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

/** 回合中的主动事件没有 RPC 编号，用 turnId 和 callId 归属，不能误作某条命令的完成响应。 */
export const WorkerReplySchema = z.discriminatedUnion('type', [
  pong,
  z.strictObject({ type: z.literal('probe_result'), id }),
  z.strictObject({ type: z.literal('disposed'), id }),
  z.strictObject({ type: z.literal('error'), id, code: errorCode }),
  z.strictObject({ type: z.literal('fatal'), code: z.literal('worker_failed') }),
  z.strictObject({
    type: z.literal('tool_call'),
    turnId,
    callId,
    name: z.string().min(1),
    args: z.record(z.string(), z.json()),
  }),
  z.strictObject({
    type: z.literal('stream_event'),
    turnId,
    event: z.enum(['text', 'thinking', 'done']),
    delta: z.string(),
  }),
]);

export type WorkerRequest = z.infer<typeof WorkerRequestSchema>;
export type WorkerReply = z.infer<typeof WorkerReplySchema>;
export type WorkerPong = z.infer<typeof pong>;
export type WorkerProbe = z.infer<typeof probe>;
export type WorkerSimulation = z.infer<typeof simulation>;
export type WorkerErrorCode = z.infer<typeof errorCode>;
