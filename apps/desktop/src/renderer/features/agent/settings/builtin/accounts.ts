import {
  BuiltinProviderAccountSchema,
  type BuiltinProviderAccount,
  type BuiltinProviderCatalog,
  type BuiltinCustomModel,
  type WorkbenchSnapshot,
} from '@linetest/contracts';

export type Accounts = WorkbenchSnapshot['builtinProviders'];
export const customProvider = 'openai_compatible';

export function customModel(id: string, supportsImages = false): BuiltinCustomModel {
  return { id, supportsImages, reasoning: false, contextWindow: 128000 };
}

export function isCustom(provider: string) {
  return /^(?:custom|.+[_-]compatible)$/u.test(provider);
}

/** 旧快照与宿主迁移规则采用相同 ID，避免重复创建或错用另一账号的 Key。 */
export function providerSummaries(
  snapshot: WorkbenchSnapshot,
  catalog: BuiltinProviderCatalog,
): Accounts {
  if (snapshot.builtinProviders?.length) return snapshot.builtinProviders;
  const old = snapshot.builtinDirector;
  if (!old) return [];
  const { provider, model, apiKeyConfigured, baseUrl } = old;
  const entry = catalog.providers.find((p) => p.id === provider);
  return [
    {
      id: 'migrated-builtin-' + provider.replace(/[^a-zA-Z0-9_-]+/gu, '-'),
      name: entry?.name ?? (isCustom(provider) ? '自定义兼容接口' : provider),
      provider,
      apiKeyConfigured,
      enabled: true,
      baseUrl,
      enabledModelIds: [model],
      customModels: entry?.models.some((m) => m.id === model)
        ? []
        : [customModel(model, old.supportsImages)],
      ...(isCustom(provider) && { apiFormat: 'openai-completions' }),
    },
  ];
}

export function createAccount(
  catalog: BuiltinProviderCatalog,
  provider: string,
  id: string,
): BuiltinProviderAccount {
  const entry = catalog.providers.find((p) => p.id === provider);
  const first = entry?.models.find((m) => m.supportsImages) ?? entry?.models[0];
  return {
    id,
    provider,
    name: entry?.name ?? '自定义兼容接口',
    enabled: true,
    enabledModelIds: first ? [first.id] : [],
    customModels: [],
    ...(isCustom(provider) && { apiFormat: 'openai-completions' }),
  };
}

/** 与宿主保持一致，目录内模型的能力优先，空白名单代表全部启用。 */
export function providerModels(
  account: Accounts[number] | BuiltinProviderAccount,
  catalog: BuiltinProviderCatalog,
) {
  const official = catalog.providers.find((p) => p.id === account.provider)?.models ?? [];
  const models = new Map<string, BuiltinCustomModel>(official.map((m) => [m.id, m]));
  for (const model of account.customModels) if (!models.has(model.id)) models.set(model.id, model);
  return [...models.values()];
}

export function editAccount(
  saved: Accounts[number],
  catalog: BuiltinProviderCatalog,
): BuiltinProviderAccount {
  const { id, provider, name, enabled, baseUrl, apiFormat, compat, enabledModelIds: ids } = saved;
  return {
    id,
    provider,
    name,
    enabled,
    baseUrl,
    apiFormat,
    compat,
    customModels: [...saved.customModels],
    enabledModelIds: ids.length
      ? [...ids]
      : providerModels(saved, catalog).map((model) => model.id),
  };
}

// 宿主落盘时去掉尾斜杠，保留完整路径，避免同域其他接口复用凭据。
function endpoint(value?: string) {
  return value?.trim().replace(/\/+$/u, '');
}

export function providerInput(draft: BuiltinProviderAccount, saved: Accounts[number] | undefined) {
  const configured = Boolean(
    saved?.apiKeyConfigured &&
    saved.id === draft.id &&
    saved.provider === draft.provider &&
    endpoint(saved.baseUrl) === endpoint(draft.baseUrl),
  );
  const parsed = BuiltinProviderAccountSchema.safeParse(draft);
  return {
    configured,
    request:
      parsed.success && (parsed.data.apiKey || configured)
        ? { provider: parsed.data, preserveSecret: configured && !parsed.data.apiKey }
        : undefined,
  };
}

export function hasBuiltinKey(snapshot: WorkbenchSnapshot) {
  return (
    snapshot.builtinProviders?.some((p) => p.enabled && p.apiKeyConfigured) ||
    Boolean(snapshot.builtinDirector?.apiKeyConfigured)
  );
}

export function savedLabel(
  snapshot: WorkbenchSnapshot,
  catalog: BuiltinProviderCatalog | null | undefined,
): string | undefined {
  const account = snapshot.builtinProviders?.find((p) => p.enabled && p.apiKeyConfigured);
  if (account) return account.name;
  const director = snapshot.builtinDirector;
  if (!director?.apiKeyConfigured) return undefined;
  const found = catalog?.providers.find((p) => p.id === director.provider)?.name;
  return found ?? (director.provider === 'openai_compatible' ? '自定义接口' : director.provider);
}
