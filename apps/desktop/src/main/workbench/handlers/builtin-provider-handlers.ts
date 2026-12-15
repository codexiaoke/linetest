import {
  BUILTIN_DIRECTOR,
  BuiltinDirectorConfigSchema,
  DesktopRequestSchema,
  type BuiltinProviderAccount,
  type BuiltinDirectorRouting,
} from '@linetest/contracts';
import { bindBuiltinConfig } from '../../agent/builtin/builtin-director.js';
import {
  bindProviderAccount,
  BuiltinDirectorHost,
  createRedactor,
  ProviderRegistry,
  validateBuiltinRouting,
} from '../../agent/builtin/engine/index.js';
import { BuiltinWorkerHost } from '../../agent/builtin/worker-host.js';
import { migrateLegacyBuiltinDirectorConfig } from '../../infra/config/builtin-provider-migration.js';
import { rebuildAgentHost } from '../acp-bridge.js';
import type { HostRequest, WorkbenchHostContext } from '../types.js';

type Req<T extends HostRequest['type']> = Extract<HostRequest, { type: T }>;
type ProviderRequest = Req<
  'save_builtin_provider' | 'test_builtin_provider' | 'fetch_builtin_provider_models'
>;

function redactor(ctx: WorkbenchHostContext, account: BuiltinProviderAccount) {
  return createRedactor(
    {
      ...ctx.preferences,
      builtinProviders: [...ctx.preferences.builtinProviders, account],
    },
    (text) => ctx.pluginHost.redactSecrets(text),
  );
}

/** 所有公开字段同时检查其他账号的凭据，防止模型接口通过返回 ID 回显密钥。 */
function bind(ctx: WorkbenchHostContext, req: ProviderRequest) {
  const saved = ctx.preferences.builtinProviders.find((a) => a.id === req.provider.id);
  const legacyDirector = ctx.preferences.builtinDirector;
  // 若旧版配置尚未迁移、前端由旧字段合成账号保存，仅在厂商与地址完全一致时回退旧 Key，避免误删。
  const legacy =
    !saved &&
    req.preserveSecret &&
    legacyDirector?.provider === req.provider.provider &&
    (legacyDirector.baseUrl ?? '') === (req.provider.baseUrl ?? '')
      ? { ...req.provider, apiKey: legacyDirector.apiKey }
      : undefined;
  const account = bindProviderAccount(
    req.provider,
    req.preserveSecret ? (saved ?? legacy) : undefined,
  );
  const raw = JSON.stringify({ ...account, apiKey: undefined });
  if (redactor(ctx, account).text(raw) !== raw) throw new Error('请从公开配置中移除 Key');
  return account;
}

/** 账号或路由生效后，空闲宿主立即重建，正在生成的宿主延后到空闲再替换，避免打断后台制作。 */
async function commit(
  ctx: WorkbenchHostContext,
  builtinProviders: BuiltinProviderAccount[],
  builtinRouting: BuiltinDirectorRouting,
) {
  // 新密钥也不能与其他账号的公开字段或模型标签重合。先校验，再原子替换配置。
  const settings = { builtinProviders, builtinRouting };
  const publicSettings = JSON.stringify({
    providers: builtinProviders.map((a) => ({ ...a, apiKey: undefined })),
    routing: builtinRouting,
    configs: new ProviderRegistry(settings, ctx.agents.builtinBundle?.catalog).configs(),
  });
  const clean = createRedactor(settings, (text) => ctx.pluginHost.redactSecrets(text));
  if (clean.text(publicSettings) !== publicSettings) throw new Error('请从公开配置中移除 Key');
  const works = ctx.pool.values();
  if (ctx.current) works.push(ctx.current);
  const affected = works.filter((work) => work.acp instanceof BuiltinDirectorHost);
  ctx.writeConfig({
    ...ctx.preferences,
    builtinDirector: undefined,
    builtinProviders,
    builtinRouting,
  });
  ctx.agents.clearConfigs(BUILTIN_DIRECTOR);
  await Promise.all(
    affected.map(async (work) => {
      const host = work.acp;
      if (!(host instanceof BuiltinDirectorHost)) return;
      const reload = async () => {
        if (work.disposed || ctx.closed || work.acp !== host) return;
        await host.close();
        if (!work.disposed && !ctx.closed && work.acp === host) {
          rebuildAgentHost(ctx, work, true, work === ctx.current);
        }
        ctx.broadcast();
      };
      if (host.deferReload(() => void ctx.sequence(reload))) return;
      await reload();
    }),
  );
  ctx.broadcast();
}

