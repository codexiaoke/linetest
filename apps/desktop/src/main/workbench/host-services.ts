import { basename, dirname, join } from 'node:path';
import type { AppConfig } from '@linetest/contracts';
import { AgentChannelCatalog } from '../agent/acp/agent-channel-catalog.js';
import { DirectorSkillsLoader } from '../agent/session/skills-loader.js';
import { WebResearchService } from '../agent/web/index.js';
import { GlobalAnalysisCache } from '../domains/media/index.js';
import { PluginHost } from '../domains/plugins/index.js';
import {
  LocalModelManager,
  LocalSpeechWorkerClient,
  SpeechRecognitionService,
  SpeechService,
  createLocalAsr,
  createLocalModelSpeechProvider,
  transcribeWithLocalModel,
} from '../domains/speech/index.js';
import {
  builtinHtmlMaterializer,
  createBuiltinTemplateProvider,
  TemplateRegistry,
  TemplateThumbnailCache,
  UserTemplateCatalogProvider,
  type TemplateThumbnailSpec,
} from '../domains/templates/index.js';
import { renderTemplateFrame } from './handlers/template-thumbnails.js';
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

function initLocalRuntime(options: HostOptions, modelsDirectory: string, shutdown: AbortSignal) {
  const runtime = options.speechRuntimeDir ? { runtimeDir: options.speechRuntimeDir } : {};
  const worker = new LocalSpeechWorkerClient({ ...runtime, shutdown });
  const models = new LocalModelManager({
    modelsDirectory,
    ...runtime,
    shutdown,
    ...(options.localModelsCatalog && { catalog: options.localModelsCatalog }),
    ...(options.localModelsFetch && { fetch: options.localModelsFetch }),
  });
  return { worker, models };
}

/** 配音、口播和素材识别共用一个本机工作器。辅助对齐始终只调用本机识别。 */
export function initSpeechServices(
  options: HostOptions,
  core: ReturnType<typeof initCoreServices>,
  shutdown: AbortSignal,
  context: () => WorkbenchHostContext,
) {
  const directory = core.loaded.config.modelsDirectory ?? join(core.config.configDir, 'models');
  const { worker, models } = initLocalRuntime(options, directory, shutdown);
  const config = () => context().preferences;
  const available = () => context().localModelsSnapshot.runtimeAvailable;
  const recognizers = () =>
    context().localModelsSnapshot.installed.filter(
      (model) => model.capability === 'asr' && model.verified,
    );
  const localAsr = createLocalAsr(
    models,
    worker,
    (id) => available() && recognizers().some((model) => model.id === id),
  );
  const provider = createLocalModelSpeechProvider({
    models,
    worker,
    runtimeAvailable: available,
    async alignWithLocalAsr(wavPath, signal) {
      const selected = config().speechRecognition;
      const installed = recognizers();
      const model =
        installed.find((m) => selected.driver === 'local_model' && m.id === selected.modelId) ??
        installed[0];
      if (!model) return;
      return transcribeWithLocalModel({ models, worker, modelId: model.id, wavPath, signal });
    },
  });
  const speech = new SpeechService({
    config,
    shutdown,
    localModelSynthesizer: provider.localModelSynthesizer,
    localModelStatus: (profile) => ({
      configured: available() && provider.isConfigured(profile),
      supportsTimestamps: available() && recognizers().length > 0,
    }),
    ...(options.pluginFetch && { pluginFetch: options.pluginFetch }),
    ...(options.speechGateway && { speechGateway: options.speechGateway }),
    ...(options.ttsSynthesizer && { ttsSynthesizer: options.ttsSynthesizer }),
  });
  const speechRecognition = new SpeechRecognitionService({
    config,
    pluginHost: core.pluginHost,
    shutdown,
    localAsr,
    onStateChange: core.broadcast,
    ...(options.speechRecognition && { dependencies: options.speechRecognition }),
  });
  return {
    speech,
    speechRecognition,
    speechWorker: worker,
    localModels: models,
    localModelsSnapshot: { ...models.librarySnapshot(), runtimeAvailable: false },
    async refreshLocalModels() {
      const snapshot = await models.snapshot();
      if (shutdown.aborted) return;
      const ctx = context();
      const recognition = config().speechRecognition;
      const wasReady =
        recognition.driver === 'local_model' && localAsr.isConfigured(recognition.modelId);
      ctx.localModelsSnapshot = snapshot;
      if (
        recognition.driver === 'local_model' &&
        wasReady !== localAsr.isConfigured(recognition.modelId)
      )
        ctx.current?.analysis.configChanged();
      ctx.broadcast();
    },
  };
}

/** 目录和缩略图共享宿主生命周期。首次调用与启动探测并发时，只等待一次完整扫描。 */
export function initTemplateServices(
  options: HostOptions,
  core: ReturnType<typeof initCoreServices>,
  shutdown: AbortSignal,
) {
  const { configDir } = core.config;
  const directory = options.templatesDirectory ?? join(configDir, 'templates');
  // 用户提供器从配置根自行拼接 templates，不能把默认目录重复嵌套一层。
  const root = basename(directory) === 'templates' ? dirname(directory) : directory;
  const userTemplateProvider =
    options.templateProviders?.find(
      (provider) => provider instanceof UserTemplateCatalogProvider,
    ) ?? new UserTemplateCatalogProvider(root);
  const providers = options.templateProviders ?? [
    userTemplateProvider,
    createBuiltinTemplateProvider(),
  ];
  async function renderFrame(spec: TemplateThumbnailSpec): Promise<Uint8Array | undefined> {
    if (shutdown.aborted) return;
    const { frames, renderTemplateThumbnail } = options;
    if (renderTemplateThumbnail) {
      const bytes = await renderTemplateThumbnail(spec);
      return shutdown.aborted ? undefined : bytes;
    }
    if (!frames || frames === unavailableFrames) return;
    return core.scheduler.run('offscreen', 'background', shutdown, () =>
      renderTemplateFrame(templates, frames, spec, shutdown),
    );
  }
  const templateThumbnails = new TemplateThumbnailCache({
    cacheDir: join(configDir, 'cache', 'template-thumbnails'),
    renderFrame,
  });
  const templates = new TemplateRegistry({
    providers,
    thumbnailCache: templateThumbnails,
    htmlMaterializer: builtinHtmlMaterializer,
  });
  let pending: Promise<void> | undefined;
  async function refreshTemplates(mode?: 'after-write') {
    // 旧扫描可能已读完个人目录。写后至少等到一次新扫描，旧扫描的失败由原调用方处理。
    if (mode === 'after-write' && pending) await pending.catch(() => {});
    if (shutdown.aborted) return;
    pending ??= templates
      .refresh()
      .then(() => {
        if (!shutdown.aborted) core.broadcast();
      })
      .finally(() => {
        pending = undefined;
      });
    await pending;
  }
  return {
    templates,
    templateThumbnails,
    refreshTemplates,
    userTemplateProvider,
    userTemplatesRoot: root,
  };
}
