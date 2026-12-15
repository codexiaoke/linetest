import { join } from 'node:path';
import type { AppConfig } from '@linetest/contracts';
import { AgentChannelCatalog } from '../agent/acp/agent-channel-catalog.js';
import { DirectorSkillsLoader } from '../agent/session/skills-loader.js';
import { WebResearchService } from '../agent/web/index.js';
import { GlobalAnalysisCache } from '../domains/media/index.js';
import { PluginHost } from '../domains/plugins/index.js';
import { UpdateService } from '../domains/update/index.js';
import { CourseService, ProjectCoverService } from '../domains/work/index.js';
import { AppConfigStore } from '../infra/config/config-store.js';
import { unavailableFrames } from '../infra/ports.js';
import { PowerSaveCoordinator } from '../infra/power-save.js';
import { GlobalResourceScheduler } from '../infra/resource-scheduler.js';
import { applyRefreshedCatalog } from './acp-bridge.js';
import { WorkRuntimePool } from './work-runtime-pool.js';
import type { HostOptions, WorkbenchHostContext } from './types.js';

/** 同一控制器只创建一套全局服务，前后台作品共用配额与本地配置。 */
export function initCoreServices(
  options: HostOptions,
  shutdown: AbortController,
  broadcast: () => void,
) {
  const config = options.config ?? new AppConfigStore();
  const loaded = config.readWithMigration();
  const appVersion = options.appVersion ?? '0.1.0';
  const updateService =
    options.updateService ??
    new UpdateService({
      currentVersion: appVersion,
      ...(options.updateFetch && { fetch: options.updateFetch }),
    });
  const skills =
    options.skillsLoader ??
    new DirectorSkillsLoader({
      ...(options.builtinSkillsDir && { builtinDir: options.builtinSkillsDir }),
      overridesDir: join(config.configDir, 'skills', 'linetest-director'),
    });
  const pluginHost = new PluginHost(loaded.config.plugins, options.pluginFetch);
  return {
    config,
    loaded,
    appVersion,
    updateService,
    skills,
    skillsState: skills.reload(),
    pluginHost,
    analysisCache: new GlobalAnalysisCache(config.configDir),
    pool: new WorkRuntimePool(options.maxBackgroundWorks),
    scheduler: options.scheduler ?? new GlobalResourceScheduler(),
    powerSave:
      options.powerSave ?? (process.versions.electron ? new PowerSaveCoordinator() : undefined),
    covers: new ProjectCoverService({
      frames: options.frames ?? unavailableFrames,
      signal: shutdown.signal,
    }),
    course: new CourseService(config.path),
    broadcast,
  };
}

export function initAgentCatalog(input: {
  options: HostOptions;
  configDir: string;
  legacyConfigs: AppConfig['agentConfigCache'];
  getPreferences: () => AppConfig;
  getContext: () => WorkbenchHostContext;
  shutdown: AbortSignal;
  broadcast: () => void;
}) {
  const { options, configDir, legacyConfigs, getPreferences, getContext, shutdown, broadcast } =
    input;
  return new AgentChannelCatalog({
    configDir,
    legacyConfigs,
    preferredAgent: () => getPreferences().preferredAgent,
    selectionExplicit: () => getPreferences().agentSelectionExplicit === true,
    preferences: getPreferences,
    isClosed: () => getContext().closed,
    shutdown,
    broadcast,
    hasOpenWork: () => Boolean(getContext().current),
    onCatalogRefreshed: (agent, configs) => applyRefreshedCatalog(getContext(), agent, configs),
    autoConnect: Boolean(options.autoConnectAgent),
    ...(options.detectAgents && { detectAgents: options.detectAgents }),
    ...(options.inspectAgentAvailability && {
      inspectAgentAvailability: options.inspectAgentAvailability,
    }),
    ...(options.prepareAgentAdapter && { prepareAgentAdapter: options.prepareAgentAdapter }),
    ...(options.agentResolution && { agentResolution: options.agentResolution }),
    ...(options.probeAgent && { probeAgent: options.probeAgent }),
  });
}

export function createWebResearch(options: HostOptions, getPreferences: () => AppConfig) {
  return new WebResearchService({
    getConfig: () => getPreferences().webResearch,
    getDeepSeekAccount: () => {
      const account = getPreferences().builtinProviders.find(
        (a) => a.enabled && a.provider === 'deepseek' && a.apiKey,
      );
      return account?.apiKey ? { apiKey: account.apiKey, baseUrl: account.baseUrl } : undefined;
    },
    ...(options.webTransport && { transport: options.webTransport }),
  });
}
