import {
  BuiltinProviderAccountSchema,
  type AppConfig,
  type BuiltinModelRef,
  type BuiltinProviderAccount,
  type BuiltinCustomModel,
  type SessionConfigItem,
} from '@linetest/contracts';
import type { BuiltinCatalog } from '../builtin-provider-catalog.js';
import type { WorkerProviderConfig } from '../worker-protocol.js';
import { secretVariants } from './redaction.js';

export type DirectorSettings = Partial<
  Pick<AppConfig, 'builtinDirector' | 'builtinProviders' | 'builtinRouting'>
>;
type Level = NonNullable<WorkerProviderConfig['thinkingLevel']>;
const levels: Record<Level, string> = {
  off: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};
const normalize = (value?: string) => value?.replace(/\/+$/u, '');
/** 保存和测试共用同一入口。只有同账号、同厂商、完整路径相同才可复用本机凭据。 */
export function bindProviderAccount(next: BuiltinProviderAccount, saved?: BuiltinProviderAccount) {
  const parsed = BuiltinProviderAccountSchema.safeParse(next);
  if (!parsed.success) throw new Error('请检查厂商、接口地址和模型配置');
  const account = parsed.data;
  const baseUrl = normalize(account.baseUrl);
  const same =
    saved?.id === account.id &&
    saved.provider === account.provider &&
    normalize(saved.baseUrl) === baseUrl;
  if (!same && saved?.apiKey && !account.apiKey)
    throw new Error('更换账号、厂商或接口地址后，请重新输入模型 Key');
  const apiKey = account.apiKey ?? (same ? saved.apiKey : undefined);
  validateKey(account.provider, apiKey);
  const publicValues = [
    account.name,
    account.provider,
    account.id,
    baseUrl,
    ...account.enabledModelIds,
    ...account.customModels.flatMap((m) => [m.id, m.name]),
  ];
  if (secretVariants([apiKey]).some((key) => publicValues.some((value) => value?.includes(key))))
    throw new Error('请从公开配置中移除 Key');
  return { ...account, baseUrl, apiKey };
}

export interface ResolvedModel extends BuiltinModelRef {
  name: string;
  accountName: string;
  supportsImages: boolean;
  reasoning: boolean;
  contextWindow: number;
  config: WorkerProviderConfig;
}

function accounts(settings: DirectorSettings): BuiltinProviderAccount[] {
  if (settings.builtinProviders?.length) return settings.builtinProviders;
  const legacy = settings.builtinDirector;
  if (!legacy) return [];
  const customModels = legacy.baseUrl
    ? [
        {
          id: legacy.model,
          reasoning: false,
          supportsImages: legacy.supportsImages ?? false,
          contextWindow: 128000,
        },
      ]
    : [];
  return [
    {
      id: legacy.provider,
      name: legacy.provider,
      provider: legacy.provider,
      enabled: true,
      apiKey: legacy.apiKey,
      baseUrl: legacy.baseUrl,
      enabledModelIds: [],
      customModels,
    },
  ];
}

function models(account: BuiltinProviderAccount, catalog?: BuiltinCatalog) {
  const official = catalog?.providers.find((p) => p.id === account.provider);
  const all = new Map<string, BuiltinCustomModel>(official?.models.map((m) => [m.id, m]));
  for (const model of account.customModels) if (!all.has(model.id)) all.set(model.id, model);
  const { apiKey, provider, apiFormat, baseUrl, compat } = account;
  if (!apiKey) return [];
  const result: ResolvedModel[] = [];
  for (const { id, name, supportsImages, reasoning, contextWindow } of all.values()) {
    if (account.enabledModelIds.length && !account.enabledModelIds.includes(id)) continue;
    const custom = !official?.models.some((m) => m.id === id);
    if (custom && !baseUrl && !official) continue;
    const config: WorkerProviderConfig = {
      provider,
      apiFormat,
      baseUrl,
      apiKey,
      model: id,
      compat,
      ...(custom && { customModel: { supportsImages, reasoning, contextWindow } }),
    };
    result.push({
      providerId: account.id,
      modelId: id,
      name: name ?? id,
      accountName: account.name,
      supportsImages,
      reasoning,
      contextWindow,
      config,
    });
  }
  return result;
}

function value(ref: BuiltinModelRef) {
  return ref.providerId + '/' + ref.modelId;
}
function pairKey(ref: BuiltinModelRef) {
  return JSON.stringify([ref.providerId, ref.modelId]);
}
function matches(m: ResolvedModel, ref: BuiltinModelRef) {
  return m.providerId === ref.providerId && m.modelId === ref.modelId;
}

