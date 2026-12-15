import { SafeExternalUrlSchema, SafeHttpsUrlSchema } from '@linetest/contracts';
import { z } from 'zod';
import { awaitWithAbort } from '../../infra/abort.js';
import { secretVariants } from '../builtin/engine/redaction.js';
import type { DeepSeekAccount, SearchInput } from './types.js';

function redactKey(text: string, key: string): string {
  let value = text;
  for (const token of secretVariants([key])) value = value.replaceAll(token, '[已隐藏]');
  return value;
}

/** 仅瞬时故障允许换用宿主。禁止用宿主绕过站点策略、账号拒绝或限流。 */
export class TemporaryWebError extends Error {}

const diagnostics: Record<number, string> = {
  400: '请检查查询或网页地址',
  401: '请检查 DeepSeek API Key',
  402: 'DeepSeek 账号余额不足',
  403: '安全策略拒绝访问此网页',
  404: '网页不可用或站点禁止读取',
  408: '请求超时',
  429: '请求过于频繁，请稍后重试',
};

function endpoint(account: DeepSeekAccount, tool: string) {
  const base = account.baseUrl ?? 'https://api.deepseek.com';
  if (!SafeHttpsUrlSchema.safeParse(base).success || /[?#\p{Cc}]/u.test(base))
    throw new Error('请检查 DeepSeek HTTPS 接口地址');
  return base.replace(/\/+$/u, '').replace(/\/v1$/u, '') + '/v1/tools/' + tool;
}

interface ApiRequest {
  account: DeepSeekAccount;
  signal: AbortSignal;
  fetch?: typeof fetch | undefined;
}

async function post(client: ApiRequest, tool: 'search' | 'fetch', body: object): Promise<unknown> {
  const url = endpoint(client.account, tool);
  const signal = AbortSignal.any([client.signal, AbortSignal.timeout(15_000)]);
  const send = client.fetch ?? fetch;
  // 不传定位或作品信息。错误只依据状态码重建，绝不透传厂商正文、异常或 cause。
  const onFailure = (error: unknown): never => {
    client.signal.throwIfAborted();
    if (error instanceof SyntaxError) throw new Error('DeepSeek 返回了无效数据');
    throw new TemporaryWebError(signal.aborted ? 'DeepSeek 请求超时' : '无法连接 DeepSeek 服务');
  };
  const response = await awaitWithAbort(
    Promise.resolve().then(() =>
      send(url, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal,
        headers: {
          Authorization: 'Bearer ' + client.account.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    ),
    signal,
  ).catch(onFailure);
  if (response.ok) return awaitWithAbort(response.json(), signal).catch(onFailure);
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  void response.body?.cancel().catch(() => undefined);
  const status = response.status;
  // 非 JSON 的 404 通常意味着网关未开通 /v1/tools 端点，允许 web_fetch 安全退回宿主自取。
  const endpointMissing = status === 404 && !contentType.includes('application/json');
  const temporary = status === 408 || status >= 500 || endpointMissing;
  const reason = endpointMissing
    ? '当前接口未开通联网工具端点'
    : (diagnostics[status] ?? (temporary ? '服务暂时不可用' : '请求被拒绝'));
  const message = 'DeepSeek HTTP ' + status + '，' + reason;
  if (temporary) throw new TemporaryWebError(message);
  throw new Error(message);
}

const searchResponse = z.object({ results: z.array(z.unknown()) });
const searchItem = z.object({
  url: SafeExternalUrlSchema.refine((value) => /^https?:/iu.test(value)),
  title: z.string().nullish(),
  snippet: z.string().nullish(),
  summary: z.string().nullish(),
  date: z.string().nullish(),
  published_at: z.string().nullish(),
});
const pageResponse = z.object({ title: z.string().nullish(), content: z.string() });

/** 逐条校验，单条无效链接不影响其余可引用的搜索结果。 */
export async function searchDeepSeek(client: ApiRequest, input: SearchInput) {
  const count = input.count ?? 10;
  const raw = await post(client, 'search', { query: input.query, count, need_content: false });
  const parsed = searchResponse.safeParse(raw);
  if (!parsed.success) throw new Error('DeepSeek 搜索结果格式无效');
  const results = [];
  for (const item of parsed.data.results) {
    const row = searchItem.safeParse(item);
    if (!row.success) continue;
    const { title, url, snippet, summary, date, published_at } = row.data;
    const clean = (text: string) => redactKey(text, client.account.apiKey);
    if (clean(url) !== url) continue;
    const publishedAt = date || published_at;
    results.push({
      title: clean(title ?? ''),
      url: new URL(url).href,
      snippet: clean(snippet || summary || ''),
      ...(publishedAt ? { publishedAt: clean(publishedAt) } : {}),
    });
    if (results.length === count) break;
  }
  return results;
}

/** 独立 Fetch 接口不提供可信的最终跳转地址，出处沿用已校验的请求地址。 */
export async function fetchDeepSeek(client: ApiRequest, url: URL) {
  const parsed = pageResponse.safeParse(await post(client, 'fetch', { url: url.href }));
  if (!parsed.success) throw new Error('DeepSeek 网页正文格式无效');
  const key = client.account.apiKey;
  return {
    sourceUrl: url.href,
    title: redactKey(parsed.data.title ?? '', key),
    content: redactKey(parsed.data.content, key),
  };
}
