import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AbsolutePathSchema,
  AGENT_PRESETS,
  agentCacheKey,
  AspectRatioSchema,
  AssetRecordSchema,
  BGM_PRESET_CATALOG,
  BgmPresetIdSchema,
  ClipSchema,
  createMediaClip,
  DesktopRequestSchema,
  EditProposalSchema,
  IdSchema,
  mediaTrackKind,
  NarrationPayloadSchema,
  ProjectCoverKindSchema,
  ProxyDecodeFailureReportSchema,
  PublishedScenePathSchema,
  SafeExternalUrlSchema,
  SafeHttpsUrlSchema,
  SfxPresetIdSchema,
  SpeechProfileSchema,
  WorkbenchSnapshotSchema,
  WorkDocumentSchema,
  type AgentChannelAvailability,
  type AppConfig,
  type AppUpdateState,
  type AssetRecord,
  type DesktopRequest,
  type DirectorSkillsState,
  type ExportPreset,
  type PreferredAgent,
  type PortraitReflowWarning,
  type ProjectCover,
  type ProjectCoverKind,
  type ProposedCommand,
  type SessionConfigItem,
  type SpeechProfile,
  type VideoProxyIndex,
  type WorkCommand,
  type WorkbenchSnapshot,
  type WorkDocument,
  type WorkSnapshotEntry,
} from '@linetest/contracts';
import { buildSilentPacingCommands, planPortraitReflow } from '@linetest/core';
import { AcpHostManager } from './acp-host.js';
import { AcpPolicy, workPath } from './acp-policy.js';
import {
  hashFileHandle,
  ingestAsset,
  ingestGeneratedMedia,
  readAssetBytes,
} from './asset-ingest.js';
import { alignVoiceClipWithAsr } from './asr-align.js';
import { createFileAtomic, writeFileAtomic } from './atomic-fs.js';
import { synthesizeBgmPreset } from './bgm-synth.js';
import { buildSceneTemplate } from './scene-templates.js';
import { synthesizeSfxPreset } from './sfx-synth.js';
import {
  loadCompiledCustomScene,
  loadRawCustomScene,
  transpileCustomSceneSource,
  validateCustomScenePath,
} from './custom-scene-compiler.js';
import { runExportPreflight } from './export-preflight.js';
import { mergePortraitWarnings, samplePortraitLayoutWarnings } from './portrait-layout-audit.js';
import { sha256 } from './scene-files.js';
import { McpSpeechClient, type McpSpeechConfig } from './mcp-speech-client.js';
import {
  canExposeSpeechProfileToAcp,
  hasSpeechExtraSecrets,
  speechProfileEndpointOrigin,
  summarizeBaseUrl,
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
  synthesizeWithSpeechGateway,
  type SpeechGatewayDependencies,
} from './speech-gateway.js';
import {
  generateNarration,
  narrationCommands,
  readNarrationDraft,
  retimeNarration,
  withNarrationDrafts,
  type GenerateNarrationOptions,
  type TtsSynthesizer,
} from './tts-service.js';
import { isDraftNarrationAsset } from './work-index-db.js';
import { exportSubtitles } from './subtitle-exporter.js';
import { AppConfigStore } from './config-store.js';
import {
  AgentCacheStore,
  mergeCachedSelection,
  type AgentCatalogCache,
} from './agent-cache-store.js';
import { probeAgentConfigs } from './agent-catalog-probe.js';
import { prepareManagedAgentAdapter } from './agent-adapters.js';
import {
  agentSearchDirs,
  resolveExecutable,
  type AgentResolutionOptions,
} from './agent-process.js';
import { EXPORT_STALL_TIMEOUT_MS, GENERATE_MEDIA_TIMEOUT_MS, JobQueue } from './job-queue.js';
import { OPENAI_SPEECH_PLUGIN_ID, PluginHost } from './plugin-host.js';
import {
  coreDomain,
  unavailableFrames,
  type FrameInspectorPort,
  type WorkDomainPort,
} from './ports.js';
import { SessionLog } from './session-log.js';
import { WorkMediaSession } from './work-media-session.js';
import { availableAudioTrack, videoTool } from './video-tools.js';
import { WorkEditor } from './work-editor.js';
import { WorkRepository } from './work-repository.js';
import { MacCaptureHost } from './mac-capture-host.js';
import { nativeCaptureRunner, type CaptureRunner } from './mac-capture-runner.js';
import { registeredCaptureEvents } from './capture-events.js';
import { trimCaptureIdles } from './capture-edit.js';
import { CourseService } from './course-service.js';
import { courseEpisodeDirectory } from './course-repository.js';
import { ProjectCoverService } from './project-cover.js';
import {
  defaultProjectsDirectory,
  isTemporaryLocation,
  type TemporaryLocationDecision,
} from './projects-directory.js';
import { ensureVideoProxy, readReadyVideoProxy } from './proxy-manager.js';
import { openProxyFileForRead, type MediaStreamResolution } from './media-protocol.js';
import { DirectorSkillsLoader } from './skills-loader.js';
import { UpdateService } from './update-service.js';
import { cleanNarrationWav } from './wav.js';

const maxRecordingBytes = 50 * 1024 * 1024;
const defaultSpeechSample = '你好，这是 Linetest 语音配置试听效果。';
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 在分配缓冲前校验编码与精确字节上限；禁止解码器忽略无效字符或多余数据。 */
function decodeVoiceWav(value: string) {
  if (value.length > 4 * Math.ceil(maxRecordingBytes / 3)) throw new Error('录音不能超过 50 MiB');
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if (value.length % 4 !== 0 || /[^A-Za-z0-9+/]/u.test(value.slice(0, value.length - padding)))
    throw new Error('录音 Base64 编码无效');
  if ((value.length / 4) * 3 - padding > maxRecordingBytes) throw new Error('录音不能超过 50 MiB');
  if (
    padding &&
    base64Alphabet.indexOf(value.charAt(value.length - padding - 1)) & (padding === 2 ? 15 : 3)
  )
    throw new Error('录音 Base64 填充位无效');
  return cleanNarrationWav(Buffer.from(value, 'base64'));
}

type SpeechExtra = NonNullable<SpeechProfile['extra']>;

function mergeSpeechExtra(previous: SpeechExtra, input: SpeechExtra): SpeechExtra {
  const fields = new Map(Object.entries(input));
  for (const [key, old] of Object.entries(previous)) {
    const value = fields.get(key);
    const oldObject = old && typeof old === 'object' && !Array.isArray(old) ? old : undefined;
    if (oldObject && value && typeof value === 'object' && !Array.isArray(value)) {
      fields.set(key, mergeSpeechExtra(oldObject, value));
    } else if (value === undefined || (typeof value === 'string' && !value.trim())) {
      fields.set(key, old);
    }
  }
  return Object.fromEntries(fields);
}

/** 设置页只持有脱敏摘要，编辑时空白凭据保留当前值，非空字段按项替换。 */
function retainSpeechSecrets(previous: SpeechProfile, input: SpeechProfile): SpeechProfile {
  const headers = new Map(
    Object.entries(previous.headers ?? {}).map(([key, value]) => [
      key.toLowerCase(),
      [key, value] as const,
    ]),
  );
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    if (value.trim()) headers.set(key.toLowerCase(), [key, value]);
    else headers.delete(key.toLowerCase());
  }
  return SpeechProfileSchema.parse({
    ...input,
    apiKey: input.apiKey?.trim() ? input.apiKey : previous.apiKey,
    accessToken: input.accessToken?.trim() ? input.accessToken : previous.accessToken,
    headers: headers.size ? Object.fromEntries(headers.values()) : undefined,
    bodyTemplate: input.bodyTemplate?.trim() ? input.bodyTemplate : previous.bodyTemplate,
    extra: input.extra ? mergeSpeechExtra(previous.extra ?? {}, input.extra) : previous.extra,
  });
}

function comparableSpeechUrl(value: string | undefined) {
  const text = value?.trim();
  const url = text ? URL.parse(text) : null;
  if (!url) return text || undefined;
  url.hash = '';
  return url.href;
}

/** 只有同一请求目的地可复用旧凭据；摘要原样回填代表保留原完整地址。 */
function updateSpeechProfile(previous: SpeechProfile, input: SpeechProfile, preserve: boolean) {
  if (previous.driver !== input.driver) throw new Error('已有语音配置不能更换服务驱动，请新建配置');
  if (previous.driver === 'mcp_speech') {
    const prevCommand =
      typeof previous.extra?.command === 'string' ? previous.extra.command.trim() : '';
    const nextCommand = typeof input.extra?.command === 'string' ? input.extra.command.trim() : '';
    const commandChanged = Boolean(nextCommand) && nextCommand !== prevCommand;
    if (commandChanged && hasSpeechExtraSecrets(previous)) {
      const nextArgs = input.extra?.args;
      const suppliedArgs =
        (typeof nextArgs === 'string' && nextArgs.trim().length > 0) ||
        (Array.isArray(nextArgs) && nextArgs.length > 0);
      if (preserve && !suppliedArgs) {
        throw new Error('修改本地 MCP 启动命令后请重新填写含凭据的参数');
      }
      return input;
    }
  }
  const summaryUrl = summarizeBaseUrl(previous.baseUrl);
  if (summaryUrl !== undefined && input.baseUrl?.trim() === summaryUrl)
    input = { ...input, baseUrl: previous.baseUrl };
  const addressChanged =
    speechProfileEndpointOrigin(previous) !== speechProfileEndpointOrigin(input) ||
    comparableSpeechUrl(previous.baseUrl) !== comparableSpeechUrl(input.baseUrl) ||
    (previous.region?.trim().toLowerCase() || undefined) !==
      (input.region?.trim().toLowerCase() || undefined);
  if (!addressChanged && preserve) return retainSpeechSecrets(previous, input);
  const headers = Object.fromEntries(
    Object.entries(input.headers ?? {}).filter(([, value]) => value.trim()),
  );
  if (
    addressChanged &&
    preserve &&
    !input.apiKey?.trim() &&
    !input.accessToken?.trim() &&
    !Object.keys(headers).length
  )
    throw new Error('修改语音服务地址或区域后请重新填写密钥或请求头');
  return { ...input, headers: Object.keys(headers).length ? headers : undefined };
}

