import { setTimeout as delay } from 'node:timers/promises';
import {
  createAssistantMessageEventStream,
  isRetryableAssistantError,
  type AssistantMessage,
  type TranscriptContext,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { networkFetch, target, type Target } from '../worker-models.js';
import type { WorkerProviderConfig } from '../worker-protocol.js';
import { secretVariants } from './redaction.js';

const IDLE_TIMEOUT_MS = 120_000;
const TRANSPORT_CEILING_MS = 600_000;
const MAX_RETRIES = 2;
const MAX_BACKOFF_MS = 20_000;

type Report = (event: 'status' | 'text' | 'thinking', delta: string) => void;
interface Attempt {
  selected: Target;
  context: TranscriptContext;
  options: SimpleStreamOptions;
  signal: AbortSignal;
  report: Report;
  apiKey: string;
}

/** 若一个密钥被分在不同的 delta，只暂存可能匹配的尾部，避免拼接后还原。 */
function guardedStream(key: string, report: Report) {
  const variants = secretVariants([key]);
  const buffers = { thinking: '', text: '' };
  function write(kind: keyof typeof buffers, delta: string, flush = false) {
    let value = buffers[kind] + delta;
    let hold = 0;
    for (const token of variants) {
      value = value.replaceAll(token, '[已隐藏]');
      if (flush) continue;
      for (let size = Math.min(token.length - 1, value.length); size > hold; size--) {
        if (value.endsWith(token.slice(0, size))) {
          hold = size;
          break;
        }
      }
    }
    buffers[kind] = value.slice(value.length - hold);
    const chunk = value.slice(0, value.length - hold);
    if (chunk) report(kind, chunk);
  }
  return write;
}

function failure(selected: Target, aborted: boolean): AssistantMessage {
  const { model } = selected;
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    stopReason: aborted ? 'aborted' : 'error',
    errorMessage: aborted ? '已停止生成' : '模型响应失败',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function retryAfter(response: Response) {
  const value = response.headers.get('retry-after');
  if (!value) return 0;
  const milliseconds = Number.isFinite(Number(value))
    ? Number(value) * 1000
    : Date.parse(value) - Date.now();
  return Math.max(0, Math.min(30_000, milliseconds || 0));
}

function isRetryableMessage(status: number, message: AssistantMessage) {
  return (
    message.stopReason === 'error' &&
    ([429, 502, 503].includes(status) ||
      isRetryableAssistantError(message) ||
      /ECONNRESET|terminated|UND_ERR_|socket|stream.*closed/iu.test(message.errorMessage ?? ''))
  );
}

/** 用流空闲看门狗替代固定整段超时：每次收到分片重置 120s 计时，长推理不再被误杀。 */
async function attempt(input: Attempt) {
  const { selected, context, signal, options, report, apiKey } = input;
  let status = 0;
  let wait = 0;
  let emitted = false;
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
  };
  const attemptSignal = AbortSignal.any([signal, idle.signal]);
  const write = guardedStream(apiKey, (kind, delta) => {
    if (kind === 'text' || kind === 'thinking') emitted = true;
    report(kind, delta);
  });
  try {
    const stream = selected.api.streamSimple(selected.model, context, {
      ...options,
      apiKey,
      env: {},
      signal: attemptSignal,
      timeoutMs: TRANSPORT_CEILING_MS,
      maxRetries: 0,
      fetch: networkFetch(attemptSignal, (response) => {
        status = response.status;
        wait = retryAfter(response);
        bump();
      }),
    });
    for await (const event of stream) {
      bump();
      if (event.type === 'text_delta') write('text', event.delta);
      if (event.type === 'thinking_delta') write('thinking', event.delta);
    }
    const message = await stream.result();
    const timedOut = idle.signal.aborted && !signal.aborted;
    const retry = timedOut || isRetryableMessage(status, message);
    return { message, retry, wait, emitted };
  } catch {
    const timedOut = idle.signal.aborted && !signal.aborted;
    return {
      message: failure(selected, signal.aborted),
      retry: !signal.aborted && (timedOut || !emitted),
      wait,
      emitted,
    };
  } finally {
    clearTimeout(timer);
    write('text', '', true);
    write('thinking', '', true);
  }
}

async function produce(input: Attempt, config: WorkerProviderConfig) {
  const { signal, report } = input;
  for (let n = 0; n <= MAX_RETRIES; n++) {
    signal.throwIfAborted();
    const { message, retry, wait, emitted } = await attempt(input);
    if (!retry || signal.aborted) return message;
    // 已向界面输出可见正文后绝不静默重跑，避免气泡重复刷屏；直接告知中断并结束本步。
    if (emitted) {
      report('status', '模型响应中途中断，已丢弃未完成输出。');
      return failure(input.selected, false);
    }
    if (n === MAX_RETRIES) break;
    const ms = Math.min(MAX_BACKOFF_MS, Math.max(1000 * 2 ** n, wait));
    report('status', `模型响应暂时中断，${ms / 1000} 秒后重试（${n + 1}/${MAX_RETRIES}）。`);
    await delay(ms, undefined, { signal });
  }
  if (config.fallbackModelId && config.fallbackModelId !== config.model) {
    const selected = target({
      ...config,
      model: config.fallbackModelId,
      customModel: config.fallbackCustomModel,
    });
    if (selected) {
      report('status', '主模型暂时不可用，本步改用同账号备用模型。');
      return (await attempt({ ...input, selected })).message;
    }
  }
  return failure(input.selected, signal.aborted);
}

/** 端口实时接收可展示的增量。Agent 只提交最后一次响应，失败尝试的半截工具永远不执行。 */
export function turnStream(
  config: WorkerProviderConfig,
  selected: Target,
  report: Report,
): StreamFn {
  return async (_model, context, options = {}) => {
    const signal = options.signal ?? new AbortController().signal;
    const stream = createAssistantMessageEventStream();
    const input = { selected, context, signal, options, report, apiKey: config.apiKey };
    const message = await produce(input, config).catch(() => failure(selected, signal.aborted));
    const reason = signal.aborted ? 'aborted' : message.stopReason;
    if (
      reason === 'aborted' ||
      reason === 'error' ||
      reason === 'pending' ||
      reason === 'deferred'
    ) {
      stream.push({
        type: 'error',
        reason: reason === 'aborted' ? 'aborted' : 'error',
        error: failure(selected, reason === 'aborted'),
      });
    } else stream.push({ type: 'done', reason, message });
    return stream;
  };
}