function buildResilientPool(settings: DirectorSettings, catalog?: BuiltinCatalog): ResolvedModel[] {
  const seen = new Set<string>();
  const pool: ResolvedModel[] = [];
  for (const account of accounts(settings)) {
    if (!account.enabled || !account.apiKey) continue;
    let bound: BuiltinProviderAccount;
    try {
      bound = bindProviderAccount(account);
    } catch {
      // 单条配置损坏或凭据不合规时跳过该账号，不阻断工作台打开与其他正常账号。
      continue;
    }
    for (const entry of models(bound, catalog)) {
      const key = pairKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      pool.push(entry);
    }
  }
  return pool;
}

/** 保存路由配置时严格校验默认模型与同账号备用模型，运行期则以容错模式自动回落。 */
export function validateBuiltinRouting(settings: DirectorSettings, catalog?: BuiltinCatalog): void {
  const pool = buildResilientPool(settings, catalog);
  const routing = settings.builtinRouting;
  if (!routing) return;
  const ref = routing.defaultModel;
  const target = ref ? pool.find((m) => matches(m, ref)) : pool[0];
  if (ref && !target) {
    throw new Error('未找到可用的默认导演模型，请检查账号、模型和 Key');
  }
  const fallback = routing.sameProviderFallbackModelId;
  if (
    fallback &&
    (!target || !pool.some((m) => m.providerId === target.providerId && m.modelId === fallback))
  ) {
    throw new Error('备用模型必须属于主模型的同一账号且已启用');
  }
}

/** 每条对话单独持有当前选择。构造期对未配 Key 或配置漂移保持容错，发送前再做就绪提示。 */
export class ProviderRegistry {
  private readonly pool: ResolvedModel[];
  private selected: ResolvedModel | undefined;
  private level: Level;
  private readonly routing;
  constructor(settings: DirectorSettings, catalog?: BuiltinCatalog) {
    this.routing = settings.builtinRouting;
    this.pool = buildResilientPool(settings, catalog);
    const legacy = !settings.builtinProviders?.length ? settings.builtinDirector : undefined;
    const ref =
      this.routing?.defaultModel ??
      (legacy ? { providerId: legacy.provider, modelId: legacy.model } : undefined);
    this.selected = (ref ? this.pool.find((m) => matches(m, ref)) : undefined) ?? this.pool[0];
    this.level = this.routing?.defaultModel?.thinkingLevel ?? 'off';
  }
  get hasModels(): boolean {
    return this.selected !== undefined;
  }
  private sameAccount(id: string) {
    const selected = this.selected;
    if (!selected) return undefined;
    return this.pool.find((m) => m.providerId === selected.providerId && m.modelId === id);
  }
  get main(): ResolvedModel {
    const selected = this.selected;
    if (!selected)
      throw new Error('尚未配置可用的导演模型，请前往「设置 → AI 导演」配置厂商与 Key');
    const id = this.routing?.sameProviderFallbackModelId;
    const fallback = id && id !== selected.modelId ? this.sameAccount(id) : undefined;
    return {
      ...selected,
      config: {
        ...selected.config,
        thinkingLevel: selected.reasoning ? this.level : 'off',
        ...(fallback && {
          fallbackModelId: fallback.modelId,
          fallbackCustomModel: fallback.config.customModel,
        }),
      },
    };
  }
  get vision() {
    const ref = this.routing?.visionModel;
    if (ref === null) return;
    const images = this.pool.filter((m) => m.supportsImages);
    if (ref && ref !== 'auto') return images.find((m) => matches(m, ref));
    const currentProvider = this.selected?.providerId;
    return (
      (currentProvider ? images.find((m) => m.providerId === currentProvider) : undefined) ??
      images[0]
    );
  }
  configure(id: string, choice: string) {
    if (id === 'model') {
      const found = this.pool.find((m) => value(m) === choice);
      if (found) {
        this.selected = found;
        return;
      }
    } else if (
      id === 'thought_level' &&
      this.selected?.reasoning &&
      Object.hasOwn(levels, choice)
    ) {
      this.level = choice as Level;
      return;
    }
    throw new Error('无效的会话配置');
  }
  /** 会话契约为扁平选项，按账号连续排列并在标签中标明归属。 */
  configs(): SessionConfigItem[] {
    if (!this.selected) return [];
    const options = this.pool.map((m) => ({ id: value(m), label: m.accountName + ' / ' + m.name }));
    const result: SessionConfigItem[] = [
      { kind: 'session_config', id: 'model', label: '模型', value: value(this.selected), options },
    ];
    if (this.selected.reasoning)
      result.push({
        kind: 'session_config',
        id: 'thought_level',
        label: '思考深度',
        value: this.level,
        options: Object.entries(levels).map(([id, label]) => ({ id, label })),
      });
    return result;
  }
}

function validateKey(provider: string, apiKey?: string) {
  if (apiKey?.includes('sk-ant-oat')) throw new Error('仅支持 API Key，不支持订阅令牌');
  if (apiKey && provider === 'openai' && !apiKey.startsWith('sk-'))
    throw new Error('请输入以 sk- 开头的 OpenAI API Key');
}