function validDefault(registry: ProviderRegistry, ref: BuiltinDirectorRouting['defaultModel']) {
  return (
    ref &&
    registry.hasModels &&
    registry.main.providerId === ref.providerId &&
    registry.main.modelId === ref.modelId
  );
}

/** 仅在模型失效时回退，保留仍指向可用模型的默认、视觉和备用选择。 */
function reconcileRouting(
  ctx: WorkbenchHostContext,
  accounts: BuiltinProviderAccount[],
  preferred?: BuiltinProviderAccount,
) {
  const routing: BuiltinDirectorRouting = {
    visionModel: 'auto',
    ...ctx.preferences.builtinRouting,
  };
  const catalog = ctx.agents.builtinBundle?.catalog;
  const settings = { builtinProviders: accounts, builtinRouting: routing };
  const registry = new ProviderRegistry(settings, catalog);
  const ref = routing.defaultModel;
  if (!validDefault(registry, ref)) {
    const single = preferred && new ProviderRegistry({ builtinProviders: [preferred] }, catalog);
    const fallback = !ref && single?.hasModels ? single : registry;
    const next = fallback.hasModels ? fallback.main : undefined;
    if (next) routing.defaultModel = { providerId: next.providerId, modelId: next.modelId };
    else delete routing.defaultModel;
    delete routing.sameProviderFallbackModelId;
  }
  if (routing.visionModel && routing.visionModel !== 'auto' && !registry.vision)
    routing.visionModel = 'auto';
  try {
    validateBuiltinRouting(settings, catalog);
  } catch {
    delete routing.sameProviderFallbackModelId;
    validateBuiltinRouting(settings, catalog);
  }
  return routing;
}

function saveAccount(
  ctx: WorkbenchHostContext,
  account: BuiltinProviderAccount,
  legacyModel?: string,
) {
  const accounts = [...ctx.preferences.builtinProviders];
  const index = accounts.findIndex((a) => a.id === account.id);
  if (index < 0) accounts.push(account);
  else accounts[index] = account;
  const routing = reconcileRouting(ctx, accounts, account);
  if (legacyModel && account.apiKey) {
    routing.defaultModel = { providerId: account.id, modelId: legacyModel };
    delete routing.sameProviderFallbackModelId;
  }
  return commit(ctx, accounts, routing);
}

/** 探测使用独立进程，关闭工作台、握手失败和请求失败都必须回收。 */
async function withWorker<T>(
  ctx: WorkbenchHostContext,
  run: (worker: BuiltinWorkerHost) => Promise<T>,
) {
  const bundle = ctx.agents.builtinBundle;
  if (!bundle) throw new Error('内置导演随包文件缺失，请重新安装 Linetest');
  const worker = new BuiltinWorkerHost({ entryPath: bundle.entryPath });
  const signal = ctx.shutdown.signal;
  const stop = () => void worker.dispose();
  signal.throwIfAborted();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await worker.start();
    return await run(worker);
  } finally {
    signal.removeEventListener('abort', stop);
    await worker.dispose();
  }
}

async function testAccount(
  ctx: WorkbenchHostContext,
  account: BuiltinProviderAccount,
  modelId?: string,
) {
  if (!account.apiKey) throw new Error('请先输入模型 Key');
  const registry = new ProviderRegistry(
    {
      builtinProviders: [
        {
          ...account,
          enabled: true,
          enabledModelIds: modelId ? [modelId] : account.enabledModelIds,
        },
      ],
    },
    ctx.agents.builtinBundle?.catalog,
  );
  if (!registry.hasModels) throw new Error('请先选择可用模型');
  const config = registry.main.config;
  try {
    if (ctx.options.probeBuiltinProvider) return await ctx.options.probeBuiltinProvider(config);
    return await withWorker(ctx, (worker) => worker.probeConnection(config));
  } catch (error) {
    throw redactor(ctx, account).error(error);
  }
}

