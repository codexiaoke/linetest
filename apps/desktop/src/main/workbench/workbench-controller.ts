import { CreativeGuideLibrary } from '../agent/session/creative-guides.js';
import { createIdlePreflightState } from '@linetest/contracts';
import type {
  ComposerIntakeResult,
  HtmlLayoutResponse,
  ProjectCover,
  VideoProxyIndex,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { disposeBackground } from './work-resources.js';
import { createRedactor } from '../agent/builtin/engine/redaction.js';
import { fetchProviderModels } from './handlers/builtin-provider-handlers.js';
import { publicBuiltinCatalog } from '../agent/builtin/builtin-provider-catalog.js';
import type { MediaStreamResolution } from '../domains/media/index.js';
import type { PluginHost } from '../domains/plugins/index.js';
import {
  disposeDefaultMcpSpeechPool,
  resolveSpeechRuntimeBinary,
  type SpeechRecognitionService,
} from '../domains/speech/index.js';
import { refreshAgentDetection } from './acp-bridge.js';
import {
  createWebResearch,
  initAgentCatalog,
  initCoreServices,
  initSpeechServices,
  initTemplateServices,
} from './host-services.js';
import { dispatchHostRequest } from './handlers/index.js';
import { intakeComposerFiles, savePastedImageAsset } from './handlers/media-handlers.js';
import { invalidateUpdateCheck } from './handlers/settings-handlers.js';
import {
  listCaptureWindows,
  preflightExport,
  previewAudioPreset,
  readAsset,
  readAssetMatte,
  readAssetUnderstanding,
  readCaptureEvents,
  readProjectCover,
  readVideoProxyIndex,
  reportProxyDecodeFailure,
  resolveMediaStream,
} from './queries.js';
import { cancelEnvironmentPreflight, startEnvironmentPreflight } from './preflight-service.js';
import { readCustomScene, readCustomSceneSource } from './scene-queries.js';
import { buildWorkbenchSnapshot, resolveGlobalLibraryDir } from './snapshot.js';
import { invalidateAuthorizedFolders } from './snapshot-cache.js';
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
    const pluginRedact = (text: string) => this.pluginHost.redactSecrets(text);
    let redactor = createRedactor(preferences, pluginRedact);
    const speech = initSpeechServices(options, core, shutdown.signal, () => this.ctx);
    this.speechRecognition = speech.speechRecognition;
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
    const { loaded, skillsState, ...services } = core;
    const templates = initTemplateServices(options, core, shutdown.signal);
    const creativeGuides = new CreativeGuideLibrary(
      templates.userTemplatesRoot,
      (text) => redactor.text(text),
      options.builtinGuidesDir,
    );
    creativeGuides.refresh();
    this.ctx = {
      ...services,
      options,
      agents,
      webResearch: createWebResearch(options, () => preferences),
      ...speech,
      ...templates,
      creativeGuides,
      templateNotice: undefined,
      shutdown,
      presetAudio: new Map(),
      layoutRequests: new Map(),
      speechMigrationWarning: loaded.warning,
      get current() {
        return getController().current;
      },
      set current(value) {
        invalidateAuthorizedFolders(this);
        getController().current = value;
      },
      get preferences() {
        return preferences;
      },

      preflight: createIdlePreflightState(),
      preflightRunId: 0,
      preflightAbort: undefined,
      initialAgentDetection: undefined,
      updateState: { status: 'idle' },
      updateEpoch: 0,
      updateCheck: undefined,
      skillsState,
      voiceInput: undefined,
      coverRevision: 0,
      closed: false,
      redact: (value) => redactor.text(value),
      writeConfig: (next) => {
        core.config.write(next);
        if (resolveGlobalLibraryDir(next) !== resolveGlobalLibraryDir(preferences))
          invalidateAuthorizedFolders(this.ctx);
        preferences = next;
        redactor = createRedactor(next, pluginRedact);
      },
      sequence: (action) => this.sequence(action),
      waitLifecycle: () => this.lifecycle,
      dispatch: (raw) => this.dispatch(raw),
    };
    this.startBackgroundChecks();
  }

  private startBackgroundChecks() {
    const { options, preferences, agents } = this.ctx;
    // 个人目录扫描包含同步读盘，先让启动请求完成。首轮工具已按需加载时不重复扫描。
    setImmediate(() => {
      if (this.ctx.closed || this.ctx.templates.snapshot().updatedAt) return;
      void this.ctx.refreshTemplates().catch(() => console.warn('模板目录读取失败'));
    });
    if (resolveSpeechRuntimeBinary(options.speechRuntimeDir))
      void this.ctx.refreshLocalModels().catch(() => console.warn('本地模型库读取失败'));
    if (agents.canDetect) {
      this.ctx.initialAgentDetection = refreshAgentDetection(this.ctx).catch(() => {});
    }
    if (options.enableAutoUpdateCheck && preferences.desktopPrefs.updates.autoCheck) {
      // 启动检查沿用手动检查的状态，应用退出时可随宿主取消。
      void this.dispatch({ type: 'check_for_updates' }).catch(() => {});
    }
    // 引导完成只影响展示，老用户也需要最新的硬件与权限摘要。
    if (options.enableStartupPreflight) {
      void startEnvironmentPreflight(this.ctx, 'first_run').catch(() => {});
    }
  }

  /** 随包目录只在进入设置页时通过窄桥读取，避免在编辑期间反复广播所有模型。 */
  readBuiltinProviderCatalog() {
    const catalog = this.ctx.agents.builtinBundle?.catalog;
    return catalog ? publicBuiltinCatalog(catalog) : null;
  }

  /** 窄桥只允许请求模型 ID，复用密钥的校验与设置页派发共用。 */
  async fetchBuiltinProviderModels(raw: unknown) {
    await this.ctx.waitLifecycle();
    if (this.ctx.closed) throw new Error('工作台已关闭');
    return fetchProviderModels(this.ctx, raw);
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

  /** 窄桥只传登记素材与源帧，授权和指纹复核归当前作品会话。 */
  readAssetMatte(raw: unknown) {
    return readAssetMatte(this.ctx, raw);
  }

  readAsset(raw: unknown) {
    return readAsset(this.ctx, raw);
  }

  resolveMediaStream(
    kind: 'asset' | 'proxy' | 'guide' | 'export',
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

  /** 保留打开请求自己的结果，快照广播可能已被后续切换合并。 */
  dispatch(raw: unknown) {
    return dispatchHostRequest(this.ctx, raw);
  }

  close() {
    this.ctx.closed = true;
    cancelEnvironmentPreflight(this.ctx);
    invalidateUpdateCheck(this.ctx);
    this.ctx.shutdown.abort();
    this.ctx.speech.disposeMcpClient();
    disposeDefaultMcpSpeechPool();
    const downloads = this.ctx.localModels.pauseAllDownloads();
    this.speechRecognition.dispose();
    this.pluginHost.dispose();
    return this.sequence(async () => {
      try {
        const results = await Promise.allSettled([
          this.ctx.speechWorker.dispose(),
          downloads,
          detachCurrentWork(this.ctx),
          disposeBackground(this.ctx, this.ctx.pool.values()),
        ]);
        const failure = results.find((r) => r.status === 'rejected');
        if (failure) throw failure.reason;
      } finally {
        this.ctx.powerSave?.dispose();
        this.ctx.course.closeCourse();
        this.broadcast();
      }
    });
  }

  protected alignVoice(current: OpenWork, clipId: string) {
    return alignVoiceClip(this.ctx, current, clipId);
  }

  private sequence<T>(action: () => Promise<T>) {
    const result = this.lifecycle.then(action);
    // 队列只等待任务结束，结果和异常分别交还给发起该任务的调用方。
    this.lifecycle = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}
