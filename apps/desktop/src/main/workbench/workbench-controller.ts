import { join } from 'node:path';
import type {
  AppConfig,
  ComposerIntakeResult,
  HtmlLayoutResponse,
  ProjectCover,
  VideoProxyIndex,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { AgentChannelCatalog } from '../agent/acp/agent-channel-catalog.js';
import { publicBuiltinCatalog } from '../agent/builtin/builtin-provider-catalog.js';
import { DirectorSkillsLoader } from '../agent/session/skills-loader.js';
import { GlobalAnalysisCache, type MediaStreamResolution } from '../domains/media/index.js';
import { PluginHost } from '../domains/plugins/index.js';
import { SpeechRecognitionService, SpeechService } from '../domains/speech/index.js';
import { UpdateService } from '../domains/update/index.js';
import { CourseService, ProjectCoverService } from '../domains/work/index.js';
import { AppConfigStore } from '../infra/config/config-store.js';
import { unavailableFrames } from '../infra/ports.js';
import { applyRefreshedCatalog, refreshAgentDetection } from './acp-bridge.js';
import { dispatchHostRequest } from './handlers/index.js';
import { intakeComposerFiles, savePastedImageAsset } from './handlers/media-handlers.js';
import { invalidateUpdateCheck } from './handlers/settings-handlers.js';
import {
  listCaptureWindows,
  preflightExport,
  previewAudioPreset,
  readAsset,
  readAssetUnderstanding,
  readCaptureEvents,
  readProjectCover,
  readVideoProxyIndex,
  reportProxyDecodeFailure,
  resolveMediaStream,
} from './queries.js';
import { readCustomScene, readCustomSceneSource } from './scene-queries.js';
import { buildWorkbenchSnapshot } from './snapshot.js';
import type {
  DesktopOptions,
  HostOptions,
  OpenWork,
  WorkbenchHostContext,
  WorkbenchHostControllerOptions,
} from './types.js';
import { alignVoiceClip, recognizeVoiceInput } from './voice-align.js';
import { detachCurrentWork } from './work-lifecycle.js';

export { PROXY_TRANSIENT_RETRY_MS } from '../domains/media/index.js';
export type { DesktopOptions, HostOptions, WorkbenchHostControllerOptions };

function initCoreServices(options: HostOptions, shutdown: AbortController, broadcast: () => void) {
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
    covers: new ProjectCoverService({
      frames: options.frames ?? unavailableFrames,
      signal: shutdown.signal,
    }),
    course: new CourseService(config.path),
    broadcast,
  };
}

