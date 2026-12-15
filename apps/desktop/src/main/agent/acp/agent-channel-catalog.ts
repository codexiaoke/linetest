import { basename, join } from 'node:path';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  agentCacheKey,
  type AgentChannelAvailability,
  type AppConfig,
  type PreferredAgent,
  type SessionConfigItem,
} from '@linetest/contracts';
import { ProviderRegistry } from '../builtin/engine/provider-registry.js';
import { prepareManagedAgentAdapter } from './agent-adapters.js';
import {
  AgentCacheStore,
  mergeCachedSelection,
  type AgentCatalogCache,
} from './agent-cache-store.js';
import { probeAgentConfigs } from './agent-catalog-probe.js';
import { builtinAvailability, builtinFiles } from '../builtin/builtin-director.js';
import {
  agentSearchDirs,
  resolveExecutable,
  type AgentResolutionOptions,
} from './agent-process.js';

export interface AgentChannelCatalogOptions {
  configDir: string;
  /** 旧版 config.json 中的 agentConfigCache，仅作为独立缓存文件缺项时的兜底。 */
  legacyConfigs: AgentCatalogCache['configs'];
  /** 创作者显式选中的通道；未选中时取本机探测到的第一个通道。 */
  preferredAgent: () => PreferredAgent | null;
  selectionExplicit: () => boolean;
  preferences: () => AppConfig;
  isClosed: () => boolean;
  shutdown: AbortSignal;
  broadcast: () => void;
  /** 有打开作品时，当前通道的目录由其活动会话维护，后台探测跳过它。 */
  hasOpenWork: () => boolean;
  /** 后台探测拿到某通道的最新目录后回调，宿主据此刷新尚未连接的当前会话配置栏。 */
  onCatalogRefreshed: (agent: PreferredAgent, configs: SessionConfigItem[]) => void;
  /** 为真时沿用缓存中的本机通道列表秒显，并在探测后静默拉取缺失目录。 */
  autoConnect: boolean;
  detectAgents?: () => Promise<readonly PreferredAgent[]>;
  inspectAgentAvailability?: () => Promise<readonly AgentChannelAvailability[]>;
  prepareAgentAdapter?: (agentId: string, signal: AbortSignal) => Promise<void>;
  agentResolution?: AgentResolutionOptions;
  probeAgent?: (agent: PreferredAgent, signal: AbortSignal) => Promise<SessionConfigItem[]>;
}

/** 预设和自定义启动命令沿用同一套 Codex 识别规则，避免预热前后暴露不同的配置项。 */
export function isCodexAgent(id: string, command: string): boolean {
  return id === 'codex' || /^codex-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(command));
}

/** 上次选中的内置预设通道在本机已不存在（且本机另有可用通道）时，应回落为自动探测。 */
export function isMissingPresetAgent(
  preferred: PreferredAgent | null,
  found: readonly PreferredAgent[],
): boolean {
  return (
    preferred !== null &&
    found.length > 0 &&
    AGENT_PRESETS.some(
      (p) =>
        p.id === preferred.id &&
        p.command === preferred.command &&
        p.args.length === preferred.args.length &&
        p.args.every((a, i) => a === preferred.args[i]),
    ) &&
    !found.some((f) => f.id === preferred.id && f.command === preferred.command)
  );
}

/**
 * 本机智能体通道目录：CLI 与 ACP 适配器探测结果、各通道模型/配置目录缓存（agent-cache.json）、
 * 后台目录探测去重与私有适配器安装状态。只管理通道元数据，不持有任何 ACP 会话。
 */
export class AgentChannelCatalog {
  private readonly store: AgentCacheStore;
  private cache: AgentCatalogCache;
  private detected: readonly PreferredAgent[] = [];
  private detectionComplete = false;
  private bundle: ReturnType<typeof builtinFiles>;
  private availability: readonly AgentChannelAvailability[] = [];
  private readonly preparing = new Set<string>();
  private readonly prepareErrors = new Map<string, string>();
  private readonly probingKeys = new Set<string>();

  constructor(private readonly options: AgentChannelCatalogOptions) {
    this.bundle = builtinFiles(this.resolution().bundledAdaptersDir);
    this.store = new AgentCacheStore(options.configDir);
    const diskCache = this.store.read();
    // 兼容旧版 config.json 中的 agentConfigCache，同时以独立 agent-cache.json 为主缓存。
    this.cache = { ...diskCache, configs: { ...options.legacyConfigs, ...diskCache.configs } };
    // 预热和跨通道列表直接消费缓存。按 agentCacheKey 的前两段识别尚未探测的自定义通道。
    let staleModeOnDisk = false;
    for (const [key, items] of Object.entries(this.cache.configs)) {
      const [id = '', command = ''] = key.split('\0', 2);
      if (!isCodexAgent(id, command) || !items.some((o) => o.id === 'mode')) continue;
      this.cache.configs[key] = items.filter((o) => o.id !== 'mode');
      staleModeOnDisk ||= key in diskCache.configs;
    }
    if (staleModeOnDisk) this.writeCache(this.cache);
    if (options.autoConnect && this.cache.detectedAgents.length > 0) {
      this.detected = this.cache.detectedAgents;
    }
  }