interface HostOptions {
  captureRunner?: CaptureRunner;
  config?: AppConfigStore;
  appVersion?: string;
  /** 仅实际桌面入口启用启动检查，宿主测试不发起隐式网络请求。 */
  enableAutoUpdateCheck?: boolean;
  updateService?: UpdateService;
  updateFetch?: typeof fetch;
  skillsLoader?: DirectorSkillsLoader;
  openExternalUrl?: (url: string) => Promise<void>;
  openPathInExplorer?: (path: string) => Promise<void>;
  revealFileInExplorer?: (path: string) => Promise<void>;
  systemTheme?: () => 'dark' | 'light';
  domain?: WorkDomainPort;
  frames?: FrameInspectorPort;
  chooseDirectory?: (action?: 'create_work' | 'open_work') => Promise<string | undefined>;
  chooseCourseDirectory?: (action: 'create_course' | 'open_course') => Promise<string | undefined>;
  /** 设置页「更改…」选择默认作品库目录时调用。 */
  chooseProjectsDirectory?: () => Promise<string | undefined>;
  /** 经目录选择框新建作品或课程选到系统临时目录时弹出确认框；未注入时默认直接继续。 */
  confirmTemporaryLocation?: (directory: string) => Promise<TemporaryLocationDecision>;
  chooseAssetFile?: () => Promise<string | undefined>;
  chooseCoverImageFile?: () => Promise<string | undefined>;
  detectAgents?: () => Promise<readonly PreferredAgent[]>;
  /** 可选返回包含本机 CLI 与内置/托管适配器来源的完整诊断列表。 */
  inspectAgentAvailability?: () => Promise<readonly AgentChannelAvailability[]>;
  /** 可注入测试替身以覆盖应用私有目录的适配器安装流程。 */
  prepareAgentAdapter?: (agentId: string, signal: AbortSignal) => Promise<void>;
  /** 覆盖内置与私有托管适配器查找目录（默认使用当前 configDir 下的 agents 目录）。 */
  agentResolution?: AgentResolutionOptions;
  /** 打开作品或切换通道后是否自动后台预热 ACP 会话并启用本机配置缓存预填充。 */
  autoConnectAgent?: boolean;
  /** 可注入测试替身以覆盖后台模型目录探测。 */
  probeAgent?: (agent: PreferredAgent, signal: AbortSignal) => Promise<SessionConfigItem[]>;
  /** 可注入测试替身以覆盖插件发起的网络请求。 */
  pluginFetch?: typeof fetch;
  /** 试听与旁白共用网关，测试可注入网络或本机合成替身。 */
  speechGateway?: SpeechGatewayDependencies;
  ttsSynthesizer?: TtsSynthesizer;
  authorizedSources?: (workDir: string) => readonly string[];
  bridgeEntry?: string;
  /** 可注入测试替身以覆盖后台 720p 视频代理生成。 */
  ensureVideoProxy?: typeof ensureVideoProxy;
  /** 可注入测试替身以观测或覆盖已就绪视频代理磁盘索引重读。 */
  readReadyVideoProxy?: typeof readReadyVideoProxy;
  /** 可注入测试替身以观测或覆盖原件句柄流式哈希校验。 */
  hashFileHandle?: typeof hashFileHandle;
  /** 可注入测试替身以观测或覆盖代理文件句柄流式哈希校验。 */
  hashProxyFileHandle?: typeof hashFileHandle;
  /** 可注入测试替身以覆盖代理只读打开流程（用于模拟 EACCES/EMFILE 等文件系统错误）。 */
  openProxyFileForRead?: typeof openProxyFileForRead;
  /** 可注入测试替身以覆盖 WorkEditor 构造（用于验证构造期间同步回调不触发暂时性死区）。 */
  createWorkEditor?: (...args: ConstructorParameters<typeof WorkEditor>) => WorkEditor;
  exportWork?: (
    work: WorkDocument,
    preset: ExportPreset,
    path: string | undefined,
    signal: AbortSignal,
    progress: (fraction: number) => void,
    workDirectory: string,
    options: {
      ffmpegPath: string | null;
      clipWindow?: { startFrame: number; endFrame: number; includeAudio?: boolean };
      stagedSources?: ReadonlyMap<string, string>;
      heartbeat?: () => void;
    },
  ) => Promise<string>;
}
export { PROXY_TRANSIENT_RETRY_MS } from './work-media-session.js';
interface OpenWork {
  capture: MacCaptureHost;
  editor: WorkEditor;
  acp: AcpHostManager;
  queue: JobQueue;
  snapshots: WorkSnapshotEntry[];
  media: AbortController;
  /** 视频代理、素材身份缓存与媒体流读取，生命周期随 media.signal。 */
  mediaSession: WorkMediaSession;
  narration: Promise<void>;
  portraitWarnings: PortraitReflowWarning[];
  pendingSeek?: { id: string; tick: number };
}

