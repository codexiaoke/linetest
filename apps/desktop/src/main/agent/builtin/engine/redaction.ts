import type { AppConfig } from '@linetest/contracts';
import type { z } from 'zod';

type Credentials = Partial<Pick<AppConfig, 'builtinDirector' | 'builtinProviders'>>;

/** 按长串优先，防止密钥互为前缀时只遮住一部分。Worker 仅持有当前请求的 Key。 */
export function secretVariants(keys: (string | undefined)[]) {
  const values = new Set<string>();
  for (const key of keys) {
    if (!key) continue;
    const url = encodeURIComponent(key);
    for (const form of [
      key,
      JSON.stringify(key).slice(1, -1),
      url,
      url.replace(/%[0-9A-F]{2}/gu, (s) => s.toLowerCase()),
    ])
      values.add(form);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactTree(value: z.JSONType, clean: (text: string) => string): z.JSONType {
  if (typeof value === 'string') return clean(value);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactTree(item, clean));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [clean(key), redactTree(item, clean)]),
  );
}

/** 日志和历史要同时覆盖旧账号、当前未选中的账号与插件凭据。 */
export function createRedactor(config: Credentials, extra?: (text: string) => string) {
  const tokens = secretVariants([
    config.builtinDirector?.apiKey,
    ...(config.builtinProviders ?? []).map((account) => account.apiKey),
  ]);
  const text = (input: string) => {
    let value = input;
    for (const token of tokens) value = value.replaceAll(token, '[已隐藏]');
    return extra?.(value) ?? value;
  };
  return {
    text,
    error: (error: unknown) =>
      new Error(text(error instanceof Error ? error.message : '内置导演运行失败')),
    tree: (value: z.JSONType) => redactTree(value, text),
  };
}
export type Redactor = ReturnType<typeof createRedactor>;
