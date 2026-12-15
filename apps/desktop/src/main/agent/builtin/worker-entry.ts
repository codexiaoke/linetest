import { AsyncLocalStorage } from 'node:async_hooks';
import { net } from 'electron';
import { Agent } from '@earendil-works/pi-agent-core';
import { normalizeContext, PI_AI_VERSION, type Api, type Model } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import {
  PROBE_TIMEOUT_MS,
  WorkerRequestSchema,
  type WorkerErrorCode,
  type WorkerProbe,
  type WorkerReply,
  type WorkerRequest,
  type WorkerSimulation,
} from './worker-protocol.js';

const providers = new Map(builtinProviders().map((provider) => [provider.id, provider]));
const context = new AsyncLocalStorage<number>();
const active = new Map<number, AbortController>();
let port: Electron.MessagePortMain | undefined;

function send(reply: WorkerReply) {
  port?.postMessage(reply);
}

// 分区由 fork 绑定，net.fetch 走 Chromium 的系统代理、PAC 和证书验证。禁止重定向携带用户的 Key。
function networkFetch(signal: AbortSignal): typeof fetch {
  return (input, init) => {
    const sdkSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return net.fetch(input instanceof URL ? input.href : input, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: sdkSignal ? AbortSignal.any([signal, sdkSignal]) : signal,
    });
  };
}

// 自定义端点只走通用 chat/completions，不能借用任一目录厂商的专属请求头或认证配置。
function compatibleModel(model: string, baseUrl: string): Model<Api> {
  return {
    id: model,
    name: model,
    baseUrl,
    provider: 'openai_compatible',
    api: 'openai-completions',
    reasoning: false,
    input: ['text'],
    contextWindow: 0,
    maxTokens: 1,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function target(config: WorkerProbe) {
  const { provider, model, baseUrl, apiKey } = config;
  if (provider === 'openai_compatible' && baseUrl)
    return { api: openAICompletionsApi(), model: compatibleModel(model, baseUrl) };
  // 与宿主保存配置的规则一致，拒绝可能触发 SDK 订阅认证的令牌。
  if (provider === 'openai' && !apiKey.startsWith('sk-')) return;
  if (apiKey.includes('sk-ant-oat')) return;
  const api = providers.get(provider);
  const selected = api?.getModels().find((entry) => entry.id === model);
  if (!api || !selected) return;
  return { api, model: baseUrl ? { ...selected, baseUrl } : selected };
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
  if (active.has(id)) return fatal();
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
    default:
      return send({ type: 'error', id, code: 'unsupported' });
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