/** 作品与智能体切换共用生命周期队列，人工确认和工具请求能在提示挂起期间继续执行。 */
export class WorkbenchHostController {
  private current: OpenWork | undefined;
  private readonly course: CourseService;
  private readonly config: AppConfigStore;
  private readonly agentCacheStore: AgentCacheStore;
  private readonly appVersion: string;
  private readonly updateService: UpdateService;
  private readonly skills: DirectorSkillsLoader;
  private updateState: AppUpdateState = { status: 'idle' };
  private updateEpoch = 0;
  private updateCheck: AbortController | undefined;
  private skillsState: DirectorSkillsState;
  readonly pluginHost: PluginHost;
  private agentCache: AgentCatalogCache;
  private preferences: AppConfig;
  private detectedAgents: readonly PreferredAgent[] = [];
  private agentAvailability: readonly AgentChannelAvailability[] = [];
  private readonly preparingAdapters = new Set<string>();
  private readonly prepareAdapterErrors = new Map<string, string>();
  private readonly probingKeys = new Set<string>();
  private readonly listeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  private readonly presetAudio = new Map<string, { mimeType: 'audio/wav'; bytes: Uint8Array }>();
  private lifecycle: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly shutdown = new AbortController();
  private readonly covers: ProjectCoverService;
  private coverRevision = 0;
  private speechPreview: { profileId: string; abort: AbortController } | undefined;
  private readonly speechMigrationWarning: string | undefined;
  private mcpSpeechClient: { key: string; client: McpSpeechClient } | undefined;
  constructor(private readonly options: HostOptions = {}) {
    this.config = options.config ?? new AppConfigStore();
    this.covers = new ProjectCoverService({
      frames: options.frames ?? unavailableFrames,
      signal: this.shutdown.signal,
    });
    this.course = new CourseService(this.config.path);
    const loadedConfig = this.config.readWithMigration();
    this.preferences = loadedConfig.config;
    this.speechMigrationWarning = loadedConfig.warning;
    this.appVersion = options.appVersion ?? '0.1.0';
    this.updateService =
      options.updateService ??
      new UpdateService({
        currentVersion: this.appVersion,
        ...(options.updateFetch && { fetch: options.updateFetch }),
      });
    this.skills =
      options.skillsLoader ??
      new DirectorSkillsLoader({
        overridesDir: join(this.config.configDir, 'skills', 'linetest-video-director'),
      });
    this.skillsState = this.skills.reload();
    this.pluginHost = new PluginHost(this.preferences.plugins, options.pluginFetch);
    this.agentCacheStore = new AgentCacheStore(this.config.configDir);
    const diskCache = this.agentCacheStore.read();
    // 兼容旧版 config.json 中的 agentConfigCache，同时以独立 agent-cache.json 为主缓存。
    this.agentCache = {
      ...diskCache,
      configs: { ...this.preferences.agentConfigCache, ...diskCache.configs },
    };
    if (options.autoConnectAgent && this.agentCache.detectedAgents.length > 0) {
      this.detectedAgents = this.agentCache.detectedAgents;
    }
    if (options.inspectAgentAvailability || options.detectAgents) {
      void this.refreshAgentDetection().catch(() => {});
    }
    if (options.enableAutoUpdateCheck && this.preferences.desktopPrefs.updates.autoCheck) {
      // 启动检查沿用手动检查的状态，应用退出时可随宿主取消。
      void this.dispatch({ type: 'check_for_updates' }).catch(() => {});
    }
  }
  private courseSnapshot() {
    try {
      return this.course.snapshot();
    } catch (error) {
      // 课程是派生视图，索引故障不能让已成功落盘的单节编辑看起来失败。
      console.error('课程快照刷新失败', error);
      return null;
    }
  }
  getSnapshot(): WorkbenchSnapshot {
    const opened = this.current,
      editor = opened?.editor;
    const editorView = editor?.view();
    if (opened && editorView?.status === 'base') opened.mediaSession.mayHavePreview = false;
    const view = editorView ?? { status: 'empty' as const };
    return WorkbenchSnapshotSchema.parse({
      appVersion: this.appVersion,
      desktopPrefs: this.preferences.desktopPrefs,
      updateState: this.updateState,
      skillsState: this.skillsState,
      view,
      capture: opened?.capture.state,
      captureInsertAtTick: opened?.capture.insertAtTick,
      lastCapturedClipId: opened?.capture.lastClipId,
      captureError: opened?.capture.failure?.message,
      undoCount: editor?.undoCount ?? 0,
      redoCount: editor?.redoCount ?? 0,
      snapshots: opened?.snapshots ?? [],
      recentWorks: this.preferences.recentWorks,
      course: this.courseSnapshot(),
      recentCourses: this.preferences.recentCourses,
      projectsDirectory: this.resolvedProjectsDirectory(),
      ffmpegPath: this.preferences.ffmpegPath ?? null,
      portraitWarnings: opened?.portraitWarnings,
      videoProxies: opened?.mediaSession.proxyStates(editorView?.work) ?? {},
      pendingSeekTick: opened?.pendingSeek?.tick,
      pendingSeekId: opened?.pendingSeek?.id,
      jobs: editor?.repo.index.jobs() ?? [],
      coverRevision: this.coverRevision,
      currentWorkHasCustomCover: editor
        ? this.covers.hasCustomCover('work', editor.repo.directory)
        : false,
      preferredAgent: this.preferences.preferredAgent,
      agentPermissionMode: this.preferences.agentPermissionMode,
      detectedAgents: this.detectedAgents,
      agentAvailability: this.agentAvailabilitySnapshot(),
      agentConfigs: this.agentCache.configs,
      plugins: this.pluginHost.summaries(),
      speechProfiles: this.preferences.speechProfiles.map(summarizeSpeechProfile),
      activeSpeechProfileId: this.preferences.activeSpeechProfileId ?? null,
      ...(this.speechMigrationWarning
        ? { speechMigrationWarning: this.speechMigrationWarning }
        : {}),
      session: editor?.log.state ?? {
        connection: { status: 'disconnected' },
        messages: [],
        configOptions: [],
        prompting: false,
        conversations: [],
      },
      uiTheme: this.config.resolveTheme(
        this.preferences.uiTheme,
        this.options.systemTheme ?? (() => 'dark'),
      ),
    });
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
  private writeConfig(config: AppConfig) {
    this.config.write(config);
    this.preferences = config;
  }
  private invalidateUpdateCheck() {
    this.updateEpoch++;
    this.updateCheck?.abort();
    this.updateCheck = undefined;
    this.updateState = { status: 'idle' };
  }
  private async checkForUpdates() {
    const epoch = this.updateEpoch;
    const { signal } = (this.updateCheck ??= new AbortController());
    const checkedAt = new Date().toISOString();
    const checking: AppUpdateState = { status: 'checking', checkedAt };
    this.updateState = checking;
    this.broadcast();
    let result: AppUpdateState;
    try {
      result = await this.updateService.checkForUpdates(
        this.preferences.desktopPrefs.updates,
        signal,
      );
    } catch {
      result = { status: 'error', checkedAt, message: '检查更新失败' };
    }
    // 切换更新源、渠道或退出后，旧结果不得重新取得发布链接的打开权限。
    if (epoch !== this.updateEpoch || signal.aborted || this.updateState !== checking) return;
    this.updateCheck = undefined;
    this.updateState = result;
    this.broadcast();
  }
  private reloadDirectorSkills() {
    this.skillsState = this.skills.reload();
    this.broadcast();
  }
  private requireSpeechProfile(id: string) {
    const profile = this.preferences.speechProfiles.find((entry) => entry.id === id);
    if (!profile) throw new Error('找不到指定的语音配置档');
    return profile;
  }
  private activeSpeechProfile() {
    return this.preferences.speechProfiles.find(
      ({ id, enabled }) => enabled && id === this.preferences.activeSpeechProfileId,
    );
  }
  /** 回收长驻本地 MCP 语音子进程，配置变更或宿主退出时释放底层模型进程。 */
  private disposeMcpSpeechClient() {
    this.mcpSpeechClient?.client.dispose();
    this.mcpSpeechClient = undefined;
  }
  /** 复用同一套本地 MCP 配置的长驻子进程，避免逐句配音反复冷加载本地大模型。 */
  private synthesizeWithPooledMcp = (
    text: string,
    config: McpSpeechConfig,
    signal?: AbortSignal,
  ) => {
    const key = JSON.stringify(config);
    if (this.mcpSpeechClient?.key !== key) {
      this.disposeMcpSpeechClient();
      this.mcpSpeechClient = { key, client: new McpSpeechClient(config) };
    }
    return this.mcpSpeechClient.client.synthesize(text, signal);
  };
  private speechGateway(): SpeechGatewayDependencies {
    return {
      mcpSynthesizer: this.synthesizeWithPooledMcp,
      ...(this.options.pluginFetch ? { fetch: this.options.pluginFetch } : {}),
      ...this.options.speechGateway,
    };
  }
  /** 配音调用链统一只走语音配置档，未设默认档时回退系统朗读；不再读取插件层旧配音入口。 */
  private narrationOptions(
    {
      profileId,
      voice,
      speed,
    }: { profileId?: string | undefined; voice?: string | undefined; speed?: number | undefined },
    signal: AbortSignal,
  ) {
    const options: GenerateNarrationOptions = {
      voice,
      signal,
      gateway: this.speechGateway(),
      ...(speed !== undefined && { speed }),
    };
    if (profileId === undefined && this.options.ttsSynthesizer)
      return { options, synthesizer: this.options.ttsSynthesizer };
    const profile =
      profileId === undefined ? this.activeSpeechProfile() : this.requireSpeechProfile(profileId);
    if (profile && !profile.enabled) throw new Error('指定的语音配置档已停用');
    if (profile) return { options: { ...options, profile } };
    return { options };
  }
  private writeAgentCache(cache: AgentCatalogCache) {
    this.agentCache = cache;
    try {
      this.agentCacheStore.write(cache);
    } catch (e) {
      console.error('写入智能体目录缓存失败', e);
    }
  }
  private resolvedAgentResolution(): AgentResolutionOptions {
    return (
      this.options.agentResolution ?? {
        managedAdaptersDir: join(this.config.configDir, 'agents'),
      }
    );
  }
  private agentAvailabilitySnapshot(): AgentChannelAvailability[] {
    return this.agentAvailability.map((item) => {
      const prepareError = this.prepareAdapterErrors.get(item.id);
      return {
        ...item,
        preparing: this.preparingAdapters.has(item.id),
        ...(prepareError ? { prepareError } : {}),
      };
    });
  }
  /** 刷新本机 CLI 与 ACP 适配器探测结果，同步更新缓存并按需触发后台预热与目录拉取。 */
  private async refreshAgentDetection() {
    let found: readonly PreferredAgent[];
    if (this.options.inspectAgentAvailability) {
      const availability = await this.options.inspectAgentAvailability();
      if (this.closed) return;
      this.agentAvailability = availability;
      found = availability.filter((item) => item.status === 'ready').map((item) => item.agent);
    } else if (this.options.detectAgents) {
      found = await this.options.detectAgents();
      if (this.closed) return;
    } else {
      return;
    }
    this.detectedAgents = found;
    this.writeAgentCache({ ...this.agentCache, detectedAgents: [...found] });
    const pref = this.preferences.preferredAgent;
    const isStalePreset =
      pref !== null &&
      AGENT_PRESETS.some(
        (p) =>
          p.id === pref.id &&
          p.command === pref.command &&
          p.args.length === pref.args.length &&
          p.args.every((a, i) => a === pref.args[i]),
      ) &&
      !found.some((f) => f.id === pref.id && f.command === pref.command);
    if (isStalePreset && found.length > 0) {
      // 上次选中的预设通道在本机不存在时，自动回落为按本机已装通道探测。
      this.writeConfig({ ...this.preferences, preferredAgent: null });
      if (this.current) {
        const opened = this.current;
        void this.sequence(async () => {
          if (this.current !== opened) return;
          await opened.acp.close();
          opened.acp = this.makeHost(opened.editor, opened.queue);
          this.hydrateAndWarmup(opened);
        });
      }
    } else if (this.current && this.options.autoConnectAgent) {
      this.hydrateAndWarmup(this.current);
    }
    if (this.options.autoConnectAgent) {
      void this.probeMissingCatalogs(found);
    }
    this.broadcast();
  }
  private effectiveAgent(): PreferredAgent | null {
    return this.preferences.preferredAgent ?? this.detectedAgents[0] ?? null;
  }
  private cachedConfigsFor(agent: PreferredAgent): readonly SessionConfigItem[] | undefined {
    return this.agentCache.configs[agentCacheKey(agent)];
  }
  private saveAgentConfigs(agent: PreferredAgent, options: SessionConfigItem[]) {
    const key = agentCacheKey(agent);
    const prev = this.agentCache.configs[key];
    const now = new Date().toISOString();
    const unchanged = prev && JSON.stringify(prev) === JSON.stringify(options);
    if (unchanged && this.agentCache.updatedAt[key]) return;
    this.writeAgentCache({
      ...this.agentCache,
      configs: { ...this.agentCache.configs, [key]: options },
      updatedAt: { ...this.agentCache.updatedAt, [key]: now },
    });
    if (!unchanged) this.broadcast();
  }
  /** 静默探测尚无本地缓存（或已过期）的其它已装通道，写入 agent-cache.json 后立刻回收探测进程。 */
  private async probeMissingCatalogs(agents: readonly PreferredAgent[], force = false) {
    const active = this.effectiveAgent();
    const activeKey = active ? agentCacheKey(active) : undefined;
    for (const agent of agents) {
      if (this.closed || this.shutdown.signal.aborted) return;
      const key = agentCacheKey(agent);
      if (!force && this.current && key === activeKey) continue;
      if (!force && !this.agentCacheStore.isStale(this.agentCache, agent)) continue;
      await this.refreshAgentCatalog(agent);
    }
  }
  private async refreshAgentCatalog(agent: PreferredAgent) {
    const key = agentCacheKey(agent);
    if (this.probingKeys.has(key) || this.closed) return;
    this.probingKeys.add(key);
    try {
      const fresh = await (this.options.probeAgent
        ? this.options.probeAgent(agent, this.shutdown.signal)
        : probeAgentConfigs(agent, this.shutdown.signal, 15_000, this.resolvedAgentResolution()));
      if (this.closed || !fresh.length) return;
      const merged = mergeCachedSelection(fresh, this.agentCache.configs[key]);
      this.saveAgentConfigs(agent, merged);
      const active = this.effectiveAgent();
      if (
        this.current &&
        active &&
        agentCacheKey(active) === key &&
        this.current.editor.log.state.connection.status !== 'ready'
      ) {
        this.current.editor.log.configure(merged);
      }
    } catch {
      // 单个通道后台探测失败时保留旧缓存，不影响主工作台与其它通道。
    } finally {
      this.probingKeys.delete(key);
    }
  }
  /** 仅在启用自动预热时，先用本机缓存秒显上次模型配置，再在后台建立 ACP 会话。 */
  private hydrateAndWarmup(opened: OpenWork) {
    if (!this.options.autoConnectAgent) return;
    if (opened.editor.log.state.configOptions.length === 0) {
      const target = this.effectiveAgent();
      const cached = target ? this.cachedConfigsFor(target) : undefined;
      if (cached?.length) {
        opened.editor.log.configure(
          cached.map((item) => ({ ...item, options: [...item.options] })),
        );
      }
    }
    void opened.acp.warmup();
  }
  private makeHost(editor: WorkEditor, queue: JobQueue) {
    const directory = editor.repo.directory;
    return new AcpHostManager({
      directory,
      preferredAgent: this.preferences.preferredAgent,
      agentResolution: this.resolvedAgentResolution(),
      permissionMode: () => this.preferences.agentPermissionMode,
      log: editor.log,
      directorBootstrap: () => this.skills.buildBootstrapPrompt(),
      policy: new AcpPolicy(
        directory,
        this.options.authorizedSources?.(directory),
        this.config.path,
      ),
      cachedConfigs: (agent) => this.cachedConfigsFor(agent),
      onConfigs: (agent, options) => this.saveAgentConfigs(agent, options),
      pluginTools: () => this.pluginHost.listAgentTools(),
      ...(this.options.bridgeEntry ? { bridgeEntry: this.options.bridgeEntry } : {}),
      tool: (name, input, signal) => {
        if (this.current?.editor !== editor) throw new Error('作品已关闭');
        const current = this.current;
        const exportWork = this.options.exportWork;
        const ffmpegPath = this.preferences.ffmpegPath ?? null;
        return videoTool(
          editor,
          queue,
          this.options.frames ?? unavailableFrames,
          name,
          input,
          signal,
          {
            getGuide: (topic) => this.skills.getGuide(topic),
            speechProfiles: () => {
              const { speechProfiles, activeSpeechProfileId } = this.preferences;
              const profiles = speechProfiles
                .filter((profile) => canExposeSpeechProfileToAcp(profile, speechProfiles))
                .map((profile) => summarizeSpeechProfileForAcp(profile, speechProfiles));
              return {
                profiles,
                activeProfileId:
                  profiles.find(({ id }) => id === activeSpeechProfileId)?.id ?? null,
              };
            },
            mediaPlugins: () => {
              const all = this.pluginHost.summaries();
              const pick = (item: (typeof all)[number]) => ({
                id: item.id,
                name: item.name,
                kind: item.kind as 'media_source' | 'generative_media',
                enabled: item.enabled,
                configured: item.configured,
                tools: [...item.tools],
              });
              return {
                mediaSources: all.filter((item) => item.kind === 'media_source').map(pick),
                generativePlugins: all.filter((item) => item.kind === 'generative_media').map(pick),
              };
            },
            fetchPluginMedia: (pluginId, itemId, jobSignal) =>
              this.pluginHost.fetchMedia(
                pluginId,
                itemId,
                AbortSignal.any([jobSignal, current.media.signal]),
              ),
            generatePluginImage: (pluginId, prompt, jobSignal) => {
              const resolvedId =
                pluginId ??
                this.pluginHost
                  .summaries()
                  .find(
                    (item) => item.kind === 'generative_media' && item.enabled && item.configured,
                  )?.id;
              if (!resolvedId)
                throw new Error(
                  '尚未启用并配置图片生成插件，请先在「设置 → 扩展插件」中启用并配置',
                );
              return this.pluginHost.generateMedia(
                resolvedId,
                prompt,
                AbortSignal.any([jobSignal, current.media.signal]),
              );
            },
            onMediaIngested: () => {
              current.mediaSession.reconcileVideoProxies(true, true);
            },
            speechEngine: () => {
              if (this.options.ttsSynthesizer)
                return { provider: 'injected', label: '自定义测试配音', configured: true };
              const profile = this.activeSpeechProfile();
              if (profile) {
                const profiles = this.preferences.speechProfiles;
                const { name, driver, configured } = canExposeSpeechProfileToAcp(profile, profiles)
                  ? summarizeSpeechProfileForAcp(profile, profiles)
                  : { ...summarizeSpeechProfile(profile), name: '本机语音配置' };
                return { provider: driver, label: name, configured };
              }
              return {
                provider: 'system',
                label: process.platform === 'darwin' ? 'macOS 系统语音' : '未配置外部配音服务',
                configured: process.platform === 'darwin',
              };
            },
            narrationOptions: (input, jobSignal) =>
              this.narrationOptions(input, AbortSignal.any([jobSignal, current.media.signal])),
            defaultExportPreset: () => this.preferences.defaultExportPreset,
            saveExportSnapshot: (label) => {
              current.snapshots.unshift(editor.repo.saveSnapshot(label));
              this.broadcast();
            },
            ...(exportWork && {
              exportWork: (
                targetWork,
                preset,
                path,
                jobSignal,
                progress,
                workDirectory,
                extraOptions,
              ) =>
                exportWork(targetWork, preset, path, jobSignal, progress, workDirectory, {
                  ffmpegPath,
                  ...extraOptions,
                }),
            }),
          },
        );
      },
      staged: (path, selection) => editor.staged(path, selection?.clipId),
    });
  }
  private async detach() {
    const current = this.current;
    this.current = undefined;
    if (!current) return;
    try {
      current.mediaSession.clearAllProxyTransientRetryTimers();
      current.media.abort();
      current.queue.close();
      try {
        await current.capture.cancel();
      } finally {
        await current.acp.close();
      }
    } finally {
      current.editor.repo.close();
      this.coverRevision++;
    }
  }
  private resolvedProjectsDirectory(): string {
    return this.preferences.projectsDirectory ?? defaultProjectsDirectory();
  }
  /**
   * 经目录选择框确定新建作品或课程的落盘目录；选到系统临时目录时经宿主注入的确认框提示风险，
   * 选「重新选择」时循环重试，取消或宿主关闭时中止。程序化直传 `req.directory` 不经过本方法。
   */
  private async pickDirectoryForCreate(
    pick: () => Promise<string | undefined> | undefined,
  ): Promise<string | undefined> {
    while (true) {
      const chosen = await pick();
      if (this.closed || !chosen) return undefined;
      if (!isTemporaryLocation(chosen) || !this.options.confirmTemporaryLocation) {
        return chosen;
      }
      const decision = await this.options.confirmTemporaryLocation(chosen);
      if (this.closed) return undefined;
      if (decision === 'proceed') return chosen;
      if (decision === 'cancel') return undefined;
    }
  }
  private async open(
    req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
    episode?: { id: string; seekToTick?: number | undefined },
  ) {
    const directory =
      req.directory ??
      (req.type === 'create_work'
        ? await this.pickDirectoryForCreate(() => this.options.chooseDirectory?.('create_work'))
        : await this.options.chooseDirectory?.('open_work'));
    if (!directory) return;
    const pendingSeek =
      episode?.seekToTick === undefined
        ? undefined
        : { id: randomUUID(), tick: episode.seekToTick };
    if (
      req.type === 'open_work' &&
      this.current?.editor.repo.directory === realpathSync.native(directory) &&
      !this.current.editor.repo.requiresReopen
    ) {
      if (episode) this.course.setActiveEpisode(episode.id);
      else if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
      if (pendingSeek) this.current.pendingSeek = pendingSeek;
      else delete this.current.pendingSeek;
      this.broadcast();
      return;
    }
    if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
    let repo: WorkRepository | undefined;
    try {
      await this.detach();
      const domain = this.options.domain ?? coreDomain;
      const repository =
        req.type === 'create_work'
          ? WorkRepository.create(directory, domain.create(req.title, req.aspectRatio ?? '16:9'))
          : WorkRepository.open(directory);
      repo = repository;
      let editor: WorkEditor | undefined = undefined;
      const onEditorChanged = () => {
        if (editor && this.current?.editor === editor) {
          this.current.mediaSession.reconcileVideoProxies(false);
        }
        this.broadcast();
      };
      const makeEditor =
        this.options.createWorkEditor ??
        ((...args: ConstructorParameters<typeof WorkEditor>) => new WorkEditor(...args));
      const createdEditor = makeEditor(
        repo,
        new SessionLog(repo.index, onEditorChanged),
        withNarrationDrafts(domain, repo.directory),
        onEditorChanged,
        () => this.preferences.agentPermissionMode !== 'approval_required',
      );
      editor = createdEditor;
      const queue = new JobQueue();
      queue.subscribe((job) => {
        repository.index.saveJob(job);
        if (this.current?.editor === createdEditor) this.broadcast();
      });
      const acp = this.makeHost(createdEditor, queue);
      const snapshots = repo.listSnapshots();
      createdEditor.view();
      this.writeConfig({
        ...this.preferences,
        // 最近作品不设条数上限，按路径去重并置顶，欢迎页自行分页展示。
        recentWorks: [
          {
            path: repo.directory,
            title: repo.work.metadata.title,
            aspectRatio: repo.work.aspectRatio,
            updatedAt: new Date().toISOString(),
          },
          ...this.preferences.recentWorks.filter((r) => r.path !== repository.directory),
        ],
      });
      const capture = new MacCaptureHost(
        createdEditor,
        this.options.captureRunner ?? nativeCaptureRunner,
        this.broadcast,
      );
      if (episode) this.course.setActiveEpisode(episode.id);
      const media = new AbortController();
      const mediaSession: WorkMediaSession = new WorkMediaSession(
        createdEditor,
        media.signal,
        () => !this.closed && this.current?.mediaSession === mediaSession,
        this.broadcast,
        () => this.preferences.ffmpegPath,
        {
          ...(this.options.ensureVideoProxy && { ensureVideoProxy: this.options.ensureVideoProxy }),
          ...(this.options.readReadyVideoProxy && {
            readReadyVideoProxy: this.options.readReadyVideoProxy,
          }),
          ...(this.options.hashFileHandle && { hashFileHandle: this.options.hashFileHandle }),
          ...(this.options.hashProxyFileHandle && {
            hashProxyFileHandle: this.options.hashProxyFileHandle,
          }),
          ...(this.options.openProxyFileForRead && {
            openProxyFileForRead: this.options.openProxyFileForRead,
          }),
        },
      );
      this.current = {
        editor: createdEditor,
        acp,
        queue,
        narration: Promise.resolve(),
        snapshots,
        capture,
        media,
        mediaSession,
        portraitWarnings: [],
        ...(pendingSeek && { pendingSeek }),
      };
      // 打开作品时在后台串行补生成缺失或过期的视频代理，不阻塞打开；切换或关闭作品时随 media.signal 中止。
      this.current.mediaSession.reconcileVideoProxies(false);
      this.hydrateAndWarmup(this.current);
    } catch (e) {
      this.current = undefined;
      if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
      repo?.close();
      throw e;
    } finally {
      this.broadcast();
    }
  }
  /** 目录选择和课节切换与作品写锁共用生命周期队列。 */
  private async openCourse(
    req: Extract<DesktopRequest, { type: 'open_course' | 'create_course' }>,
  ) {
    const directory =
      req.directory ??
      (req.type === 'create_course'
        ? await this.pickDirectoryForCreate(() =>
            this.options.chooseCourseDirectory?.('create_course'),
          )
        : await this.options.chooseCourseDirectory?.('open_course'));
    if (!directory) return;
    const opened =
      req.type === 'create_course'
        ? this.course.createCourse(directory, req)
        : this.course.openCourse(directory);
    try {
      await this.detach();
      this.writeConfig({
        ...this.preferences,
        // 最近课程不设条数上限，按路径去重并置顶，欢迎页自行分页展示。
        recentCourses: [
          {
            path: opened.courseDirectory,
            title: opened.course.metadata.title,
            aspectRatio: opened.course.styleTemplate.aspectRatio,
            updatedAt: new Date().toISOString(),
          },
          ...this.preferences.recentCourses.filter((r) => r.path !== opened.courseDirectory),
        ],
      });
    } finally {
      this.broadcast();
    }
  }
  /** 延迟处理后必须仍指向原作品，任务取消、关闭或磁盘异常都禁止落盘。 */
  private assertOpen(current: OpenWork, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.closed || this.current !== current) throw new Error('原作品已关闭');
    if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  }
  /** 内置音乐和自录口播按指纹复用登记，归档与入轨共用一次提交和撤销。 */
  private commitAudio(
    editor: WorkEditor,
    wav: Uint8Array,
    digest: string,
    durationTicks: number,
    relativePath: string,
    placement: (assetId: string) => WorkCommand[],
  ) {
    const { repo } = editor;
    const before = repo.work;
    const existing = before.assets.find((asset) => asset.sha256 === digest);
    if (existing && existing.kind !== 'audio') throw new Error('录音指纹与非音频素材冲突');
    if (
      existing &&
      (existing.location.kind !== 'archived' || existing.location.path !== relativePath)
    )
      return editor.command(placement(existing.id));
    const path = workPath(repo.directory, relativePath);
    const asset: AssetRecord = existing ?? {
      id: randomUUID(),
      kind: 'audio',
      durationTicks,
      sha256: digest,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: relativePath },
    };
    const commands = placement(asset.id);
    if (!existing) commands.unshift({ type: 'register_asset', asset });
    let created = false;
    try {
      editor.command(commands, () => {
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (stat) {
          if (!stat.isFile() || stat.nlink !== 1 || sha256(readFileSync(path)) !== digest)
            throw new Error('音频归档路径已被其他内容占用：' + asset.location.path);
          return;
        }
        mkdirSync(dirname(path), { recursive: true });
        createFileAtomic(workPath(repo.directory, asset.location.path), wav);
        created = true;
      });
    } catch (error) {
      // 清单未提交时回收本次新文件；成功后保留原件，供撤销与重做继续引用。
      if (created && repo.work === before) unlinkSync(path);
      throw error;
    }
  }
  private insertBgm(
    editor: WorkEditor,
    req: Extract<DesktopRequest, { type: 'insert_bgm_preset' }>,
  ) {
    const { work } = editor.repo;
    if (req.trackId && !work.tracks.some(({ id, kind }) => id === req.trackId && kind === 'audio'))
      throw new Error('找不到目标音频轨道');
    const { wav, durationTicks, sha256: digest } = synthesizeBgmPreset(req.presetId);
    const label = BGM_PRESET_CATALOG.find(({ id }) => id === req.presetId)?.label ?? '背景音乐';
    const loop = req.loopToEnd !== false;
    const timeline = editor.domain.resolve(work);
    const workEndTicks = timeline.clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
    const range = { startTick: 0, endTick: (loop && workEndTicks) || durationTicks };
    const track = availableAudioTrack(work, timeline.clips, 'audio', range, req.trackId);
    const trackId = track?.id ?? randomUUID();
    this.commitAudio(
      editor,
      wav,
      digest,
      durationTicks,
      `assets/bgm-${req.presetId}-${digest.slice(0, 12)}.wav`,
      (assetId) => {
        const commands: WorkCommand[] = [];
        if (!track)
          commands.push({
            type: 'add_track',
            track: { id: trackId, kind: 'audio', title: '背景音乐' },
          });
        commands.push({
          type: 'add_clip',
          trackId,
          clip: ClipSchema.parse({
            id: randomUUID(),
            title: label,
            range,
            activeTakeId: 'original',
            takes: [
              {
                id: 'original',
                label,
                payload: {
                  kind: 'media',
                  assetId,
                  stream: 'audio',
                  playback: { mode: 'play', speed: 1, reverse: false, loop },
                },
              },
            ],
          }),
        });
        return commands;
      },
    );
  }
  private async saveRecordedVoice(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'save_recorded_voice' }>,
  ) {
    const { editor } = current;
    const { work } = editor.repo;
    const { wav, durationTicks } = decodeVoiceWav(req.wavBase64);
    const digest = sha256(wav);
    const requestedTrack = work.tracks.find((item) =>
      req.clipId ? item.clips.some(({ id }) => id === req.clipId) : item.id === req.trackId,
    );
    if ((req.trackId || req.clipId) && requestedTrack?.kind !== 'voice')
      throw new Error('请选择人声轨或旁白片段');
    const range = { startTick: req.startTick, endTick: req.startTick + durationTicks };
    const track = req.clipId
      ? requestedTrack
      : availableAudioTrack(work, editor.domain.resolve(work).clips, 'voice', range, req.trackId);
    const trackId = track?.id ?? randomUUID();
    const clipId = req.clipId ?? randomUUID();
    this.commitAudio(
      editor,
      wav,
      digest,
      durationTicks,
      `assets/voice-rec-${digest.slice(0, 12)}.wav`,
      (assetId) => {
        const clip = track?.clips.find(({ id }) => id === req.clipId);
        if (clip) {
          if (clip.locks.locked || clip.locks.elementIds.length)
            throw new Error('旁白已定稿，无法绑定录音');
          const old = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
          if (old?.kind !== 'narration') throw new Error('请选择人声轨上的旁白片段');
          const take = {
            id: randomUUID(),
            label: '自录口播',
            payload: NarrationPayloadSchema.parse({
              ...old,
              assetId,
              words: old.words.filter(({ endTick }) => endTick <= durationTicks),
            }),
          };
          const retime = retimeNarration(editor, clip, take, durationTicks, {
            retimeStrategy: 'ripple',
          });
          return narrationCommands(clip, take, retime);
        }
        const text = req.text?.trim() || '自录口播';
        const commands: WorkCommand[] = [];
        if (!track)
          commands.push({
            type: 'add_track',
            track: { id: trackId, kind: 'voice', title: '人声' },
          });
        commands.push({
          type: 'add_clip',
          trackId,
          clip: ClipSchema.parse({
            id: clipId,
            title: text,
            activeTakeId: 'original',
            range,
            takes: [
              {
                id: 'original',
                label: '自录口播',
                payload: { kind: 'narration', text, assetId, words: [] },
              },
            ],
          }),
        });
        return commands;
      },
    );
    // 本地 MCP 配音插件没有 ASR；只调用明确启用且已配置的词级转写服务。
    if (
      !req.autoAlign ||
      !this.pluginHost
        .summaries()
        .some(
          ({ id, enabled, configured }) => id === OPENAI_SPEECH_PLUGIN_ID && enabled && configured,
        )
    )
      return;
    try {
      await this.alignVoice(current, { type: 'align_voice_asr', clipId, detectSilences: true });
    } catch {
      // 录音已经提交，转写失败可以从现有旁白再次发起。
      if (this.current === current && !this.closed)
        editor.log.add('system', {
          kind: 'text',
          text: '录音已保存，自动语音对齐失败。可选择该片段后重试。',
        });
    }
  }
  private async alignVoice(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'align_voice_asr' }>,
  ) {
    const { editor, media } = current;
    const { repo } = editor;
    const before = repo.work;
    const signal = AbortSignal.any([media.signal, this.shutdown.signal]);
    const alignment = await alignVoiceClipWithAsr(
      before,
      repo.directory,
      req.clipId,
      (audio, signal) => this.pluginHost.alignAudio(audio, signal, req.pluginId),
      {
        signal,
        ...(req.detectSilences === undefined ? {} : { detectSilences: req.detectSilences }),
      },
    );
    await this.sequence(async () => {
      const check = () => {
        this.assertOpen(current, signal);
        if (before !== repo.work) throw new Error('识别期间作品已修改，请重新发起口播对齐');
      };
      check();
      const transcript = EditProposalSchema.parse({
        summary: '对齐口播转写',
        commands: alignment.commands,
      });
      if (!alignment.roughCutMedia || !alignment.roughCutCommands) {
        editor.propose(transcript, { requireReview: true });
        if (alignment.roughCutWarning)
          editor.log.add('system', { kind: 'text', text: alignment.roughCutWarning });
        return;
      }
      const rough = alignment.roughCutMedia;
      const ingested = await ingestGeneratedMedia(repo.directory, before, rough.media, rough.asset);
      try {
        check();
        // 入库去重可能复用另一个素材 ID，修改卡必须引用实际登记项。
        const aligned = alignment.commands.find((command) => command.type === 'add_take');
        const alignedWordEnd =
          aligned?.take.payload.kind === 'narration'
            ? (aligned.take.payload.words.at(-1)?.endTick ?? 0)
            : 0;
        // 原规划仅检查旧候选；当前新增的完整对齐版本也要保留全部词锚。
        const commands = alignment.roughCutCommands
          .filter(
            (command) =>
              command.type !== 'trim_clip' ||
              command.range.endTick - command.range.startTick >= alignedWordEnd,
          )
          .map((command) =>
            command.type === 'add_take' && command.take.payload.kind === 'narration'
              ? {
                  ...command,
                  take: {
                    ...command.take,
                    payload: { ...command.take.payload, assetId: ingested.asset.id },
                  },
                }
              : command,
          );
        const proposal = EditProposalSchema.parse({ summary: '去除口播长静音', commands });
        editor.domain.propose(
          WorkDocumentSchema.parse(editor.domain.apply(before, ingested.commands)),
          proposal,
        );
        // 只登记供预览使用的派生录音，两种版本的时间轴改动都留在待审卡。
        editor.command(ingested.commands);
        editor.propose(transcript, { requireReview: true });
        editor.propose(proposal, { requireReview: true });
      } catch (error) {
        if (!repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path))
          ingested.discard?.();
        throw error;
      }
    });
  }
  private async searchMedia(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'invoke_plugin_media_search' }>,
  ) {
    const signal = AbortSignal.any([current.media.signal, this.shutdown.signal]);
    const items = await this.pluginHost.searchMedia(req.pluginId, req.query, signal);
    this.assertOpen(current, signal);
    const results = items
      .filter((item) => !req.mediaKind || item.kind === req.mediaKind)
      .slice(0, req.limit ?? 8);
    const titles = results.map(({ title }) =>
      this.pluginHost
        .redactSecrets(title)
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 160),
    );
    current.editor.log.add('system', {
      kind: 'text',
      text: results.length
        ? '素材搜索返回 ' + results.length + ' 项：' + titles.join('、')
        : '没有找到匹配的素材',
    });
  }
  private generateMedia(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'invoke_plugin_generate_media' }>,
  ) {
    const { editor, queue } = current;
    const { repo } = editor;
    // 当前生成插件是图片槽位，参数由插件设置提供。
    if ((req.mediaKind && req.mediaKind !== 'image') || Object.keys(req.params ?? {}).length)
      throw new Error('当前生成插件仅支持图片，请在插件设置中配置生成参数');
    const assertTargetCanGenerate = () => {
      if (!req.clipId) return;
      const targetTrack = repo.work.tracks.find((track) =>
        track.clips.some((clip) => clip.id === req.clipId),
      );
      const target = targetTrack?.clips.find((clip) => clip.id === req.clipId);
      if (!target) throw new Error('找不到目标片段');
      if (targetTrack?.kind === 'audio' || targetTrack?.kind === 'voice')
        throw new Error('生成图片需要目标画面片段');
      if (target.locks.locked || target.locks.elementIds.length > 0)
        throw new Error('目标片段已定稿');
    };
    assertTargetCanGenerate();
    // 外部生成式媒体接口为单次请求-响应模型、无增量进度回调，采用 10 分钟总时长上限覆盖慢速排队与高分辨率生成。
    queue.enqueue(
      { title: '生成媒体素材', kind: 'generate' },
      async (signal) => {
        // 任务排队期间也可能定稿，真正调用生成插件前以当前作品复核。
        assertTargetCanGenerate();
        const media = await this.pluginHost.generateMedia(req.pluginId, req.prompt, signal);
        await this.sequence(async () => {
          this.assertOpen(current, signal);
          const work = repo.work;
          const ingested = await ingestGeneratedMedia(repo.directory, work, media);
          try {
            this.assertOpen(current, signal);
            if (repo.work !== work) throw new Error('素材登记期间作品已修改，请重试');
            const proposal = EditProposalSchema.parse({
              summary: req.clipId ? '添加生成素材候选' : '将生成素材加入时间轴',
              commands: this.generatedMediaCommands(editor, ingested.asset, req.clipId),
            });
            const withAsset = WorkDocumentSchema.parse(
              editor.domain.apply(work, ingested.commands),
            );
            editor.domain.propose(withAsset, proposal);
            editor.command(ingested.commands);
            editor.propose(proposal, { requireReview: true });
          } catch (error) {
            if (
              !repo.work.assets.some(
                (asset) => asset.location.path === ingested.asset.location.path,
              )
            )
              ingested.discard?.();
            throw error;
          }
        });
      },
      { timeout: { kind: 'total', ms: GENERATE_MEDIA_TIMEOUT_MS } },
    );
  }
  private generatedMediaCommands(
    editor: WorkEditor,
    asset: AssetRecord,
    clipId?: string,
  ): ProposedCommand[] {
    const { work } = editor.repo;
    const trackKind = mediaTrackKind(asset.kind);
    if (!trackKind) throw new Error('生成素材类型不可入轨');
    const track = work.tracks.find((item) =>
      clipId ? item.clips.some((clip) => clip.id === clipId) : item.kind === trackKind,
    );
    if (clipId && (!track || track.kind === 'audio' || track.kind === 'voice'))
      throw new Error('生成图片需要目标画面片段');
    const startTick = track
      ? editor.domain
          .resolve(work)
          .clips.reduce(
            (end, clip) => (clip.trackId === track.id ? Math.max(end, clip.range.endTick) : end),
            0,
          )
      : 0;
    const clip = createMediaClip(asset, '生成素材', startTick, randomUUID(), randomUUID());
    const take = clip.takes[0];
    if (clipId && take) return [{ type: 'add_take', clipId, take }];
    if (track) return [{ type: 'add_clip', trackId: track.id, clip }];
    const trackId = randomUUID();
    return [
      { type: 'add_track', track: { id: trackId, kind: trackKind, title: '生成素材' } },
      { type: 'add_clip', trackId, clip },
    ];
  }
  private sequence(action: () => Promise<void>) {
    const result = this.lifecycle.then(action);
    this.lifecycle = result.catch(() => {});
    return result;
  }
  /** 仅允许读取或修改已登记的最近作品/课程、当前打开作品及当前课程下课节的封面。 */
  private authorizeCoverDirectory(kind: ProjectCoverKind, directory: string): string {
    const allowed = new Set<string>();
    const add = (candidate: string | undefined) => {
      if (!candidate) return;
      allowed.add(candidate);
      try {
        allowed.add(realpathSync.native(candidate));
      } catch {
        // 已删除或尚未就绪的历史目录仍保留原始登记值用于校验。
      }
    };
    if (kind === 'work') {
      for (const entry of this.preferences.recentWorks) add(entry.path);
      add(this.current?.editor.repo.directory);
      const course = this.courseSnapshot();
      if (course) {
        for (const episode of course.episodes) {
          try {
            add(courseEpisodeDirectory(course.courseDirectory, episode.relativeDir));
          } catch {
            // 忽略异常课节目录，避免阻断其他有效封面。
          }
        }
      }
    } else {
      for (const entry of this.preferences.recentCourses) add(entry.path);
      add(this.courseSnapshot()?.courseDirectory);
    }
    let canonical = directory;
    try {
      canonical = realpathSync.native(directory);
    } catch {
      // 目录不存在时仍必须先过白名单，防止枚举磁盘路径。
    }
    if (!allowed.has(directory) && !allowed.has(canonical))
      throw new Error('拒绝访问未登记作品或课程的封面路径');
    return canonical;
  }
  /** 读取已登记作品或课程封面：优先自定义封面，缺省生成并缓存默认第一帧。 */
  async readProjectCover(rawKind: unknown, rawDirectory: unknown): Promise<ProjectCover | null> {
    if (this.closed) throw new Error('工作台已关闭');
    const kind = ProjectCoverKindSchema.parse(rawKind);
    const directory = this.authorizeCoverDirectory(kind, IdSchema.parse(rawDirectory));
    return this.covers.readCover(kind, directory);
  }
  /** 正式素材按清单寻址；待审配音仅在工作台正在试看该卡时可读取。 */
  async readAsset(raw: unknown) {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const opened = this.current;
    const editor = opened?.editor;
    if (!opened || !editor || this.closed) throw new Error('请先打开作品');
    const { repo } = editor;
    const asset = opened.mediaSession.findActiveAsset(id);
    if (!asset) throw new Error('素材未登记');
    if (isDraftNarrationAsset(id) && !repo.work.assets.some((item) => item.id === id)) {
      const { wav } = readNarrationDraft(repo.directory, id);
      return { mimeType: 'audio/wav', bytes: new Uint8Array(wav) };
    }
    const { mimeType, bytes } = await readAssetBytes(repo.directory, asset);
    if (
      this.closed ||
      this.current !== opened ||
      opened.mediaSession.findActiveAsset(id)?.sha256 !== asset.sha256
    )
      throw new Error('读取期间作品或素材登记已变更');
    return { mimeType, bytes: new Uint8Array(bytes) };
  }
  /**
   * 仅供主进程只读媒体协议解析当前打开作品中的已登记视频素材或其已就绪代理。
   * 原件读取通过共享在途表/正负身份缓存核验 SHA-256，流读取中每块做廉价内存检查，视图/sha256 与 fstat 复核同频节流；
   * 代理读取优先复用磁盘身份未变的缓存索引，校验失败时标记 failed 并广播、返回 not_found 且最多自动重试 1 次。
   */
  async resolveMediaStream(
    kind: 'asset' | 'proxy',
    rawAssetId: string,
    signal?: AbortSignal,
  ): Promise<MediaStreamResolution> {
    const parsedId = IdSchema.safeParse(rawAssetId);
    if (!parsedId.success) return { status: 'not_found' };
    await this.lifecycle;
    const opened = this.current;
    if (!opened || this.closed) return { status: 'forbidden' };
    return opened.mediaSession.resolveMediaStream(kind, parsedId.data, signal);
  }
  /** 读取当前打开作品中已就绪视频代理的 v2 帧映射索引，不包含任何磁盘路径；磁盘校验失败时触发坏损自愈。 */
  async readVideoProxyIndex(raw: unknown): Promise<VideoProxyIndex> {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const opened = this.current;
    if (!opened || this.closed) throw new Error('请先打开作品');
    return opened.mediaSession.readVideoProxyIndex(id);
  }
  /** 接收渲染进程上报的代理解码永久失败事件，按内容哈希复核后自愈或标记失败（见 WorkMediaSession）。 */
  async reportProxyDecodeFailure(raw: unknown): Promise<void> {
    const { assetId, sourceSha256 } = ProxyDecodeFailureReportSchema.parse(raw);
    await this.lifecycle;
    const opened = this.current;
    if (!opened || this.closed) return;
    return opened.mediaSession.reportProxyDecodeFailure(assetId, sourceSha256);
  }
  /** 独立于作品的只读试听，只返回经网关校验的 WAV 字节。 */
  async previewSpeechProfile(rawProfileId: unknown, rawSampleText?: unknown) {
    if (this.closed) throw new Error('工作台已关闭');
    const profileId = IdSchema.parse(rawProfileId);
    // NUL 不是朗读文本，经既有试听入口取消指定配置的请求。
    if (rawSampleText === '\0') {
      if (this.speechPreview?.profileId === profileId) this.speechPreview.abort.abort();
      throw new Error('已停止试听');
    }
    const profile = this.requireSpeechProfile(profileId);
    if (rawSampleText !== undefined && typeof rawSampleText !== 'string')
      throw new Error('试听示例必须是文本');
    const text = Array.from(rawSampleText?.trim().slice(0, 400) ?? '')
      .slice(0, 200)
      .join('');
    this.speechPreview?.abort.abort();
    const preview = { profileId, abort: new AbortController() };
    this.speechPreview = preview;
    const signal = AbortSignal.any([this.shutdown.signal, preview.abort.signal]);
    try {
      const { wav } = await synthesizeWithSpeechGateway(
        { profile, text: text || defaultSpeechSample, signal },
        this.speechGateway(),
      );
      return { mimeType: 'audio/wav' as const, bytes: new Uint8Array(wav) };
    } finally {
      if (this.speechPreview === preview) this.speechPreview = undefined;
    }
  }
  /** 内置预设在进程内按枚举缓存，调用方只收到独立字节副本。 */
  previewAudioPreset(rawKind: unknown, rawPresetId: unknown) {
    if (this.closed) throw new Error('工作台已关闭');
    if (rawKind !== 'sfx' && rawKind !== 'bgm') throw new Error('找不到音频预设类型');
    const id =
      rawKind === 'sfx'
        ? SfxPresetIdSchema.parse(rawPresetId)
        : BgmPresetIdSchema.parse(rawPresetId);
    const key = rawKind + ':' + id;
    let audio = this.presetAudio.get(key);
    if (!audio) {
      const { wav } =
        rawKind === 'sfx'
          ? synthesizeSfxPreset(SfxPresetIdSchema.parse(id))
          : synthesizeBgmPreset(BgmPresetIdSchema.parse(id));
      audio = { mimeType: 'audio/wav', bytes: wav };
      this.presetAudio.set(key, audio);
    }
    return { ...audio, bytes: new Uint8Array(audio.bytes) };
  }
  /** 仅编译并返回当前正式作品或试看投影中实际引用的自定义画面纯 JS 源码。 */
  async readCustomScene(raw: unknown): Promise<string> {
    const scenePath = validateCustomScenePath(IdSchema.parse(raw));
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const view = editor.view();
    let runtime: 'svg' | 'canvas2d' | 'three' | undefined;
    for (const track of view.work.tracks) {
      for (const clip of track.clips) {
        for (const take of clip.takes) {
          if (take.payload.kind === 'custom_scene' && take.payload.path === scenePath) {
            runtime = take.payload.runtime ?? 'svg';
            break;
          }
        }
        if (runtime) break;
      }
      if (runtime) break;
    }
    if (!runtime) throw new Error('自定义画面未在当前作品中引用：' + scenePath);
    return loadCompiledCustomScene(editor.repo.directory, scenePath, runtime);
  }
  /** 读取当前作品或试看投影中实际引用的自定义画面原始源码文本（保留注释与 TS 类型）。 */
  async readCustomSceneSource(raw: unknown): Promise<string> {
    const scenePath = validateCustomScenePath(IdSchema.parse(raw));
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const view = editor.view();
    const referenced = view.work.tracks.some((track) =>
      track.clips.some((clip) =>
        clip.takes.some(
          (take) => take.payload.kind === 'custom_scene' && take.payload.path === scenePath,
        ),
      ),
    );
    if (!referenced) throw new Error('自定义画面未在当前作品中引用：' + scenePath);
    return loadRawCustomScene(editor.repo.directory, scenePath);
  }
  /** 校验并原子保存当前作品正式引用的自定义画面源码，禁止改写暂存区或已定稿锁定片段。 */
  async saveCustomSceneSource(rawPath: unknown, rawSource: unknown): Promise<void> {
    const scenePath = PublishedScenePathSchema.parse(IdSchema.parse(rawPath));
    if (typeof rawSource !== 'string') throw new Error('自定义画面源码必须是字符串');
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const work = editor.repo.work;
    let runtime: 'svg' | 'canvas2d' | 'three' | undefined;
    for (const track of work.tracks) {
      for (const clip of track.clips) {
        const matched = clip.takes.find(
          (take) => take.payload.kind === 'custom_scene' && take.payload.path === scenePath,
        );
        if (!matched) continue;
        if (clip.locks.locked) throw new Error('引用该画面的片段已定稿锁定，请先解锁再编辑源码');
        if (!runtime && matched.payload.kind === 'custom_scene') {
          runtime = matched.payload.runtime ?? 'svg';
        }
      }
    }
    if (!runtime) throw new Error('自定义画面未在当前正式作品中引用：' + scenePath);
    // 先完整通过语法转译、静态安全门禁与沙箱编译验证，再经临时文件原子替换落盘。
    transpileCustomSceneSource(rawSource, scenePath, runtime);
    const full = workPath(editor.repo.directory, scenePath);
    writeFileAtomic(full, rawSource);
    this.broadcast();
  }
  /** 导出前只读预检：检查素材缺失/指纹、授权状态、自定义画面编译与关键帧排版。 */
  async preflightExport(raw?: unknown) {
    const aspectRatios =
      raw === undefined ? undefined : AspectRatioSchema.array().min(1).parse(raw);
    await this.lifecycle;
    const repo = this.current?.editor.repo;
    if (!repo || this.closed) throw new Error('请先打开作品');
    return runExportPreflight(
      repo.work,
      repo.directory,
      aspectRatios ?? [repo.work.aspectRatio],
      this.shutdown.signal,
    );
  }
  /** 系统只读枚举随工作台退出取消；路径绝不由 renderer 提供。 */
  async listCaptureWindows() {
    this.shutdown.signal.throwIfAborted();
    return (this.options.captureRunner ?? nativeCaptureRunner).list(this.shutdown.signal);
  }
  /** 对当前正式作品按 ID 查找，缺少旁车时返回空事件文档。 */
  async readCaptureEvents(raw: unknown) {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const repo = this.current?.editor.repo;
    if (!repo || this.closed) throw new Error('请先打开作品');
    const asset = repo.work.assets.find((a) => a.id === id);
    if (!asset) throw new Error('素材未登记');
    const events = await registeredCaptureEvents(repo.directory, asset);
    if (
      this.closed ||
      this.current?.editor.repo !== repo ||
      !repo.work.assets.some(
        (a) =>
          a.id === id &&
          a.sha256 === asset.sha256 &&
          a.location.path === asset.location.path &&
          a.location.kind === asset.location.kind,
      )
    )
      throw new Error('读取期间作品或素材登记已变更');
    return events;
  }
  async dispatch(raw: unknown) {
    const req = DesktopRequestSchema.parse(raw);
    if (this.closed) throw new Error('工作台已关闭');
    if (req.type === 'create_work' || req.type === 'open_work')
      return this.sequence(() => this.open(req));
    if (req.type === 'close_work')
      return this.sequence(async () => {
        if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
        try {
          await this.detach();
        } finally {
          this.broadcast();
        }
      });
    if (req.type === 'create_course' || req.type === 'open_course')
      return this.sequence(() => this.openCourse(req));
    if (req.type === 'close_course')
      return this.sequence(async () => {
        const hadOpenEpisode = this.course.activeEpisodeId !== null;
        this.course.closeCourse();
        try {
          if (hadOpenEpisode) await this.detach();
        } finally {
          this.broadcast();
        }
      });
    if (req.type === 'open_course_episode')
      return this.sequence(() =>
        this.open(
          { type: 'open_work', directory: this.course.resolveEpisodeDirectory(req.episodeId) },
          { id: req.episodeId, seekToTick: req.seekToTick },
        ),
      );
    if (req.type === 'apply_course_style')
      return this.sequence(async () => {
        const episodeId = req.episodeId ?? this.course.activeEpisodeId ?? undefined;
        const editor = this.current?.editor;
        if (
          episodeId &&
          editor &&
          this.course.resolveEpisodeDirectory(episodeId) === editor.repo.directory
        ) {
          if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
          this.course.applyStyleToEpisode(episodeId, editor.repo, (work) => editor.edit(work));
        } else {
          this.course.applyStyleToEpisode(episodeId);
          this.broadcast();
        }
      });
    if (req.type === 'generate_tts') {
      await this.lifecycle;
      const current = this.current;
      if (!current || this.closed) throw new Error('请先打开作品');
      const signal = AbortSignal.any([current.media.signal, this.shutdown.signal]);
      // 同一作品的配音保持串行，切换作品可独立取消这些请求。
      const result = current.narration.then(() => {
        this.assertOpen(current, signal);
        const { options, synthesizer } = this.narrationOptions(req, signal);
        return generateNarration(
          current.editor,
          req.clipId,
          {
            ...options,
            ...(req.retimeStrategy && { retimeStrategy: req.retimeStrategy }),
            ...(req.keepPreviousTake !== undefined && { keepPreviousTake: req.keepPreviousTake }),
          },
          synthesizer,
        );
      });
      current.narration = result.catch(() => {});
      return result;
    }
    // 等待选择器或媒体探测时持有当前作品的生命周期。
    if (req.type === 'import_asset' || req.type === 'trim_capture_idles')
      return this.sequence(async () => {
        const current = this.current;
        if (!current) throw new Error('请先打开作品');
        const { editor } = current;
        if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
        if (req.type === 'trim_capture_idles') return trimCaptureIdles(editor, req.clipId);
        if (!req.filePath && !this.options.chooseAssetFile)
          throw new Error('素材文件选择器尚未接通');
        const path = req.filePath ?? (await this.options.chooseAssetFile?.());
        if (path) {
          const work = editor.repo.work;
          const { asset, commands, verifiedIdentity } = await ingestAsset(
            editor.repo.directory,
            work,
            path,
            req,
          );
          this.assertOpen(current, this.shutdown.signal);
          if (editor.repo.work !== work) throw new Error('导入期间作品已修改，请重试');
          editor.command(commands);
          // 导入已对原件做过流式 SHA-256，且前后两次 stat 一致时预热身份缓存，避免首播与代理生成重复整段哈希。
          if (verifiedIdentity && asset.kind === 'video')
            current.mediaSession.rememberVerifiedAsset(asset.id, asset.sha256, verifiedIdentity);
        }
      });
    if (req.type === 'reset_session')
      return this.sequence(async () => {
        const current = this.current;
        if (!current) throw new Error('请先打开作品');
        await current.acp.close();
        current.editor.log.clearSavedSession();
        if (req.clearHistory) {
          current.editor.endPreview();
          current.editor.log.clearMessages();
        }
        current.acp = this.makeHost(current.editor, current.queue);
        this.hydrateAndWarmup(current);
        this.broadcast();
      });
    if (
      req.type === 'create_conversation' ||
      req.type === 'select_conversation' ||
      req.type === 'delete_conversation'
    )
      return this.sequence(async () => {
        const current = this.current;
        if (!current) throw new Error('请先打开作品');
        const prevActive = current.editor.log.state.activeConversationId;
        if (req.type === 'create_conversation') {
          await current.acp.close();
          current.editor.endPreview();
          current.editor.log.createConversation();
        } else if (req.type === 'select_conversation') {
          if (req.conversationId === prevActive) return;
          await current.acp.close();
          current.editor.endPreview();
          current.editor.log.selectConversation(req.conversationId);
        } else {
          const deletingActive = req.conversationId === prevActive;
          if (deletingActive) {
            await current.acp.close();
            current.editor.endPreview();
          }
          current.editor.log.deleteConversation(req.conversationId);
          if (!deletingActive) {
            this.broadcast();
            return;
          }
        }
        current.acp = this.makeHost(current.editor, current.queue);
        this.hydrateAndWarmup(current);
        this.broadcast();
      });
    if (req.type === 'configure_plugin')
      return this.sequence(async () => {
        const prevTools = this.pluginHost
          .listAgentTools()
          .map((t) => t.name)
          .join(',');
        const nextPlugins = this.pluginHost.mergeSettings(req.pluginId, req.enabled, req.settings);
        this.writeConfig({ ...this.preferences, plugins: nextPlugins });
        this.pluginHost.reload(nextPlugins);
        const nextTools = this.pluginHost
          .listAgentTools()
          .map((t) => t.name)
          .join(',');
        // 若插件工具集合变化且已有打开作品，重建会话使新工具即刻挂载到内置 stdio 桥。
        if (this.current && prevTools !== nextTools) {
          const opened = this.current;
          await opened.acp.close();
          opened.acp = this.makeHost(opened.editor, opened.queue);
          this.hydrateAndWarmup(opened);
        }
        this.broadcast();
      });
    if (req.type === 'cancel_prompt') {
      await this.current?.acp.cancelPrompt();
      return;
    }
    if (req.type === 'set_preferred_agent')
      return this.sequence(async () => {
        const current = this.current;
        await current?.acp.close();
        try {
          this.writeConfig({ ...this.preferences, preferredAgent: req.preferredAgent });
        } finally {
          // 偏好落盘失败时仍可按旧偏好重连；作品、消息和待审卡继续使用原编辑器。
          if (current) {
            current.acp = this.makeHost(current.editor, current.queue);
            if (current.editor.log.state.connection.status === 'failed')
              current.editor.log.connect({ status: 'disconnected' });
            this.hydrateAndWarmup(current);
          }
          this.broadcast();
        }
      });
    if (req.type === 'prepare_agent_adapter') {
      if (this.preparingAdapters.has(req.agentId)) return;
      this.preparingAdapters.add(req.agentId);
      this.prepareAdapterErrors.delete(req.agentId);
      this.broadcast();
      try {
        if (this.options.prepareAgentAdapter) {
          await this.options.prepareAgentAdapter(req.agentId, this.shutdown.signal);
        } else {
          const dirs = await agentSearchDirs();
          const resolution = this.resolvedAgentResolution();
          await prepareManagedAgentAdapter(req.agentId, {
            managedDir: resolution.managedAdaptersDir ?? join(this.config.configDir, 'agents'),
            dirs,
            resolveExecutable,
            signal: this.shutdown.signal,
          });
        }
        if (this.closed) return;
        this.preparingAdapters.delete(req.agentId);
        this.prepareAdapterErrors.delete(req.agentId);
        await this.refreshAgentDetection();
        const shouldReconnect =
          !this.preferences.preferredAgent || this.preferences.preferredAgent.id === req.agentId;
        if (shouldReconnect && this.current) {
          const opened = this.current;
          await this.sequence(async () => {
            if (this.current !== opened) return;
            await opened.acp.close();
            opened.acp = this.makeHost(opened.editor, opened.queue);
            if (opened.editor.log.state.connection.status === 'failed')
              opened.editor.log.connect({ status: 'disconnected' });
            this.hydrateAndWarmup(opened);
            this.broadcast();
          });
        }
      } catch (error) {
        this.preparingAdapters.delete(req.agentId);
        this.prepareAdapterErrors.set(
          req.agentId,
          error instanceof Error ? error.message : String(error),
        );
        this.broadcast();
        throw error;
      } finally {
        if (this.preparingAdapters.delete(req.agentId)) {
          this.broadcast();
        }
      }
      return;
    }
    await this.lifecycle;
    if (this.closed) throw new Error('工作台已关闭');
    switch (req.type) {
      case 'set_desktop_prefs': {
        const previous = this.preferences.desktopPrefs.updates;
        const next = req.desktopPrefs.updates;
        this.writeConfig({ ...this.preferences, desktopPrefs: req.desktopPrefs });
        if (previous.feedUrl !== next.feedUrl || previous.channel !== next.channel)
          this.invalidateUpdateCheck();
        this.broadcast();
        return;
      }
      case 'check_for_updates':
        return this.checkForUpdates();
      case 'open_update_download': {
        if (this.updateState.status !== 'available') throw new Error('当前没有可用的更新下载地址');
        const { downloadUrl, releasePageUrl } = this.updateState;
        const url = req.url ?? downloadUrl;
        if (url !== downloadUrl && url !== releasePageUrl)
          throw new Error('地址与当前更新的发布链接不一致');
        if (!this.options.openExternalUrl) throw new Error('未配置系统浏览器打开器');
        return this.options.openExternalUrl(SafeHttpsUrlSchema.parse(url));
      }
      case 'open_external_url': {
        if (!this.options.openExternalUrl) throw new Error('未配置系统浏览器打开器');
        return this.options.openExternalUrl(SafeExternalUrlSchema.parse(req.url));
      }
      case 'reload_director_skills':
        return this.reloadDirectorSkills();
      case 'open_skills_directory': {
        if (!this.options.openPathInExplorer) throw new Error('未配置系统文件管理器');
        const directory = this.skills.ensureOverridesDir();
        this.reloadDirectorSkills();
        return this.options.openPathInExplorer(directory);
      }
      case 'save_speech_profile': {
        const previous = this.preferences.speechProfiles.find(({ id }) => id === req.profile.id);
        const profile = previous
          ? updateSpeechProfile(previous, req.profile, req.preserveSecret === true)
          : req.profile;
        const speechProfiles = previous
          ? this.preferences.speechProfiles.map((item) => (item.id === profile.id ? profile : item))
          : [...this.preferences.speechProfiles, profile];
        // 只有首次新增启用配置时自动选中，保留创作者主动清除默认配置后的选择。
        const activate =
          !this.preferences.speechProfiles.length &&
          profile.enabled &&
          !this.preferences.activeSpeechProfileId;
        this.writeConfig({
          ...this.preferences,
          speechProfiles,
          ...(activate && { activeSpeechProfileId: profile.id }),
        });
        if (profile.driver === 'mcp_speech') this.disposeMcpSpeechClient();
        this.broadcast();
        return;
      }
      case 'delete_speech_profile': {
        const deleted = this.preferences.speechProfiles.find(({ id }) => id === req.profileId);
        const next = {
          ...this.preferences,
          speechProfiles: this.preferences.speechProfiles.filter(({ id }) => id !== req.profileId),
        };
        if (next.activeSpeechProfileId === req.profileId) next.activeSpeechProfileId = null;
        this.writeConfig(next);
        if (deleted?.driver === 'mcp_speech') this.disposeMcpSpeechClient();
        this.broadcast();
        return;
      }
      case 'set_active_speech_profile': {
        const next = { ...this.preferences };
        next.activeSpeechProfileId =
          req.profileId === null ? null : this.requireSpeechProfile(req.profileId).id;
        this.writeConfig(next);
        this.broadcast();
        return;
      }
      case 'create_course_episode':
        this.course.createEpisode(req);
        this.broadcast();
        return;
      case 'save_course_style_template':
        this.course.saveStyleFromEpisode(req.episodeId);
        this.broadcast();
        return;
      case 'scan_course_provenance':
        this.course.scanProvenance();
        this.broadcast();
        return;
      case 'remove_recent_course':
        this.writeConfig({
          ...this.preferences,
          recentCourses: this.preferences.recentCourses.filter((r) => r.path !== req.path),
        });
        this.broadcast();
        return;
      case 'choose_projects_directory': {
        if (!this.options.chooseProjectsDirectory) throw new Error('未配置作品库目录选择器');
        const chosen = await this.options.chooseProjectsDirectory();
        if (this.closed || !chosen) return;
        const directory = AbsolutePathSchema.parse(chosen.trim());
        if (isTemporaryLocation(directory)) {
          throw new Error('所选位置属于系统临时目录，可能被自动清理，请选择其他持久目录');
        }
        this.writeConfig({ ...this.preferences, projectsDirectory: directory });
        this.broadcast();
        return;
      }
      case 'set_ffmpeg_path': {
        const path = req.path?.trim();
        if (req.path !== null && (!path || path.includes('\u0000')))
          throw new Error('请输入有效的 FFmpeg 路径');
        const next = { ...this.preferences };
        if (path) next.ffmpegPath = path;
        else delete next.ffmpegPath;
        this.writeConfig(next);
        if (this.current) {
          this.current.mediaSession.resetUnavailableProxies();
          this.current.mediaSession.reconcileVideoProxies(false, true);
        }
        this.broadcast();
        return;
      }
    }
    if (req.type === 'set_ui_theme') {
      this.writeConfig({ ...this.preferences, uiTheme: req.uiTheme });
      this.broadcast();
      return;
    }
    if (req.type === 'set_agent_permission_mode') {
      this.writeConfig({ ...this.preferences, agentPermissionMode: req.mode });
      this.broadcast();
      return;
    }
    if (req.type === 'refresh_agent_catalog') {
      const targets = req.agent
        ? [req.agent]
        : this.detectedAgents.length > 0
          ? this.detectedAgents
          : this.preferences.preferredAgent
            ? [this.preferences.preferredAgent]
            : [];
      await this.probeMissingCatalogs(targets, true);
      return;
    }
    if (req.type === 'remove_recent_work') {
      this.writeConfig({
        ...this.preferences,
        recentWorks: this.preferences.recentWorks.filter((r) => r.path !== req.path),
      });
      this.broadcast();
      return;
    }
    if (req.type === 'set_project_cover') {
      const directory = this.authorizeCoverDirectory(req.kind, req.directory);
      const filePath = req.filePath ?? (await this.options.chooseCoverImageFile?.());
      if (!filePath) return;
      this.covers.setCustomCoverFromFile(req.kind, directory, filePath);
      this.coverRevision++;
      this.broadcast();
      return;
    }
    if (req.type === 'clear_project_cover') {
      const directory = this.authorizeCoverDirectory(req.kind, req.directory);
      this.covers.clearCustomCover(req.kind, directory);
      this.coverRevision++;
      this.broadcast();
      return;
    }
    const current = this.current;
    if (!current) throw new Error('请先打开作品');
    if (req.type === 'cancel_capture') return current.capture.cancel();
    if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    const { editor, queue } = current,
      repo = editor.repo;
    switch (req.type) {
      case 'start_capture':
        return current.capture.start(req);
      case 'retake_capture':
        return current.capture.retake();
      case 'stop_capture':
        return current.capture.stop(req.autoCursor, req.autoZoom);
      case 'command':
        return editor.command(req.command);
      case 'commands':
        return editor.command(req.commands);
      case 'undo':
      case 'redo':
        return editor.history(req.type);
      case 'create_snapshot':
        current.snapshots.unshift(repo.saveSnapshot(req.label));
        this.broadcast();
        return;
      case 'set_work_cover_frame': {
        if (editor.view().status !== 'base') throw new Error('退出试看后才能将当前帧设为封面');
        const frames = this.options.frames ?? unavailableFrames;
        const result = await frames.inspect(
          repo.work,
          { frameIndices: [req.frameIndex], aspectRatio: repo.work.aspectRatio },
          AbortSignal.any([current.media.signal, this.shutdown.signal]),
          repo.directory,
        );
        const first = result.frames[0];
        if (!first?.image?.data) throw new Error('无法渲染当前帧作为封面');
        this.assertOpen(current, current.media.signal);
        await this.covers.setCustomCoverFromFramePng(
          'work',
          repo.directory,
          Buffer.from(first.image.data, 'base64'),
        );
        this.coverRevision++;
        this.broadcast();
        return;
      }
      case 'restore_snapshot':
        return editor.edit(repo.readSnapshot(req.snapshotId));
      case 'review_card': {
        const hadPreview = current.mediaSession.mayHavePreview;
        if (req.action === 'preview') current.mediaSession.mayHavePreview = true;
        try {
          return editor.review(req.cardId, req.action);
        } catch (error) {
          current.mediaSession.mayHavePreview = hadPreview;
          throw error;
        }
      }
      case 'tune_card':
        return editor.tune(req.cardId, req.paramId, req.value);
      case 'cancel_job':
        return queue.cancel(req.jobId);
      case 'apply_silent_pacing':
        return editor.command(buildSilentPacingCommands(repo.work, req.cpm));
      case 'align_voice_asr':
        return this.alignVoice(current, req);
      case 'insert_bgm_preset':
        return this.insertBgm(editor, req);
      case 'save_recorded_voice':
        return this.saveRecordedVoice(current, req);
      case 'export_subtitles':
        exportSubtitles(repo.work, repo.directory, req.format, req.outputPath, {
          bilingual: req.bilingual,
        });
        return;
      case 'auto_reflow_portrait': {
        const { commands, warnings } = planPortraitReflow(repo.work, {
          ...(req.clipIds && { clipIds: req.clipIds }),
          ...(req.defaultFit && { defaultFit: req.defaultFit }),
        });
        const previous = current.portraitWarnings;
        try {
          if (commands.length) editor.command(commands);
          const frameWarnings = await samplePortraitLayoutWarnings(
            repo.work,
            repo.directory,
            req.clipIds,
          );
          if (this.current !== current) return;
          current.portraitWarnings = mergePortraitWarnings(warnings, frameWarnings);
          this.broadcast();
        } catch (error) {
          current.portraitWarnings = previous;
          throw error;
        }
        return;
      }
      case 'invoke_plugin_media_search':
        return this.searchMedia(current, req);
      case 'invoke_plugin_generate_media':
        return this.generateMedia(current, req);
      case 'insert_scene_template': {
        const before = repo.work;
        const track = before.tracks.find((t) =>
          req.trackId ? t.id === req.trackId : t.kind === 'main',
        );
        if (!track) throw new Error('找不到目标轨道');
        const { meta, code, defaultProps } = buildSceneTemplate(req.templateId);
        // 以调用方落点为起点。若轨道已变化，顺延到本轨首个能容纳整段的空位。
        let startTick = req.startTick;
        const occupied = editor.domain
          .resolve(before)
          .clips.filter((c) => c.trackId === track.id)
          .sort((a, b) => a.range.startTick - b.range.startTick);
        for (const { range } of occupied) {
          if (startTick + meta.durationTicks <= range.startTick) break;
          startTick = Math.max(startTick, range.endTick);
        }
        const id = randomUUID();
        const relativePath = 'scenes/' + meta.id + '-' + id.slice(0, 13) + '.ts';
        const fullPath = workPath(repo.directory, relativePath);
        transpileCustomSceneSource(code, relativePath, meta.runtime);
        const clip = ClipSchema.parse({
          id,
          title: meta.label,
          range: { startTick, endTick: startTick + meta.durationTicks },
          activeTakeId: 'original',
          takes: [
            {
              id: 'original',
              label: meta.label,
              payload: {
                kind: 'custom_scene',
                path: relativePath,
                runtime: meta.runtime,
                templateId: meta.id,
                props: defaultProps,
              },
            },
          ],
        });
        let created = false;
        try {
          editor.command([{ type: 'add_clip', trackId: track.id, clip }], () => {
            mkdirSync(dirname(fullPath), { recursive: true });
            createFileAtomic(fullPath, code);
            created = true;
          });
        } catch (error) {
          // 清单提交失败时移除本次新文件；提交成功后的撤销保留源码，以供重做。
          if (created && repo.work === before) unlinkSync(workPath(repo.directory, relativePath));
          throw error;
        }
        return;
      }
      case 'insert_sfx': {
        const before = repo.work;
        const { meta, wav, durationTicks, sha256 } = synthesizeSfxPreset(req.sfxId);
        const existingTrack = req.trackId
          ? before.tracks.find((t) => t.id === req.trackId)
          : before.tracks.find((t) => t.kind === 'audio');
        if (req.trackId && (!existingTrack || existingTrack.kind !== 'audio')) {
          throw new Error('找不到目标音频轨道');
        }
        const trackId = existingTrack?.id ?? 'track-sfx-' + randomUUID().slice(0, 8);
        const commands: WorkCommand[] = [];
        if (!existingTrack) {
          commands.push({
            type: 'add_track',
            track: { id: trackId, kind: 'audio', title: '音效轨' },
          });
        }
        // 相同指纹的内置音效复用已登记素材，避免重复落盘多份一致 WAV。
        const existingAsset = before.assets.find(
          (asset) => asset.kind === 'audio' && asset.sha256 === sha256,
        );
        const assetId = existingAsset?.id ?? 'sfx-' + meta.id + '-' + sha256.slice(0, 8);
        const relativePath = 'assets/sfx-' + meta.id + '-' + sha256.slice(0, 8) + '.wav';
        let needsWrite = false;
        if (!existingAsset) {
          const asset = AssetRecordSchema.parse({
            id: assetId,
            kind: 'audio',
            sha256,
            durationTicks,
            location: { kind: 'archived', path: relativePath },
            licenseStatus: 'owned',
          });
          commands.push({ type: 'register_asset', asset });
          needsWrite = true;
        }
        let startTick = req.startTick;
        if (existingTrack) {
          const occupied = editor.domain
            .resolve(before)
            .clips.filter((c) => c.trackId === existingTrack.id)
            .sort((a, b) => a.range.startTick - b.range.startTick);
          for (const { range } of occupied) {
            if (startTick + durationTicks <= range.startTick) break;
            startTick = Math.max(startTick, range.endTick);
          }
        }
        const clip = ClipSchema.parse({
          id: randomUUID(),
          title: '音效 · ' + meta.label,
          range: { startTick, endTick: startTick + durationTicks },
          activeTakeId: 'original',
          takes: [
            {
              id: 'original',
              label: meta.label,
              payload: { kind: 'media', assetId, stream: 'audio' },
            },
          ],
        });
        commands.push({ type: 'add_clip', trackId, clip });
        const fullPath = workPath(repo.directory, relativePath);
        let written = false;
        try {
          editor.command(commands, () => {
            if (!needsWrite) return;
            mkdirSync(dirname(fullPath), { recursive: true });
            createFileAtomic(fullPath, wav);
            written = true;
          });
        } catch (error) {
          if (written && repo.work === before) unlinkSync(fullPath);
          throw error;
        }
        return;
      }
      case 'start_export': {
        const run = this.options.exportWork;
        if (!run) throw new Error('导出编码器尚未接通');
        const snapshot = repo.saveSnapshot('导出 ' + repo.work.metadata.title);
        current.snapshots.unshift(snapshot);
        const work = repo.work,
          preset = req.preset ?? this.preferences.defaultExportPreset;
        const ffmpegPath = this.preferences.ffmpegPath ?? null;
        queue.enqueue(
          {
            title: `导出 ${work.metadata.title} (${preset.aspectRatio} · ${preset.widthPx}×${preset.heightPx})`,
            kind: 'export',
            snapshotId: snapshot.id,
          },
          (signal, progress, heartbeat) =>
            run(work, preset, req.outputPath, signal, progress, repo.directory, {
              ffmpegPath,
              heartbeat,
            }),
          (path) => path,
          { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
        );
        return;
      }
      case 'reveal_exported_file': {
        const job = repo.index.jobs().find((item) => item.id === req.jobId);
        if (
          !job ||
          job.kind !== 'export' ||
          job.state.status !== 'completed' ||
          !job.state.outputPath
        )
          throw new Error('未找到对应的已导出成片文件');
        const filePath = job.state.outputPath;
        if (!lstatSync(filePath, { throwIfNoEntry: false })?.isFile())
          throw new Error('导出的视频文件已移动或删除');
        await this.options.revealFileInExplorer?.(filePath);
        return;
      }
      case 'send_prompt':
        if (editor.log.state.connection.status === 'failed')
          current.acp = this.makeHost(editor, queue);
        return current.acp.prompt(req.text, req.selection);
      case 'permission_response':
        return current.acp.respondPermission(req.requestId, req.optionId);
      case 'clarification_response':
        return current.acp.interactions.respondClarification(req.requestId, req.answers);
      case 'set_session_config': {
        const targetAgent = req.agent;
        const active = this.effectiveAgent();
        const switching =
          Boolean(targetAgent) &&
          (!active || agentCacheKey(targetAgent as PreferredAgent) !== agentCacheKey(active));
        if (targetAgent && switching) {
          // 跨通道点选模型时：先乐观更新目标通道缓存，再原子切通道，后台预热会自动应用该模型。
          const key = agentCacheKey(targetAgent);
          const cached = this.agentCache.configs[key];
          if (cached?.length) {
            const updated = cached.map((item) =>
              item.id === req.id && item.options.some((o) => o.id === req.value)
                ? { ...item, value: req.value, options: [...item.options] }
                : { ...item, options: [...item.options] },
            );
            this.saveAgentConfigs(targetAgent, updated);
          }
          await this.dispatch({ type: 'set_preferred_agent', preferredAgent: targetAgent });
          return;
        }
        return current.acp.configure(req.id, req.value);
      }
    }
  }
  close() {
    this.closed = true;
    this.invalidateUpdateCheck();
    this.shutdown.abort();
    this.disposeMcpSpeechClient();
    this.pluginHost.dispose();
    return this.sequence(async () => {
      try {
        await this.detach();
      } finally {
        this.course.closeCourse();
        this.broadcast();
      }
    });
  }
}