  get detectedAgents(): readonly PreferredAgent[] {
    return this.detected;
  }
  /** 侧栏和连接都使用同一模型池，旧 ACP 缓存不能覆盖当前路由。 */
  private builtinConfigs(): SessionConfigItem[] | undefined {
    const options = this.builtinRegistry.configs();
    return options.length ? options : undefined;
  }
  private registry?: { settings: AppConfig; registry: ProviderRegistry };
  get builtinRegistry() {
    const settings = this.options.preferences();
    if (this.registry?.settings !== settings)
      this.registry = { settings, registry: new ProviderRegistry(settings, this.bundle?.catalog) };
    return this.registry.registry;
  }
  get configs(): AgentCatalogCache['configs'] {
    const builtinKey = agentCacheKey(BUILTIN_DIRECTOR);
    const builtin = this.builtinConfigs();
    if (!builtin) {
      if (!(builtinKey in this.cache.configs)) return this.cache.configs;
      const rest = { ...this.cache.configs };
      delete rest[builtinKey];
      return rest;
    }
    return { ...this.cache.configs, [builtinKey]: builtin };
  }
  /** 是否注入了本机通道探测能力（桌面入口与测试替身）。 */
  get canDetect(): boolean {
    return Boolean(this.options.inspectAgentAvailability || this.options.detectAgents);
  }