async function listModels(ctx: WorkbenchHostContext, req: Req<'fetch_builtin_provider_models'>) {
  const account = bind(ctx, req);
  const { provider, apiFormat, baseUrl, apiKey, compat } = account;
  if (!apiKey) throw new Error('请先输入模型 Key');
  const config = { provider, apiFormat, baseUrl, apiKey, compat };
  const clean = redactor(ctx, account);
  try {
    const raw = ctx.options.fetchBuiltinModels
      ? await ctx.options.fetchBuiltinModels(config)
      : await withWorker(ctx, async (worker) => (await worker.fetchModels(config)).models);
    const models = BuiltinDirectorConfigSchema.shape.model.array().safeParse(raw);
    if (!models.success || models.data.some((id) => clean.text(id) !== id))
      throw new Error('厂商返回的模型列表无效');
    return [...new Set(models.data)];
  } catch (error) {
    throw clean.error(error);
  }
}

export function fetchProviderModels(ctx: WorkbenchHostContext, raw: unknown) {
  const req = DesktopRequestSchema.safeParse({
    type: 'fetch_builtin_provider_models',
    ...(raw && typeof raw === 'object' ? raw : {}),
  });
  if (!req.success || req.data.type !== 'fetch_builtin_provider_models')
    throw new Error('无效的模型列表请求');
  return listModels(ctx, req.data);
}

/** 旧设置页仍按厂商和完整地址绑定，写入统一账号池，避免旧字段在重启时重复迁移。 */
function legacyAccount(
  ctx: WorkbenchHostContext,
  req: Req<'test_builtin_director' | 'save_builtin_director'>,
) {
  const saved = ctx.agents.builtinConfig;
  const config = bindBuiltinConfig(req.config, saved, ctx.agents.builtinBundle?.catalog);
  const migrated = migrateLegacyBuiltinDirectorConfig({
    ...ctx.preferences,
    builtinProviders: [],
    builtinDirector: config,
  });
  const account = migrated.config.builtinProviders[0];
  if (!account) throw new Error('请检查厂商与模型设置');
  if (saved?.provider === config.provider) account.id = ctx.agents.builtinRegistry.main.providerId;
  if (!account.baseUrl) account.enabledModelIds = [];
  return bind(ctx, { type: 'save_builtin_provider', provider: account });
}

export const builtinProviderHandlers = {
  save_builtin_provider: (ctx: WorkbenchHostContext, req: Req<'save_builtin_provider'>) =>
    ctx.sequence(() => saveAccount(ctx, bind(ctx, req))),
  delete_builtin_provider: (ctx: WorkbenchHostContext, req: Req<'delete_builtin_provider'>) =>
    ctx.sequence(() => {
      const accounts = ctx.preferences.builtinProviders.filter((a) => a.id !== req.providerId);
      return commit(ctx, accounts, reconcileRouting(ctx, accounts));
    }),
  save_builtin_routing: (ctx: WorkbenchHostContext, req: Req<'save_builtin_routing'>) =>
    ctx.sequence(() => {
      const settings = { ...ctx.preferences, builtinRouting: req.routing };
      validateBuiltinRouting(settings, ctx.agents.builtinBundle?.catalog);
      return commit(ctx, settings.builtinProviders, req.routing);
    }),
  save_web_research_config: (ctx: WorkbenchHostContext, req: Req<'save_web_research_config'>) => {
    ctx.writeConfig({ ...ctx.preferences, webResearch: req.config });
    ctx.broadcast();
  },
  test_builtin_provider: (ctx: WorkbenchHostContext, req: Req<'test_builtin_provider'>) =>
    testAccount(ctx, bind(ctx, req), req.modelId),
  fetch_builtin_provider_models: async (
    ctx: WorkbenchHostContext,
    req: Req<'fetch_builtin_provider_models'>,
  ) => {
    await listModels(ctx, req);
  },
  test_builtin_director: (ctx: WorkbenchHostContext, req: Req<'test_builtin_director'>) =>
    testAccount(ctx, legacyAccount(ctx, req), req.config.model),
  save_builtin_director: (ctx: WorkbenchHostContext, req: Req<'save_builtin_director'>) =>
    ctx.sequence(() => saveAccount(ctx, legacyAccount(ctx, req), req.config.model)),
};