function initAgentCatalog(input: {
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
    builtinConfig: () => getPreferences().builtinDirector,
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

/** 作品与智能体切换共用生命周期队列，人工确认和工具请求能在提示挂起期间继续执行。 */
export class WorkbenchHostController {
  // 保持受控内部句柄供单测与集成测试夹具读取当前打开作品与语音识别实例。
  private current: OpenWork | undefined;
  readonly pluginHost: PluginHost;
  private readonly speechRecognition: SpeechRecognitionService;
  private readonly listeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  private lifecycle: Promise<void> = Promise.resolve();
  private readonly ctx: WorkbenchHostContext;

  constructor(options: HostOptions = {}) {
    const shutdown = new AbortController();
    const core = initCoreServices(options, shutdown, this.broadcast);
    this.pluginHost = core.pluginHost;
    let preferences = core.loaded.config;
    const speech = new SpeechService({
      config: () => preferences,
      shutdown: shutdown.signal,
      ...(options.pluginFetch && { pluginFetch: options.pluginFetch }),
      ...(options.speechGateway && { speechGateway: options.speechGateway }),
      ...(options.ttsSynthesizer && { ttsSynthesizer: options.ttsSynthesizer }),
    });
    this.speechRecognition = new SpeechRecognitionService({
      config: () => preferences,
      pluginHost: this.pluginHost,
      shutdown: shutdown.signal,
      onStateChange: this.broadcast,
      ...(options.speechRecognition && { dependencies: options.speechRecognition }),
    });
    const getController = () => this;
    const agents = initAgentCatalog({
      options,
      configDir: core.config.configDir,
      legacyConfigs: preferences.agentConfigCache,
      getPreferences: () => preferences,
      getContext: () => this.ctx,
      shutdown: shutdown.signal,
      broadcast: this.broadcast,
    });
    this.ctx = {
      options,
      config: core.config,
      course: core.course,
      analysisCache: core.analysisCache,
      agents,
      appVersion: core.appVersion,
      updateService: core.updateService,
      skills: core.skills,
      pluginHost: this.pluginHost,
      speechRecognition: this.speechRecognition,
      speech,
      covers: core.covers,
      shutdown,
      presetAudio: new Map(),
      layoutRequests: new Map(),
      speechMigrationWarning: core.loaded.warning,
      get current() {
        return getController().current;
      },
      set current(value) {
        getController().current = value;
      },
      get preferences() {
        return preferences;
      },
      set preferences(value: AppConfig) {
        preferences = value;
      },
      updateState: { status: 'idle' },
      updateEpoch: 0,
      updateCheck: undefined,
      skillsState: core.skillsState,
      voiceInput: undefined,
      coverRevision: 0,
      closed: false,
      broadcast: this.broadcast,
      writeConfig: (next) => {
        core.config.write(next);
        preferences = next;
      },
      sequence: (action) => this.sequence(action),
      waitLifecycle: () => this.lifecycle,
      dispatch: (raw) => this.dispatch(raw),
    };
    if (agents.canDetect) void refreshAgentDetection(this.ctx).catch(() => {});
    if (options.enableAutoUpdateCheck && preferences.desktopPrefs.updates.autoCheck) {
      // 启动检查沿用手动检查的状态，应用退出时可随宿主取消。
      void this.dispatch({ type: 'check_for_updates' }).catch(() => {});
    }
  }

  /** 随包目录只在进入设置页时通过窄桥读取，避免在编辑期间反复广播所有模型。 */
  readBuiltinProviderCatalog() {
    const catalog = this.ctx.agents.builtinBundle?.catalog;
    return catalog ? publicBuiltinCatalog(catalog) : null;
  }

  intakeComposerFiles(input?: {
    paths?: string[];
    mode?: 'files' | 'folder';
  }): Promise<ComposerIntakeResult> {
    return intakeComposerFiles(this.ctx, input);
  }

  savePastedImageAsset(input: {
    name: string;
    mimeType: 'image/png' | 'image/jpeg';
    data: string;
  }): Promise<{ assetId: string; label: string }> {
    return savePastedImageAsset(this.ctx, input);
  }

  getSnapshot(): WorkbenchSnapshot {
    return buildWorkbenchSnapshot(this.ctx);
  }

  subscribe(listener: (s: WorkbenchSnapshot) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  broadcast = () => {
    if (!this.listeners.size) return;
    const value = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(value);
      } catch (e) {
        console.error('快照广播失败', e);
      }
    }
  };

  readProjectCover(rawKind: unknown, rawDirectory: unknown): Promise<ProjectCover | null> {
    return readProjectCover(this.ctx, rawKind, rawDirectory);
  }

  readAssetUnderstanding(raw: unknown, includeKeyframes: unknown = true) {
    return readAssetUnderstanding(this.ctx, raw, includeKeyframes);
  }

  readAsset(raw: unknown) {
    return readAsset(this.ctx, raw);
  }

  resolveMediaStream(
    kind: 'asset' | 'proxy',
    rawAssetId: string,
    signal?: AbortSignal,
  ): Promise<MediaStreamResolution> {
    return resolveMediaStream(this.ctx, kind, rawAssetId, signal);
  }

  readVideoProxyIndex(raw: unknown): Promise<VideoProxyIndex> {
    return readVideoProxyIndex(this.ctx, raw);
  }

  reportProxyDecodeFailure(raw: unknown): Promise<void> {
    return reportProxyDecodeFailure(this.ctx, raw);
  }

  recognizeVoice(raw: unknown) {
    return recognizeVoiceInput(this.ctx, raw);
  }

  async previewSpeechProfile(rawProfileId: unknown, rawSampleText?: unknown) {
    if (this.ctx.closed) throw new Error('工作台已关闭');
    return this.ctx.speech.previewProfile(rawProfileId, rawSampleText);
  }

  previewAudioPreset(rawKind: unknown, rawPresetId: unknown) {
    return previewAudioPreset(this.ctx, rawKind, rawPresetId);
  }

  readCustomScene(raw: string): Promise<string>;
  readCustomScene(raw: unknown): Promise<string | HtmlLayoutResponse | null>;
  readCustomScene(raw: unknown): Promise<string | HtmlLayoutResponse | null> {
    return readCustomScene(this.ctx, raw);
  }

  readCustomSceneSource(raw: unknown): Promise<string> {
    return readCustomSceneSource(this.ctx, raw);
  }

  preflightExport(raw?: unknown) {
    return preflightExport(this.ctx, raw);
  }

  listCaptureWindows() {
    return listCaptureWindows(this.ctx);
  }

  readCaptureEvents(raw: unknown) {
    return readCaptureEvents(this.ctx, raw);
  }

  dispatch(raw: unknown): Promise<void> {
    return dispatchHostRequest(this.ctx, raw);
  }

  close() {
    this.ctx.closed = true;
    invalidateUpdateCheck(this.ctx);
    this.ctx.shutdown.abort();
    this.ctx.speech.disposeMcpClient();
    this.speechRecognition.dispose();
    this.pluginHost.dispose();
    return this.sequence(async () => {
      try {
        await detachCurrentWork(this.ctx);
      } finally {
        this.ctx.course.closeCourse();
        this.broadcast();
      }
    });
  }

  protected alignVoice(current: OpenWork, clipId: string) {
    return alignVoiceClip(this.ctx, current, clipId);
  }

  private sequence(action: () => Promise<void>) {
    const result = this.lifecycle.then(action);
    this.lifecycle = result.catch(() => {});
    return result;
  }
}