  private writeCache(cache: AgentCatalogCache) {
    this.cache = cache;
    try {
      this.store.write(cache);
    } catch (e) {
      console.error('写入智能体目录缓存失败', e);
    }
  }
  resolution(): AgentResolutionOptions {
    return (
      this.options.agentResolution ?? {
        managedAdaptersDir: join(this.options.configDir, 'agents'),
      }
    );
  }
  get builtinBundle() {
    return this.bundle;
  }
  /** 仅为旧设置页投影有效的默认账号。过期的迁移记录不能用于复用凭据。 */
  get builtinConfig() {
    const registry = this.builtinRegistry;
    if (!registry.hasModels) return;
    const { config, supportsImages } = registry.main;
    const { provider, model, baseUrl, apiKey } = config;
    return { provider, model, baseUrl, apiKey, supportsImages };
  }
  availabilitySnapshot(): AgentChannelAvailability[] {
    const { builtinProviders, builtinDirector } = this.options.preferences();
    const accounts = builtinDirector && !this.builtinConfig ? [] : builtinProviders;
    const builtin = builtinAvailability(this.builtinConfig, Boolean(this.bundle), accounts);
    return [builtin, ...this.availability].map((item) => {
      const prepareError = this.prepareErrors.get(item.id);
      return {
        ...item,
        preparing: this.preparing.has(item.id),
        ...(prepareError ? { prepareError } : {}),
      };
    });
  }
  /** 重新探测本机可用通道并写入缓存；未注入探测能力或宿主已关闭时返回 undefined。 */
  async detect(): Promise<readonly PreferredAgent[] | undefined> {
    let found: readonly PreferredAgent[];
    if (this.options.inspectAgentAvailability) {
      const availability = await this.options.inspectAgentAvailability();
      if (this.options.isClosed()) return undefined;
      this.availability = availability;
      found = availability.filter((item) => item.status === 'ready').map((item) => item.agent);
    } else if (this.options.detectAgents) {
      found = await this.options.detectAgents();
      if (this.options.isClosed()) return undefined;
    } else {
      return undefined;
    }
    this.bundle = builtinFiles(this.resolution().bundledAdaptersDir);
    delete this.registry;
    this.detected = found;
    this.detectionComplete = true;
    this.writeCache({ ...this.cache, detectedAgents: [...found] });
    return found;
  }
  /** 只有本次已确认没有本机通道且用户从未指定时，才在界面和启动入口使用内置导演。 */
  selectedAgent(): PreferredAgent | null {
    return (
      this.options.preferredAgent() ??
      (this.detectionComplete && !this.detected.length && !this.options.selectionExplicit()
        ? BUILTIN_DIRECTOR
        : null)
    );
  }
  effectiveAgent(): PreferredAgent | null {
    return this.selectedAgent() ?? this.detected[0] ?? null;
  }
  cachedConfigsFor(agent: PreferredAgent): readonly SessionConfigItem[] | undefined {
    if (agent.id === BUILTIN_DIRECTOR.id) return this.builtinConfigs();
    return this.cache.configs[agentCacheKey(agent)];
  }
  /** 切换内置通道厂商时清空旧厂商遗留的思考深度缓存，避免显示无效档位。 */
  clearConfigs(agent: PreferredAgent) {
    const key = agentCacheKey(agent);
    if (!(key in this.cache.configs)) return;
    const configs = { ...this.cache.configs };
    const updatedAt = { ...this.cache.updatedAt };
    delete configs[key];
    delete updatedAt[key];
    this.writeCache({ ...this.cache, configs, updatedAt });
  }
  /** 记录某通道的最新配置目录；内容变化时广播，未变化只补齐更新时间。 */
  saveConfigs(agent: PreferredAgent, options: SessionConfigItem[]) {
    const key = agentCacheKey(agent);
    const prev = this.cache.configs[key];
    const now = new Date().toISOString();
    const unchanged = prev && JSON.stringify(prev) === JSON.stringify(options);
    if (unchanged && this.cache.updatedAt[key]) return;
    this.writeCache({
      ...this.cache,
      configs: { ...this.cache.configs, [key]: options },
      updatedAt: { ...this.cache.updatedAt, [key]: now },
    });
    if (!unchanged) this.options.broadcast();
  }
  /** 静默探测尚无本地缓存（或已过期）的其它已装通道，写入 agent-cache.json 后立刻回收探测进程。 */
  async probeMissing(agents: readonly PreferredAgent[], force = false) {
    const active = this.effectiveAgent();
    const activeKey = active ? agentCacheKey(active) : undefined;
    for (const agent of agents) {
      if (agent.id === 'builtin') continue;
      if (this.options.isClosed() || this.options.shutdown.aborted) return;
      const key = agentCacheKey(agent);
      if (!force && this.options.hasOpenWork() && key === activeKey) continue;
      if (!force && !this.store.isStale(this.cache, agent)) continue;
      await this.refreshCatalog(agent);
    }
  }
  private async refreshCatalog(agent: PreferredAgent) {
    const key = agentCacheKey(agent);
    if (this.probingKeys.has(key) || this.options.isClosed()) return;
    this.probingKeys.add(key);
    try {
      const fresh = await (this.options.probeAgent
        ? this.options.probeAgent(agent, this.options.shutdown)
        : probeAgentConfigs(agent, this.options.shutdown, 15_000, this.resolution()));
      if (this.options.isClosed() || !fresh.length) return;
      const visible = isCodexAgent(agent.id, agent.command)
        ? fresh.filter((o) => o.id !== 'mode')
        : fresh;
      const merged = mergeCachedSelection(visible, this.cache.configs[key]);
      this.saveConfigs(agent, merged);
      this.options.onCatalogRefreshed(agent, merged);
    } catch {
      // 单个通道后台探测失败时保留旧缓存，不影响主工作台与其它通道。
    } finally {
      this.probingKeys.delete(key);
    }
  }

  /** 标记开始安装私有适配器并清除上次错误；同一通道已在安装时返回 false。 */
  beginPrepare(agentId: string): boolean {
    if (this.preparing.has(agentId)) return false;
    this.preparing.add(agentId);
    this.prepareErrors.delete(agentId);
    return true;
  }
  /** 安装到应用私有目录（或经注入的替身），解析优先级见 agent-process。 */
  async installAdapter(agentId: string) {
    if (this.options.prepareAgentAdapter) {
      await this.options.prepareAgentAdapter(agentId, this.options.shutdown);
      return;
    }
    const dirs = await agentSearchDirs();
    await prepareManagedAgentAdapter(agentId, {
      managedDir: this.resolution().managedAdaptersDir ?? join(this.options.configDir, 'agents'),
      dirs,
      resolveExecutable,
      signal: this.options.shutdown,
    });
  }
  /** 安装成功：清除进行中标记与错误。 */
  finishPrepare(agentId: string) {
    this.preparing.delete(agentId);
    this.prepareErrors.delete(agentId);
  }
  /** 安装或后续重连失败：记录可展示的错误文本。 */
  failPrepare(agentId: string, error: unknown) {
    this.preparing.delete(agentId);
    this.prepareErrors.set(agentId, error instanceof Error ? error.message : String(error));
  }
  /** 仅清除进行中标记，返回之前是否仍处于安装中。 */
  stopPreparing(agentId: string): boolean {
    return this.preparing.delete(agentId);
  }
}
