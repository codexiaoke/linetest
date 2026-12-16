import { AsyncLocalStorage } from 'node:async_hooks';
import { net } from 'electron';
import { Agent } from '@earendil-works/pi-agent-core';
import { normalizeContext, PI_AI_VERSION } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { target, providers, networkFetch, fetchModels, inspectImages } from './worker-models.js';
import { WorkerLoop } from './worker-turn.js';
import {
  compactionRatio,
  estimateMessagesTokens,
  snapshot,
  restoreTranscript,
} from './worker-context.js';
import { compactWithSummary } from './worker-summary.js';
import { secretVariants, redactTree } from './engine/redaction.js';
import {
  PROBE_TIMEOUT_MS,
  WorkerRequestSchema,
  WorkerReplySchema,
  type WorkerErrorCode,
  type WorkerProbe,
  type WorkerReply,
  type WorkerRequest,
  type WorkerSimulation,
} from './worker-protocol.js';

const turns = new Map<string, WorkerLoop>();
const visionCalls = new Map<number, string>();
const context = new AsyncLocalStorage<number>();
const active = new Map<number, AbortController>();
let port: Electron.MessagePortMain | undefined;

function send(reply: WorkerReply) {
  port?.postMessage(reply);
}

// 固定协议字段保持原样，动态值进入端口前再消除模型回显的认证信息。
function protectedSend(key: string) {
  const tokens = secretVariants([key]);
  const clean = (value: string) => {
    for (const token of tokens) value = value.replaceAll(token, '[已隐藏]');
    return value;
  };
  return (reply: WorkerReply) => {
    // 禁止改写关联 ID：若服务端把密钥伪装成工具 ID，拒绝该调用，避免回执永远无法匹配。
    if (reply.type === 'tool_call' && clean(reply.callId) !== reply.callId)
      throw new Error('无效工具 ID');
    if (reply.type === 'stream_event') return send({ ...reply, delta: clean(reply.delta) });
    if (reply.type === 'models_result') return send({ ...reply, models: reply.models.map(clean) });
    if (reply.type === 'vision_result') return send({ ...reply, report: clean(reply.report) });
    if (reply.type === 'turn_started' || reply.type === 'steer_drained') return send(reply);
    const data = z.json().parse(reply);
    const safe = redactTree(data, clean);
    const result = WorkerReplySchema.safeParse(safe);
    if (!result.success) throw new Error('无效回执');
    send(result.data);
  };
}

function fail(id: number, code: WorkerErrorCode) {
  const controller = active.get(id);
  if (!controller) return;
  active.delete(id);
  controller.abort();
  send({ type: 'error', id, code });
}

async function probe(id: number, config: WorkerProbe) {
  const selected = target(config);
  if (!selected) return send({ type: 'error', id, code: 'invalid_request' });
  const controller = new AbortController();
  active.set(id, controller);
  const timeoutMs = config.timeoutMs ?? PROBE_TIMEOUT_MS;
  // SDK 可能在等待流尾时不再响应取消；独立截止时间保证宿主只收到一次结果。
  const timer = setTimeout(() => fail(id, 'timeout'), timeoutMs);
  try {
    const input = normalizeContext({ messages: [{ role: 'user', content: 'Hi', timestamp: 0 }] });
    // 直接调用厂商的对话协议，跳过默认凭据存储和环境认证器。
    const result = await selected.api
      .streamSimple(selected.model, input, {
        env: {},
        apiKey: config.apiKey,
        fetch: networkFetch(controller.signal),
        signal: controller.signal,
        timeoutMs,
        maxTokens: 1,
        maxRetries: 0,
      })
      .result();
    if (result.stopReason === 'error' || result.stopReason === 'aborted')
      return fail(id, 'connection_failed');
    if (active.delete(id)) send({ type: 'probe_result', id });
  } catch {
    fail(id, 'connection_failed');
  } finally {
    clearTimeout(timer);
  }
}

async function network(
  request: Extract<WorkerRequest, { type: 'vision_analyze' | 'fetch_models' }>,
) {
  const { id } = request;
  const controller = new AbortController();
  active.set(id, controller);
  const timer = setTimeout(
    () => fail(id, 'timeout'),
    request.type === 'fetch_models' ? 15000 : 60000,
  );
  try {
    if (request.type === 'fetch_models') {
      const models = await fetchModels(request.config, controller.signal);
      if (active.has(id))
        protectedSend(request.config.apiKey)({ type: 'models_result', id, models });
    } else {
      if (request.turnId) visionCalls.set(id, request.turnId);
      const selected = target(request.visionConfig);
      if (!selected) return fail(id, 'invalid_request');
      const report = await inspectImages(request, selected, controller.signal);
      if (active.has(id))
        protectedSend(request.visionConfig.apiKey)({ type: 'vision_result', id, report });
    }
  } catch {
    fail(id, 'connection_failed');
  } finally {
    clearTimeout(timer);
    active.delete(id);
    visionCalls.delete(id);
  }
}

async function start(request: Extract<WorkerRequest, { type: 'start_turn' }>) {
  const { id, turnId } = request;
  if (!('config' in request)) return send({ type: 'error', id, code: 'unsupported' });
  const selected = target(request.config);
  if (!selected || turns.has(turnId)) return send({ type: 'error', id, code: 'invalid_request' });
  const controller = new AbortController();
  active.set(id, controller);
  try {
    const emit = protectedSend(request.config.apiKey);
    const loop = new WorkerLoop(request, selected, (event) => {
      if (active.has(id)) emit(event);
    });
    turns.set(turnId, loop);
    controller.signal.addEventListener('abort', () => loop.cancel(), { once: true });
    await loop.run();
  } catch {
    fail(id, 'stream_error');
  } finally {
    active.delete(id);
    turns.delete(turnId);
  }
}

