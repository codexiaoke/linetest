import { net } from 'electron';
import {
  normalizeContext,
  type Api,
  type Model,
  type ProviderStreams,
} from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { z } from 'zod';
import type { WorkerListConfig, WorkerProviderConfig, WorkerVision } from './worker-protocol.js';

export const providers = new Map(builtinProviders().map((provider) => [provider.id, provider]));
const formats = {
  'openai-completions': openAICompletionsApi,
  'openai-responses': openAIResponsesApi,
  'anthropic-messages': anthropicMessagesApi,
  'google-generative-ai': googleGenerativeAIApi,
};
export interface Target {
  model: Model<Api>;
  api: ProviderStreams;
}

/** 只注入当前请求的 Key。即使 SDK 有自己的超时信号，也不能忽略端口取消或允许携凭据跳转。 */
export function networkFetch(
  signal: AbortSignal,
  onResponse?: (response: Response) => void,
): typeof fetch {
  return async (input, init) => {
    const sdkSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const result = await net.fetch(input instanceof URL ? input.href : input, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: sdkSignal ? AbortSignal.any([signal, sdkSignal]) : signal,
    });
    onResponse?.(result);
    return result;
  };
}

function custom(
  config: WorkerProviderConfig,
  baseUrl: string,
  format: keyof typeof formats,
): Target {
  const { model, provider, customModel } = config;
  const contextWindow = customModel?.contextWindow ?? 128000;
  return {
    api: formats[format](),
    model: {
      id: model,
      name: model,
      provider,
      baseUrl,
      api: format,
      reasoning: customModel?.reasoning ?? false,
      input: customModel?.supportsImages ? ['text', 'image'] : ['text'],
      contextWindow,
      // 自定义模型默认放宽至 32k 输出上限，避免长 HTML 画面频繁 length 截断；实际请求由 pi-ai 按剩余窗口自动 clamp。
      maxTokens: Math.min(32_768, contextWindow),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  };
}
function validKey(config: WorkerListConfig) {
  return (
    !config.apiKey.includes('sk-ant-oat') &&
    (config.provider !== 'openai' || config.apiKey.startsWith('sk-'))
  );
}

/** 官方目录保留各自的协议和能力，不把官方专属认证器借给自定义网关。 */
export function target(config: WorkerProviderConfig): Target | undefined {
  if (!validKey(config)) return;
  const api = providers.get(config.provider);
  const selected = api?.getModels().find((m) => m.id === config.model);
  const resolved = resolveEndpoint(config, selected, api);
  if (!resolved) return;
  if (resolved.model.api === 'openai-completions' && config.compat?.reasoningContentField) {
    resolved.model.compat = {
      ...resolved.model.compat,
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
    };
  }
  return resolved;
}

function customBase(config: WorkerProviderConfig) {
  if (config.customModel) return providers.get(config.provider)?.getModels()[0];
}
function compatibleFormat(first?: Model<Api>): keyof typeof formats {
  return first && Object.hasOwn(formats, first.api)
    ? (first.api as keyof typeof formats)
    : 'openai-completions';
}

function resolveEndpoint(
  config: WorkerProviderConfig,
  selected?: Model<Api>,
  api?: ProviderStreams,
): Target | undefined {
  const first = customBase(config);
  const baseUrl = config.baseUrl ?? selected?.baseUrl ?? first?.baseUrl;
  if (!baseUrl) return;
  if (api && selected && !config.apiFormat) return { api, model: { ...selected, baseUrl } };
  if (
    !config.apiFormat &&
    !config.customModel &&
    !/^(?:custom|.+[_-]compatible)$/u.test(config.provider)
  )
    return;
  const format = config.apiFormat ?? compatibleFormat(first);
  const resolved = custom(config, baseUrl, format);
  if (selected && !config.customModel) {
    const { input, reasoning, maxTokens, contextWindow } = selected;
    Object.assign(resolved.model, { input, reasoning, maxTokens, contextWindow });
  }
  return resolved;
}

function authHeaders(key: string, format: string): Record<string, string> {
  if (format === 'anthropic-messages')
    return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (format.startsWith('google-')) return { 'x-goog-api-key': key };
  return { Authorization: 'Bearer ' + key };
}

export async function fetchModels(config: WorkerListConfig, signal: AbortSignal) {
  const official = providers.get(config.provider)?.getModels()[0];
  const format = config.apiFormat ?? official?.api ?? 'openai-completions';
  let root = (config.baseUrl ?? official?.baseUrl)?.replace(/\/+$/u, '');
  if (!root || !validKey(config)) throw new Error('无效账号');
  if (format === 'anthropic-messages' && !root.endsWith('/v1')) root += '/v1';
  const response = await networkFetch(signal)(root + '/models', {
    headers: authHeaders(config.apiKey, format),
  });
  if (!response.ok) throw new Error('拉取失败');
  const list = z.array(z.object({ id: z.string().optional(), name: z.string().optional() }));
  const body = z
    .object({ data: list.optional(), models: list.optional() })
    .parse(await response.json());
  const rows = body.data ?? body.models;
  if (!rows) throw new Error('列表无效');
  const ids = rows.map((row) => row.id ?? row.name?.replace(/^models\//u, ''));
  return [
    ...new Set(
      ids.filter((id): id is string => Boolean(id) && typeof id === 'string' && id.length <= 256),
    ),
  ];
}

/** 子调用只有视觉指令和本次图片，不传工作台历史、系统技能或可执行工具。 */
export async function inspectImages(request: WorkerVision, selected: Target, signal: AbortSignal) {
  const input = normalizeContext({
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: request.prompt }, ...request.images],
        timestamp: Date.now(),
      },
    ],
  });
  const result = await selected.api
    .streamSimple(selected.model, input, {
      apiKey: request.visionConfig.apiKey,
      env: {},
      signal,
      fetch: networkFetch(signal),
      maxRetries: 0,
      maxTokens: 1200,
      timeoutMs: 60000,
    })
    .result();
  const report = result.content
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
    .join('\n')
    .trim();
  if (!report || result.stopReason !== 'stop') throw new Error('视觉分析失败');
  return report.slice(0, 4000);
}