async function compact(request: Extract<WorkerRequest, { type: 'compact_turn' }>) {
  const { turnId, id, contextWindow, config } = request;
  if (turns.has(turnId)) return send({ type: 'error', id, code: 'invalid_request' });
  const controller = new AbortController();
  active.set(id, controller);
  try {
    const selected = config ? target(config) : undefined;
    const result = await compactWithSummary({
      messages: restoreTranscript(request.transcript),
      contextWindow,
      manual: true,
      selected,
      apiKey: config?.apiKey,
      signal: controller.signal,
    });
    if (!result || !active.has(id)) return fail(id, 'invalid_request');
    const transcript = snapshot(result.messages);
    const contextTokens = estimateMessagesTokens(result.messages);
    const usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      contextTokens,
      contextWindow,
      contextUsedRatio: contextTokens / contextWindow,
      compactAtRatio: compactionRatio(contextWindow),
      ...(config ? { providerId: config.provider, modelId: config.model } : {}),
    };
    const emit = config ? protectedSend(config.apiKey) : send;
    emit({ type: 'transcript_snapshot', turnId, transcript });
    emit({
      type: 'compact_result',
      id,
      transcript,
      summary: result.summary,
      usage,
      mode: result.mode,
      ...(result.mode === 'fallback' ? { fallbackReason: result.fallbackReason } : {}),
    });
  } catch {
    fail(id, 'invalid_request');
  } finally {
    active.delete(id);
  }
}

function control(
  request: Extract<WorkerRequest, { type: 'cancel_turn' | 'steer_turn' | 'tool_result' }>,
) {
  const { turnId, id } = request;
  const loop = turns.get(turnId);
  if (request.type === 'cancel_turn') {
    loop?.cancel();
    for (const [call, owner] of visionCalls) if (owner === turnId) fail(call, 'stream_error');
  } else if (!loop) return send({ type: 'error', id, code: 'invalid_request' });
  else if (request.type === 'steer_turn') loop.steer(request.text);
  else if (!('content' in request) || !loop.receive(request))
    return send({ type: 'error', id, code: 'invalid_request' });
  send({ type: 'ack', id });
}

function simulate(id: number, action: WorkerSimulation) {
  if (process.env.LINETEST_WORKER_TEST !== '1')
    return send({ type: 'error', id, code: 'unsupported' });
  active.set(id, new AbortController());
  const error = Object.assign(new Error('模拟断流'), { code: 'UND_ERR_SOCKET' });
  if (action === 'simulate_rejection') return void Promise.reject(error);
  setImmediate(() => {
    if (action === 'simulate_fatal_error') throw new Error('模拟致命异常');
    throw error;
  });
}

function dispose(id: number) {
  for (const controller of active.values()) controller.abort();
  active.clear();
  send({ type: 'disposed', id });
  port?.close();
  setImmediate(() => process.exit(0));
}

function dispatch(request: WorkerRequest) {
  const { id } = request;
  if (active.has(id)) return send({ type: 'error', id, code: 'invalid_request' });
  switch (request.type) {
    case 'ping':
      return send({
        type: 'pong',
        id,
        piAiVersion: PI_AI_VERSION,
        cleanEnv: !Object.keys(process.env).some((key) =>
          /KEY|TOKEN|SECRET|CREDENTIAL|PASSWORD|NODE_OPTIONS/i.test(key),
        ),
        netFetchAvailable: typeof net.fetch === 'function',
        agentCoreAvailable: typeof Agent.prototype.prompt === 'function',
        providers: [...providers.keys()],
      });
    case 'dispose':
      return dispose(id);
    case 'probe_connection':
      return void probe(id, request.config);
    case 'test_error_isolation':
      return simulate(id, request.action);
    case 'vision_analyze':
    case 'fetch_models':
      return void network(request);
    case 'start_turn':
      return void start(request);
    case 'compact_turn':
      return void compact(request);
    default:
      return control(request);
  }
}

function fatal() {
  send({ type: 'fatal', code: 'worker_failed' });
  setImmediate(() => process.exit(1));
}

// 只有能归属到具体请求的断流可以恢复。其余未捕获异常交由宿主回收，避免继续使用状态未知的进程。
function isolate(error: unknown) {
  const id = context.getStore();
  const cause = error instanceof Error && error.cause ? error.cause : error;
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  if (id && typeof code === 'string' && /^(?:UND_ERR_|ECONNRESET|EPIPE|ERR_STREAM_)/.test(code))
    return fail(id, 'stream_error');
  fatal();
}

process.on('uncaughtException', isolate);
process.on('unhandledRejection', isolate);
process.parentPort.once('message', ({ ports }) => {
  port = ports[0];
  if (!port) return fatal();
  port.on('message', ({ data }) => {
    const request = WorkerRequestSchema.safeParse(data);
    if (!request.success) return fatal();
    context.run(request.data.id, dispatch, request.data);
  });
  // 宿主断开后不再保有凭据、网络请求或孤儿进程。
  port.once('close', () => process.exit(0));
  port.start();
});
