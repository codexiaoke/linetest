import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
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
  type VideoProxyState,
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
  openRegisteredAssetForRead,
  readAssetBytes,
  sameFileIdentity,
  type FileIdentity,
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
import {
  classifyProxyFsError,
  ensureVideoProxy,
  readReadyVideoProxy,
  verifyVideoProxyFileHash,
  type ProxyHashCheckResult,
  type SourceIdentityVerificationResult,
} from './proxy-manager.js';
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
/** 代理因暂时性系统错误（EMFILE/EIO/EACCES 等）置为 failed 后，安排一次延迟自动重新校验的等待时长（毫秒）。 */
export const PROXY_TRANSIENT_RETRY_MS = 15_000;

/** 原件流式读取已核验通过的指纹与物理身份缓存条目。 */
interface VerifiedAssetIdentity extends FileIdentity {
  readonly sha256: string;
}
/** 代理视频已通过内容 SHA-256 核验的物理身份缓存条目。 */
interface VerifiedProxyIdentity extends FileIdentity {
  readonly sourceSha256: string;
  readonly proxySha256: string;
}
/** 校验已就绪代理条目后的分类结果。 */
type ReadyProxyResolution =
  | {
      status: 'ok';
      proxyPath: string;
      indexPath: string;
      index: VideoProxyIndex;
      proxyIdentity: FileIdentity;
      indexIdentity: FileIdentity;
    }
  | { status: 'upgrade_needed' }
  | { status: 'corrupt'; reason: string }
  | { status: 'transient'; reason: string };
interface VideoProxyEntry {
  state: VideoProxyState;
  proxyPath?: string;
  indexPath?: string;
  index?: VideoProxyIndex;
  proxyIdentity?: FileIdentity;
  indexIdentity?: FileIdentity;
}
interface OpenWork {
  capture: MacCaptureHost;
  editor: WorkEditor;
  acp: AcpHostManager;
  queue: JobQueue;
  snapshots: WorkSnapshotEntry[];
  media: AbortController;
  narration: Promise<void>;
  proxyQueue: Promise<void>;
  videoProxies: Map<string, VideoProxyEntry>;
  /** 本次打开作品期间已通过同句柄 SHA-256 核验的素材身份缓存，键为素材 ID。 */
  verifiedAssets: Map<string, VerifiedAssetIdentity>;
  /** 原件流式 SHA-256 与登记指纹不符的负缓存，键为素材 ID；同身份直接拒绝，身份或登记变更后失效。 */
  rejectedAssets: Map<string, VerifiedAssetIdentity>;
  /** 正在进行的原件流式哈希在途去重表，键为“素材 ID + sha256 + 物理身份五元组”，随 media.signal 中止。 */
  inFlightAssetHashes: Map<string, Promise<SourceIdentityVerificationResult>>;
  /** 本次打开作品期间已通过内容 SHA-256 核验的代理文件身份缓存，键为素材 ID。 */
  verifiedProxies: Map<string, VerifiedProxyIdentity>;
  /** 正在进行的代理流式哈希在途去重表，键为“素材 ID + proxySha256 + 物理身份五元组”，随 media.signal 中止。 */
  inFlightProxyHashes: Map<string, Promise<ProxyHashCheckResult>>;
  /** 正在处理中的代理解码失败上报去重集合（键为素材 ID），防止并发重复上报放大并行哈希。 */
  inFlightProxyDecodeReports: Set<string>;
  /** 暂时性代理错误后安排的一次性延迟复核定时器表（键为素材 ID），关闭或切换作品时全部清理。 */
  proxyTransientRetryTimers: Map<string, ReturnType<typeof setTimeout>>;
  /** 记录代理坏损后已自动重试过的“素材 ID + sha256”键，每个组合最多自动重试 1 次。 */
  proxyAutoRetries: Set<string>;
  /** 对账重入保护标志，防止对账直接或间接递归触发自身。 */
  reconcilingProxies: boolean;
  /** 标记编辑器当前可能处于试看态；仅进入 review_card(preview) 时置 true，观测到 base 态即归 false。 */
  mayHavePreview: boolean;
  /** 上次完成代理对账时的正式作品引用与试看卡 ID，未变化时直接跳过重复对账。 */
  lastReconciled?: { work: WorkDocument; previewCardId: string | undefined };
  portraitWarnings: PortraitReflowWarning[];
  pendingSeek?: { id: string; tick: number };
}

function fileIdentityKey(identity: FileIdentity): string {
  return `${identity.dev}:${identity.ino}:${identity.size}:${identity.mtimeNs}:${identity.ctimeNs}`;
}

/** 等待共享 Promise 的同时响应单个调用方的取消信号，且不中止被等待的共享任务本身。 */
function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * 读取代理视频或索引文件的 lstat 物理身份五元组（含 ctimeNs），并区分缺失/非法文件与暂时性/权限类错误。
 */
function inspectProxyFileIdentity(
  filePath: string,
):
  | { status: 'ok'; identity: FileIdentity }
  | { status: 'corrupt' }
  | { status: 'transient'; reason: string } {
  try {
    const stat = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1n) return { status: 'corrupt' };
    return {
      status: 'ok',
      identity: {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        mtimeNs: stat.mtimeNs,
        ctimeNs: stat.ctimeNs,
      },
    };
  } catch (error) {
    const classified = classifyProxyFsError(error);
    if (classified.kind === 'transient' || classified.kind === 'changed') {
      return { status: 'transient', reason: classified.reason };
    }
    return { status: 'corrupt' };
  }
}

/** 剥离可能包含本机路径的代理错误文本，确保快照与界面不泄露磁盘路径。 */
function sanitizeProxyReason(raw: unknown, fallback = '视频代理生成失败'): string {
  const text = (raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '').trim();
  if (!text || /[/\\]/.test(text) || /[A-Za-z]:/.test(text)) return fallback;
  return text;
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
  private videoProxiesSnapshot(
    opened: OpenWork | undefined,
    work: WorkDocument | undefined,
  ): Record<string, VideoProxyState> {
    if (!opened || !work) return {};
    const assetsById = new Map(work.assets.map((asset) => [asset.id, asset]));
    const proxies: Record<string, VideoProxyState> = {};
    for (const [assetId, entry] of opened.videoProxies) {
      const asset = assetsById.get(assetId);
      if (asset?.kind === 'video' && asset.sha256 === entry.state.sourceSha256) {
        proxies[assetId] = entry.state;
      }
    }
    return proxies;
  }
  getSnapshot(): WorkbenchSnapshot {
    const opened = this.current,
      editor = opened?.editor;
    const editorView = editor?.view();
    if (opened && editorView?.status === 'base') opened.mayHavePreview = false;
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
      videoProxies: this.videoProxiesSnapshot(opened, editorView?.work),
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
              this.reconcileVideoProxies(current, true, true);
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
      this.clearAllProxyTransientRetryTimers(current);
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
          this.reconcileVideoProxies(this.current, false);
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
      this.current = {
        editor: createdEditor,
        acp,
        queue,
        narration: Promise.resolve(),
        proxyQueue: Promise.resolve(),
        videoProxies: new Map(),
        verifiedAssets: new Map(),
        rejectedAssets: new Map(),
        inFlightAssetHashes: new Map(),
        verifiedProxies: new Map(),
        inFlightProxyHashes: new Map(),
        inFlightProxyDecodeReports: new Set(),
        proxyTransientRetryTimers: new Map(),
        proxyAutoRetries: new Set(),
        reconcilingProxies: false,
        mayHavePreview: false,
        snapshots,
        capture,
        media: new AbortController(),
        portraitWarnings: [],
        ...(pendingSeek && { pendingSeek }),
      };
      // 打开作品时在后台串行补生成缺失或过期的视频代理，不阻塞打开；切换或关闭作品时随 media.signal 中止。
      this.reconcileVideoProxies(this.current, false);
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
  /** 收集当前正式作品与试看投影中的全部视频素材（按素材 ID 去重，试看投影优先覆盖同 ID）。仅在可能处于试看态时调用 editor.view()。 */
  private collectActiveVideoAssets(opened: OpenWork): {
    videos: Map<string, AssetRecord>;
    previewCardId: string | undefined;
  } {
    const { editor } = opened;
    const videos = new Map<string, AssetRecord>();
    for (const asset of editor.repo.work.assets) {
      if (asset.kind === 'video') videos.set(asset.id, asset);
    }
    let previewCardId: string | undefined;
    if (opened.mayHavePreview) {
      try {
        const view = editor.view();
        if (view.status === 'preview') {
          previewCardId = view.cardId;
          for (const asset of view.work.assets) {
            if (asset.kind === 'video') videos.set(asset.id, asset);
          }
        } else {
          opened.mayHavePreview = false;
        }
      } catch {
        // 试看投影暂时无效时回退正式作品清单，避免阻塞广播与状态同步。
      }
    }
    return { videos, previewCardId };
  }
  /**
   * 将视频代理状态表与当前作品（含试看投影）的视频素材集合对账：
   * 缺失或 sha256 已变更的视频素材入队补生成；试看结束或撤销后暂时不在当前集合中的代理条目保留（getSnapshot 只输出当前集合，避免重做/再次试看重复入队）。
   * 按 repo.work 引用与试看卡 ID 记忆上次对账结果，未变化时跳过重复对账；内建重入保护，严禁递归触发自身。
   */
  private reconcileVideoProxies(current: OpenWork, notify = true, force = false) {
    if (
      this.closed ||
      this.current !== current ||
      current.media.signal.aborted ||
      current.reconcilingProxies
    ) {
      return;
    }
    const baseWork = current.editor.repo.work;
    if (
      !force &&
      !current.mayHavePreview &&
      current.lastReconciled &&
      current.lastReconciled.work === baseWork &&
      current.lastReconciled.previewCardId === undefined
    ) {
      return;
    }
    current.reconcilingProxies = true;
    let changed = false;
    try {
      const { videos: activeVideos, previewCardId } = this.collectActiveVideoAssets(current);
      if (
        !force &&
        current.lastReconciled &&
        current.lastReconciled.work === baseWork &&
        current.lastReconciled.previewCardId === previewCardId
      ) {
        return;
      }
      for (const [assetId, cached] of [...current.verifiedAssets]) {
        const active = activeVideos.get(assetId);
        if (active && active.sha256 !== cached.sha256) {
          current.verifiedAssets.delete(assetId);
        }
      }
      for (const [assetId, cached] of [...current.rejectedAssets]) {
        const active = activeVideos.get(assetId);
        if (active && active.sha256 !== cached.sha256) {
          current.rejectedAssets.delete(assetId);
        }
      }
      for (const [assetId, cached] of [...current.verifiedProxies]) {
        const active = activeVideos.get(assetId);
        if (!active || active.sha256 !== cached.sourceSha256) {
          current.verifiedProxies.delete(assetId);
        }
      }
      for (const asset of activeVideos.values()) {
        const existing = current.videoProxies.get(asset.id);
        if (!existing || existing.state.sourceSha256 !== asset.sha256) {
          this.prepareVideoProxy(current, asset, false);
          changed = true;
        }
      }
      current.lastReconciled = { work: baseWork, previewCardId };
    } finally {
      current.reconcilingProxies = false;
    }
    if (notify && changed && !this.closed && this.current === current) {
      this.broadcast();
    }
  }
  /** 仅删除当前作品 `.linetest/proxies/` 下本素材 sha256 前缀命名的代理视频与索引文件，失败不抛出。 */
  private removeProxyCacheFiles(directory: string, sourceSha256: string) {
    const stem = `.linetest/proxies/${sourceSha256.slice(0, 16)}`;
    for (const rel of [`${stem}.720p.mp4`, `${stem}.index.json`]) {
      try {
        rmSync(workPath(directory, rel), { force: true });
      } catch {
        // 清理损坏或无权限的旧代理文件失败时不阻断自愈重试。
      }
    }
  }
  /**
   * 共享原件流式 SHA-256 核验（带正/负缓存与在途去重）：
   * 同一“素材 ID + sha256 + 物理身份五元组”的并发请求与代理生成复用同一独立句柄哈希任务；
   * 共享哈希仅随 opened.media.signal（作品关闭/切换）中止，单个请求中止只停止等待而不打断共享哈希。
   */
  private async verifyAssetIdentity(
    opened: OpenWork,
    asset: AssetRecord,
    identity: FileIdentity,
    requestSignal?: AbortSignal,
  ): Promise<SourceIdentityVerificationResult> {
    const cached = opened.verifiedAssets.get(asset.id);
    if (cached && cached.sha256 === asset.sha256 && sameFileIdentity(cached, identity)) {
      return 'verified';
    }
    const rejected = opened.rejectedAssets.get(asset.id);
    if (rejected && rejected.sha256 === asset.sha256 && sameFileIdentity(rejected, identity)) {
      return 'mismatch';
    }
    opened.media.signal.throwIfAborted();
    requestSignal?.throwIfAborted();
    const key = `${asset.id}:${asset.sha256}:${fileIdentityKey(identity)}`;
    let shared = opened.inFlightAssetHashes.get(key);
    if (!shared) {
      const runHash = this.options.hashFileHandle ?? hashFileHandle;
      const taskRef: { current?: Promise<SourceIdentityVerificationResult> } = {};
      const run = (async (): Promise<SourceIdentityVerificationResult> => {
        try {
          const hashFile = await openRegisteredAssetForRead(opened.editor.repo.directory, asset);
          try {
            if (!sameFileIdentity(hashFile.identity, identity)) return 'changed';
            const digest = await runHash(hashFile.handle, opened.media.signal);
            const statAfter = await hashFile.handle.stat({ bigint: true });
            const identityAfter: FileIdentity = {
              dev: statAfter.dev,
              ino: statAfter.ino,
              size: statAfter.size,
              mtimeNs: statAfter.mtimeNs,
              ctimeNs: statAfter.ctimeNs,
            };
            if (!sameFileIdentity(identity, identityAfter)) return 'changed';
            const stillValid =
              !this.closed &&
              this.current === opened &&
              !opened.media.signal.aborted &&
              this.findActiveAsset(opened, asset.id)?.sha256 === asset.sha256;
            if (digest !== asset.sha256) {
              if (stillValid) {
                opened.verifiedAssets.delete(asset.id);
                opened.rejectedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
              }
              return 'mismatch';
            }
            if (stillValid) {
              opened.rejectedAssets.delete(asset.id);
              opened.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
            }
            return 'verified';
          } finally {
            await hashFile.handle.close().catch(() => {});
          }
        } finally {
          if (taskRef.current && opened.inFlightAssetHashes.get(key) === taskRef.current) {
            opened.inFlightAssetHashes.delete(key);
          }
        }
      })();
      taskRef.current = run;
      // 所有请求提前中止时后台共享哈希可能随作品关闭拒绝，挂载空 catch 防止 unhandledRejection。
      void run.catch(() => {});
      opened.inFlightAssetHashes.set(key, run);
      shared = run;
    }
    return awaitWithAbort(shared, requestSignal);
  }
  /** 清理单个素材挂起的暂时性代理错误延迟复核定时器。 */
  private clearProxyTransientRetryTimer(opened: OpenWork, assetId: string) {
    const timer = opened.proxyTransientRetryTimers.get(assetId);
    if (timer !== undefined) {
      clearTimeout(timer);
      opened.proxyTransientRetryTimers.delete(assetId);
    }
  }
  /** 作品关闭或切换时清理该作品全部暂时性代理错误延迟复核定时器。 */
  private clearAllProxyTransientRetryTimers(opened: OpenWork) {
    for (const timer of opened.proxyTransientRetryTimers.values()) {
      clearTimeout(timer);
    }
    opened.proxyTransientRetryTimers.clear();
  }
  /**
   * 代理视频内容 SHA-256 核验（按物理身份五元组缓存并去重在途任务）：
   * - 每个作品会话首次使用代理前至少校验一次内容指纹；
   * - 同一物理身份命中缓存直接放行；文件身份变化或 force=true（渲染层上报解码失败）时跳过缓存重新校验；
   * - force 校验同样进入在途去重表，同 key 的后续请求（不论 force 与否）复用进行中的任务，且不在开始时清空缓存，改为以校验结果覆盖缓存；
   * - 仅缺失、非独立普通文件、大小/指纹不符归类为 corrupt，校验期间身份变化归类为 changed，EMFILE/EACCES/EIO 归类为 transient 且绝不删文件。
   */
  private async verifyProxyContentHash(
    opened: OpenWork,
    asset: AssetRecord,
    proxyPath: string,
    expectedSha256: string,
    expectedSizeBytes: number,
    identity: FileIdentity,
    options?: {
      force?: boolean | undefined;
      requestSignal?: AbortSignal | undefined;
      expectedEntry?: VideoProxyEntry | undefined;
    },
  ): Promise<ProxyHashCheckResult> {
    const force = options?.force ?? false;
    const requestSignal = options?.requestSignal;
    const expectedEntry = options?.expectedEntry;
    if (!force) {
      const cached = opened.verifiedProxies.get(asset.id);
      if (
        cached &&
        cached.sourceSha256 === asset.sha256 &&
        cached.proxySha256 === expectedSha256 &&
        sameFileIdentity(cached, identity)
      ) {
        return { status: 'ok', identity: cached };
      }
    }
    opened.media.signal.throwIfAborted();
    requestSignal?.throwIfAborted();
    const key = `${asset.id}:${expectedSha256}:${fileIdentityKey(identity)}`;
    let shared = opened.inFlightProxyHashes.get(key);
    if (!shared) {
      const taskRef: { current?: Promise<ProxyHashCheckResult> } = {};
      const run = (async (): Promise<ProxyHashCheckResult> => {
        try {
          const result = await verifyVideoProxyFileHash(
            proxyPath,
            expectedSha256,
            expectedSizeBytes,
            {
              signal: opened.media.signal,
              ...(this.options.hashProxyFileHandle && {
                hashHandle: this.options.hashProxyFileHandle,
              }),
            },
          );
          const stillValid =
            !this.closed &&
            this.current === opened &&
            !opened.media.signal.aborted &&
            this.findActiveAsset(opened, asset.id)?.sha256 === asset.sha256;
          if (stillValid && result.status === 'ok') {
            const currentEntry = opened.videoProxies.get(asset.id);
            if (
              currentEntry &&
              currentEntry.state.sourceSha256 === asset.sha256 &&
              currentEntry.index?.proxySha256 === expectedSha256
            ) {
              opened.verifiedProxies.set(asset.id, {
                sourceSha256: asset.sha256,
                proxySha256: expectedSha256,
                ...result.identity,
              });
            }
          }
          return result;
        } finally {
          if (taskRef.current && opened.inFlightProxyHashes.get(key) === taskRef.current) {
            opened.inFlightProxyHashes.delete(key);
          }
        }
      })();
      taskRef.current = run;
      void run.catch(() => {});
      opened.inFlightProxyHashes.set(key, run);
      shared = run;
    }
    const result = await awaitWithAbort(shared, requestSignal);
    const callerEntryMatches =
      !this.closed &&
      this.current === opened &&
      !opened.media.signal.aborted &&
      this.findActiveAsset(opened, asset.id)?.sha256 === asset.sha256 &&
      (!expectedEntry || opened.videoProxies.get(asset.id) === expectedEntry);
    if (callerEntryMatches) {
      if (result.status === 'ok') {
        opened.verifiedProxies.set(asset.id, {
          sourceSha256: asset.sha256,
          proxySha256: expectedSha256,
          ...result.identity,
        });
      } else if (result.status === 'corrupt') {
        opened.verifiedProxies.delete(asset.id);
      }
    }
    return result;
  }
  /**
   * 校验已就绪代理条目是否仍与磁盘文件身份及内容指纹一致：
   * - 代理与索引文件的 lstat 五元组未变且本会话已校验过内容哈希时直接复用内存索引；
   * - 身份变化时必须先重读索引（含区分缺 proxySha256 的旧版索引）并重新校验代理内容 SHA-256，校验通过后才能更新内存身份；
   * - 校验期间遇文件身份变化（changed）时自动重查一次；连续两次 changed 按暂时性错误处理，不删文件也不消耗重试额度；
   * - 区分升级（缺 proxySha256）、损坏（corrupt）与暂时性/权限错误（transient，绝不删文件）。
   */
  private async resolveReadyProxyEntry(
    opened: OpenWork,
    asset: AssetRecord,
    entry: VideoProxyEntry,
    options?: {
      forceHashCheck?: boolean | undefined;
      requestSignal?: AbortSignal | undefined;
      allowFailedEntry?: boolean | undefined;
    },
  ): Promise<ReadyProxyResolution> {
    const allowFailedEntry = options?.allowFailedEntry ?? false;
    const expectedStatus = allowFailedEntry ? 'failed' : 'ready';
    if (
      entry.state.status !== expectedStatus ||
      entry.state.sourceSha256 !== asset.sha256 ||
      !entry.proxyPath ||
      !entry.index
    ) {
      return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
    }
    const directory = opened.editor.repo.directory;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const forceHashCheck = (options?.forceHashCheck ?? false) || attempt > 0;
      const currentProxyIdRes = inspectProxyFileIdentity(entry.proxyPath);
      if (currentProxyIdRes.status === 'transient') {
        return { status: 'transient', reason: currentProxyIdRes.reason };
      }
      const currentIndexIdRes = entry.indexPath
        ? inspectProxyFileIdentity(entry.indexPath)
        : undefined;
      if (currentIndexIdRes?.status === 'transient') {
        return { status: 'transient', reason: currentIndexIdRes.reason };
      }

      let targetProxyPath = entry.proxyPath;
      let targetIndexPath = entry.indexPath;
      let targetIndex = entry.index;
      let targetProxyIdentity =
        currentProxyIdRes.status === 'ok' ? currentProxyIdRes.identity : undefined;
      let targetIndexIdentity =
        currentIndexIdRes?.status === 'ok' ? currentIndexIdRes.identity : undefined;

      const identityUnchanged =
        attempt === 0 &&
        !allowFailedEntry &&
        entry.indexPath !== undefined &&
        entry.proxyIdentity !== undefined &&
        entry.indexIdentity !== undefined &&
        targetProxyIdentity !== undefined &&
        targetIndexIdentity !== undefined &&
        sameFileIdentity(targetProxyIdentity, entry.proxyIdentity) &&
        sameFileIdentity(targetIndexIdentity, entry.indexIdentity) &&
        Number(targetProxyIdentity.size) === entry.index.proxySizeBytes;

      if (!identityUnchanged) {
        const readReady = this.options.readReadyVideoProxy ?? readReadyVideoProxy;
        let verified: ReturnType<typeof readReadyVideoProxy>;
        try {
          verified = readReady(directory, asset, { allowLegacyWithoutHash: true });
        } catch (error) {
          const classified = classifyProxyFsError(error);
          if (classified.kind === 'changed') {
            if (attempt === 0) continue;
            return { status: 'transient', reason: classified.reason };
          }
          if (classified.kind === 'transient') {
            return { status: 'transient', reason: classified.reason };
          }
          return { status: 'corrupt', reason: classified.reason };
        }
        if (
          !verified ||
          verified.proxyPath !== entry.proxyPath ||
          verified.index.sourceSha256 !== asset.sha256
        ) {
          return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
        }
        const nextProxyIdRes = inspectProxyFileIdentity(verified.proxyPath);
        if (nextProxyIdRes.status === 'transient') {
          return { status: 'transient', reason: nextProxyIdRes.reason };
        }
        const nextIndexIdRes = inspectProxyFileIdentity(verified.indexPath);
        if (nextIndexIdRes.status === 'transient') {
          return { status: 'transient', reason: nextIndexIdRes.reason };
        }
        if (nextProxyIdRes.status !== 'ok' || nextIndexIdRes.status !== 'ok') {
          return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
        }
        targetProxyPath = verified.proxyPath;
        targetIndexPath = verified.indexPath;
        targetIndex = verified.index;
        targetProxyIdentity = nextProxyIdRes.identity;
        targetIndexIdentity = nextIndexIdRes.identity;
      }

      if (!targetIndex.proxySha256) {
        return { status: 'upgrade_needed' };
      }
      if (!targetProxyIdentity || !targetIndexPath || !targetIndexIdentity) {
        return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
      }

      const hashCheck = await this.verifyProxyContentHash(
        opened,
        asset,
        targetProxyPath,
        targetIndex.proxySha256,
        targetIndex.proxySizeBytes,
        targetProxyIdentity,
        {
          force: forceHashCheck,
          requestSignal: options?.requestSignal,
          expectedEntry: entry,
        },
      );
      if (hashCheck.status === 'changed') {
        if (attempt === 0) continue;
        return { status: 'transient', reason: hashCheck.reason };
      }
      if (hashCheck.status === 'transient') {
        return { status: 'transient', reason: hashCheck.reason };
      }
      if (hashCheck.status === 'corrupt') {
        return { status: 'corrupt', reason: hashCheck.reason };
      }

      // 仅在内容指纹校验通过且仍为同一代就绪条目时刷新内存条目与物理身份，防止旧代或损坏代理覆盖原身份。
      if (!allowFailedEntry && opened.videoProxies.get(asset.id) === entry) {
        entry.indexPath = targetIndexPath;
        entry.index = targetIndex;
        entry.proxyIdentity = hashCheck.identity;
        entry.indexIdentity = targetIndexIdentity;
        entry.state = {
          status: 'ready',
          sourceSha256: asset.sha256,
          sourceWidthPx: targetIndex.sourceWidthPx,
          sourceHeightPx: targetIndex.sourceHeightPx,
          frameCount: targetIndex.sourceFrameTicks.length,
        };
      }
      return {
        status: 'ok',
        proxyPath: targetProxyPath,
        indexPath: targetIndexPath,
        index: targetIndex,
        proxyIdentity: hashCheck.identity,
        indexIdentity: targetIndexIdentity,
      };
    }

    return { status: 'transient', reason: '视频代理文件在校验期间发生变化' };
  }
  /**
   * 代理就绪条目在确认缺失、索引损坏或内容哈希不符时将其置为 failed（不含路径）并广播，
   * 并在本次打开作品期间对同一素材 + sha256 最多自动重试入队 1 次，防止死循环。
   * 必须核对当前条目与 expectedEntry 为同一代，防止旧代异步结果误伤新生成的代理。
   */
  private handleProxyCorruption(
    opened: OpenWork,
    asset: AssetRecord,
    expectedEntry: VideoProxyEntry,
  ) {
    if (this.closed || this.current !== opened || opened.media.signal.aborted) return;
    const currentEntry = opened.videoProxies.get(asset.id);
    if (
      !currentEntry ||
      currentEntry !== expectedEntry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.state.sourceSha256 !== asset.sha256
    ) {
      return;
    }
    this.clearProxyTransientRetryTimer(opened, asset.id);
    opened.verifiedProxies.delete(asset.id);
    opened.videoProxies.set(asset.id, {
      state: {
        status: 'failed',
        sourceSha256: asset.sha256,
        reason: '视频代理缓存缺失或已损坏',
      },
    });
    this.broadcast();
    const retryKey = `${asset.id}:${asset.sha256}`;
    if (!opened.proxyAutoRetries.has(retryKey)) {
      opened.proxyAutoRetries.add(retryKey);
      // 重试入队前先删除确认损坏或残缺的代理与索引文件，确保重新生成而非误复用旧缓存。
      this.removeProxyCacheFiles(opened.editor.repo.directory, asset.sha256);
      this.prepareVideoProxy(opened, asset, true);
    }
  }
  /**
   * 代理读取遇到 EMFILE/EACCES/EIO 等暂时性或权限类错误时仅置为 failed（带可读原因）并广播，
   * 严禁删除磁盘上的代理缓存文件，也不消耗损坏自动重试次数；
   * 同时安排一次 PROXY_TRANSIENT_RETRY_MS 后的自动重新校验，恢复成功即切回 ready，再次失败保持 failed 且不再重试。
   */
  private handleProxyTransientFailure(
    opened: OpenWork,
    asset: AssetRecord,
    expectedEntry: VideoProxyEntry,
    reason: string,
  ) {
    if (this.closed || this.current !== opened || opened.media.signal.aborted) return;
    const currentEntry = opened.videoProxies.get(asset.id);
    if (
      !currentEntry ||
      currentEntry !== expectedEntry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.state.sourceSha256 !== asset.sha256
    ) {
      return;
    }
    const failedEntry: VideoProxyEntry = {
      state: {
        status: 'failed',
        sourceSha256: asset.sha256,
        reason: sanitizeProxyReason(reason, '读取视频代理时发生暂时性系统错误'),
      },
      ...(expectedEntry.proxyPath && { proxyPath: expectedEntry.proxyPath }),
      ...(expectedEntry.indexPath && { indexPath: expectedEntry.indexPath }),
      ...(expectedEntry.index && { index: expectedEntry.index }),
      ...(expectedEntry.proxyIdentity && { proxyIdentity: expectedEntry.proxyIdentity }),
      ...(expectedEntry.indexIdentity && { indexIdentity: expectedEntry.indexIdentity }),
    };
    opened.videoProxies.set(asset.id, failedEntry);
    this.broadcast();
    this.scheduleProxyTransientRetry(opened, asset, failedEntry);
  }
  /** 为暂时性失败的代理条目安排一次延迟重新校验；作品关闭/切换或条目被替换时自动取消。 */
  private scheduleProxyTransientRetry(
    opened: OpenWork,
    asset: AssetRecord,
    failedEntry: VideoProxyEntry,
  ) {
    this.clearProxyTransientRetryTimer(opened, asset.id);
    if (this.closed || this.current !== opened || opened.media.signal.aborted) return;
    if (!failedEntry.proxyPath || !failedEntry.index) return;
    const timer = setTimeout(() => {
      if (opened.proxyTransientRetryTimers.get(asset.id) === timer) {
        opened.proxyTransientRetryTimers.delete(asset.id);
      }
      void this.retryTransientProxyFailure(opened, asset, failedEntry).catch(() => {});
    }, PROXY_TRANSIENT_RETRY_MS);
    opened.proxyTransientRetryTimers.set(asset.id, timer);
  }
  /** 暂时性失败延迟到期后执行一次重新校验：成功恢复 ready，再次失败则保持 failed 且不再继续安排重试。 */
  private async retryTransientProxyFailure(
    opened: OpenWork,
    asset: AssetRecord,
    failedEntry: VideoProxyEntry,
  ): Promise<void> {
    if (this.closed || this.current !== opened || opened.media.signal.aborted) return;
    if (opened.videoProxies.get(asset.id) !== failedEntry) return;
    const latestAsset = this.findActiveAsset(opened, asset.id);
    if (!latestAsset || latestAsset.kind !== 'video' || latestAsset.sha256 !== asset.sha256) {
      return;
    }
    let resolution: ReadyProxyResolution;
    try {
      resolution = await this.resolveReadyProxyEntry(opened, latestAsset, failedEntry, {
        forceHashCheck: true,
        allowFailedEntry: true,
      });
    } catch {
      return;
    }
    if (this.closed || this.current !== opened || opened.media.signal.aborted) return;
    if (opened.videoProxies.get(asset.id) !== failedEntry) return;
    const activeAfter = this.findActiveAsset(opened, asset.id);
    if (!activeAfter || activeAfter.kind !== 'video' || activeAfter.sha256 !== asset.sha256) {
      return;
    }
    if (resolution.status !== 'ok') {
      return;
    }
    opened.videoProxies.set(asset.id, {
      state: {
        status: 'ready',
        sourceSha256: asset.sha256,
        sourceWidthPx: resolution.index.sourceWidthPx,
        sourceHeightPx: resolution.index.sourceHeightPx,
        frameCount: resolution.index.sourceFrameTicks.length,
      },
      proxyPath: resolution.proxyPath,
      indexPath: resolution.indexPath,
      index: resolution.index,
      proxyIdentity: resolution.proxyIdentity,
      indexIdentity: resolution.indexIdentity,
    });
    this.broadcast();
  }
  /** 旧版索引缺少 proxySha256 时走升级重新生成路径，不消耗损坏自动重试次数；须校验同一代 entry。 */
  private handleProxyUpgradeNeeded(
    opened: OpenWork,
    asset: AssetRecord,
    expectedEntry: VideoProxyEntry,
  ) {
    if (this.closed || this.current !== opened || opened.media.signal.aborted) return;
    const currentEntry = opened.videoProxies.get(asset.id);
    if (
      !currentEntry ||
      currentEntry !== expectedEntry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.state.sourceSha256 !== asset.sha256
    ) {
      return;
    }
    this.clearProxyTransientRetryTimer(opened, asset.id);
    opened.verifiedProxies.delete(asset.id);
    opened.videoProxies.delete(asset.id);
    this.prepareVideoProxy(opened, asset, true);
  }
  /** 按作品串行补生成或复用 720p 视频代理，状态变化通过快照广播推送，作品切换或关闭时自动取消。 */
  private prepareVideoProxy(current: OpenWork, asset: AssetRecord, notifyPending = true) {
    if (asset.kind !== 'video') return;
    const existing = current.videoProxies.get(asset.id);
    if (
      existing &&
      existing.state.sourceSha256 === asset.sha256 &&
      (existing.state.status === 'ready' || existing.state.status === 'pending')
    ) {
      return;
    }
    this.clearProxyTransientRetryTimer(current, asset.id);
    current.verifiedProxies.delete(asset.id);
    current.videoProxies.set(asset.id, {
      state: { status: 'pending', sourceSha256: asset.sha256 },
    });
    if (notifyPending && !this.closed && this.current === current) this.broadcast();
    const runProxy = this.options.ensureVideoProxy ?? ensureVideoProxy;
    const directory = current.editor.repo.directory;
    const dropStalePending = () => {
      const currentEntry = current.videoProxies.get(asset.id);
      if (
        currentEntry?.state.status === 'pending' &&
        currentEntry.state.sourceSha256 === asset.sha256
      ) {
        current.videoProxies.delete(asset.id);
        this.broadcast();
      }
    };
    const task = current.proxyQueue.then(async () => {
      if (this.closed || this.current !== current || current.media.signal.aborted) return;
      const latest = this.collectActiveVideoAssets(current).videos.get(asset.id);
      if (!latest || latest.kind !== 'video' || latest.sha256 !== asset.sha256) {
        dropStalePending();
        return;
      }
      const currentEntry = current.videoProxies.get(asset.id);
      if (
        currentEntry?.state.status === 'ready' &&
        currentEntry.state.sourceSha256 === asset.sha256
      ) {
        return;
      }
      try {
        // 任务真正开始执行时再读取当前 FFmpeg 路径，确保排队期间的路径修改对未开始任务生效。
        const result = await runProxy(
          directory,
          latest,
          this.preferences.ffmpegPath,
          current.media.signal,
          (identity) => {
            if (
              !this.closed &&
              this.current === current &&
              this.collectActiveVideoAssets(current).videos.get(asset.id)?.sha256 === asset.sha256
            ) {
              current.rejectedAssets.delete(asset.id);
              current.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
            }
          },
          (identity, verifySignal) =>
            this.verifyAssetIdentity(current, latest, identity, verifySignal),
        );
        if (this.closed || this.current !== current || current.media.signal.aborted) return;
        const still = this.collectActiveVideoAssets(current).videos.get(asset.id);
        if (!still || still.kind !== 'video' || still.sha256 !== asset.sha256) {
          dropStalePending();
          return;
        }
        if (result.status === 'ready') {
          const proxyIdRes = inspectProxyFileIdentity(result.proxyPath);
          const indexIdRes = inspectProxyFileIdentity(result.indexPath);
          if (proxyIdRes.status === 'transient' || indexIdRes.status === 'transient') {
            const reason =
              proxyIdRes.status === 'transient'
                ? proxyIdRes.reason
                : indexIdRes.status === 'transient'
                  ? indexIdRes.reason
                  : '读取视频代理时发生暂时性系统错误';
            const failedEntry: VideoProxyEntry = {
              state: {
                status: 'failed',
                sourceSha256: asset.sha256,
                reason: sanitizeProxyReason(reason, '读取视频代理时发生暂时性系统错误'),
              },
              proxyPath: result.proxyPath,
              indexPath: result.indexPath,
              index: result.index,
            };
            current.videoProxies.set(asset.id, failedEntry);
            this.broadcast();
            this.scheduleProxyTransientRetry(current, latest, failedEntry);
            return;
          }
          const proxyIdentity = proxyIdRes.status === 'ok' ? proxyIdRes.identity : undefined;
          const indexIdentity = indexIdRes.status === 'ok' ? indexIdRes.identity : undefined;
          current.videoProxies.set(asset.id, {
            state: {
              status: 'ready',
              sourceSha256: asset.sha256,
              sourceWidthPx: result.index.sourceWidthPx,
              sourceHeightPx: result.index.sourceHeightPx,
              frameCount: result.index.sourceFrameTicks.length,
            },
            proxyPath: result.proxyPath,
            indexPath: result.indexPath,
            index: result.index,
            ...(proxyIdentity && { proxyIdentity }),
            ...(indexIdentity && { indexIdentity }),
          });
        } else {
          current.videoProxies.set(asset.id, {
            state: {
              status: result.status,
              sourceSha256: asset.sha256,
              reason: sanitizeProxyReason(result.reason, '视频代理生成失败'),
            },
          });
        }
        this.broadcast();
      } catch (error) {
        if (this.closed || this.current !== current || current.media.signal.aborted) return;
        const still = this.collectActiveVideoAssets(current).videos.get(asset.id);
        if (!still || still.kind !== 'video' || still.sha256 !== asset.sha256) {
          dropStalePending();
          return;
        }
        current.videoProxies.set(asset.id, {
          state: {
            status: 'failed',
            sourceSha256: asset.sha256,
            reason: sanitizeProxyReason(error, '视频代理生成失败'),
          },
        });
        this.broadcast();
      }
    });
    current.proxyQueue = task.catch(() => {});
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
  private findActiveAsset(opened: OpenWork, id: string) {
    const registered = opened.editor.repo.work.assets.find((item) => item.id === id);
    if (registered) return registered;
    if (!opened.mayHavePreview) return undefined;
    const view = opened.editor.view();
    if (view.status === 'preview') {
      return view.work.assets.find((item) => item.id === id);
    }
    opened.mayHavePreview = false;
    return undefined;
  }
  /** 正式素材按清单寻址；待审配音仅在工作台正在试看该卡时可读取。 */
  async readAsset(raw: unknown) {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const opened = this.current;
    const editor = opened?.editor;
    if (!opened || !editor || this.closed) throw new Error('请先打开作品');
    const { repo } = editor;
    const asset = this.findActiveAsset(opened, id);
    if (!asset) throw new Error('素材未登记');
    if (isDraftNarrationAsset(id) && !repo.work.assets.some((item) => item.id === id)) {
      const { wav } = readNarrationDraft(repo.directory, id);
      return { mimeType: 'audio/wav', bytes: new Uint8Array(wav) };
    }
    const { mimeType, bytes } = await readAssetBytes(repo.directory, asset);
    if (
      this.closed ||
      this.current !== opened ||
      this.findActiveAsset(opened, id)?.sha256 !== asset.sha256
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
    const id = parsedId.data;
    await this.lifecycle;
    const opened = this.current;
    if (!opened || this.closed) return { status: 'forbidden' };
    const { editor } = opened;
    const { repo } = editor;
    const asset = this.findActiveAsset(opened, id);
    if (!asset) return { status: 'not_found' };
    if (asset.kind !== 'video') return { status: 'forbidden' };

    const checkAssetStillActive = () =>
      !this.closed &&
      this.current === opened &&
      this.findActiveAsset(opened, id)?.sha256 === asset.sha256;

    if (kind === 'asset') {
      try {
        const openedFile = await openRegisteredAssetForRead(repo.directory, asset);
        try {
          const verification = await this.verifyAssetIdentity(
            opened,
            asset,
            openedFile.identity,
            signal,
          );
          if (verification !== 'verified') {
            await openedFile.handle.close().catch(() => {});
            return { status: 'forbidden' };
          }
          if (!checkAssetStillActive()) {
            await openedFile.handle.close().catch(() => {});
            return { status: 'forbidden' };
          }
          const registeredInBase = repo.work.assets.some(
            (item) => item.id === id && item.sha256 === asset.sha256,
          );
          let lastCheckedWork = repo.work;
          // 每块仅做廉价状态检查（未关闭、未切换及正式作品引用未变）；试看视图与 sha256 复核随 fstat 节流执行。
          const isStillValid = () => {
            if (this.closed || this.current !== opened) return false;
            if (registeredInBase) {
              if (repo.work === lastCheckedWork) return true;
              if (!checkAssetStillActive()) return false;
              lastCheckedWork = repo.work;
              return true;
            }
            return opened.mayHavePreview;
          };
          const isArchived = asset.location.kind === 'archived';
          const verifyFileUnchanged = async () => {
            if (!checkAssetStillActive()) return false;
            try {
              const stat = await openedFile.handle.stat({ bigint: true });
              const unchanged =
                stat.isFile() &&
                (!isArchived || stat.nlink === 1n) &&
                stat.size === openedFile.identity.size &&
                stat.mtimeNs === openedFile.identity.mtimeNs &&
                stat.ctimeNs === openedFile.identity.ctimeNs;
              if (!unchanged) {
                const currentCached = opened.verifiedAssets.get(id);
                if (currentCached && sameFileIdentity(currentCached, openedFile.identity)) {
                  opened.verifiedAssets.delete(id);
                }
              }
              return unchanged;
            } catch {
              return false;
            }
          };
          return {
            status: 'ok',
            handle: openedFile.handle,
            mimeType: openedFile.mimeType,
            sizeBytes: openedFile.sizeBytes,
            isStillValid,
            verifyFileUnchanged,
          };
        } catch (error) {
          await openedFile.handle.close().catch(() => {});
          throw error;
        }
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        const text = error instanceof Error ? error.message : '';
        if (code === 'ENOENT' || text.includes('素材文件不存在')) return { status: 'not_found' };
        return { status: 'forbidden' };
      }
    }

    const entry = opened.videoProxies.get(id);
    if (
      !entry ||
      entry.state.status !== 'ready' ||
      entry.state.sourceSha256 !== asset.sha256 ||
      !entry.proxyPath ||
      !entry.index
    ) {
      return { status: 'not_found' };
    }
    const readyProxyPath = entry.proxyPath;
    let resolution: ReadyProxyResolution;
    try {
      resolution = await this.resolveReadyProxyEntry(opened, asset, entry, {
        requestSignal: signal,
      });
    } catch {
      return { status: 'forbidden' };
    }
    if (resolution.status === 'transient') {
      this.handleProxyTransientFailure(opened, asset, entry, resolution.reason);
      return { status: 'forbidden' };
    }
    if (resolution.status === 'upgrade_needed') {
      this.handleProxyUpgradeNeeded(opened, asset, entry);
      return { status: 'not_found' };
    }
    if (resolution.status !== 'ok' || resolution.proxyPath !== readyProxyPath) {
      this.handleProxyCorruption(opened, asset, entry);
      return { status: 'not_found' };
    }
    let verified: Extract<ReadyProxyResolution, { status: 'ok' }> = resolution;
    const checkProxyStillActive = () => {
      if (!checkAssetStillActive()) return false;
      const currentEntry = opened.videoProxies.get(id);
      return (
        currentEntry === entry &&
        currentEntry.state.status === 'ready' &&
        currentEntry.state.sourceSha256 === asset.sha256 &&
        currentEntry.proxyPath === readyProxyPath
      );
    };
    if (!checkProxyStillActive()) return { status: 'forbidden' };
    const registeredInBase = repo.work.assets.some(
      (item) => item.id === id && item.sha256 === asset.sha256,
    );
    let lastCheckedWork = repo.work;
    const isStillValid = () => {
      if (this.closed || this.current !== opened) return false;
      const currentEntry = opened.videoProxies.get(id);
      if (
        currentEntry !== entry ||
        currentEntry.state.status !== 'ready' ||
        currentEntry.proxyPath !== readyProxyPath
      ) {
        return false;
      }
      if (registeredInBase) {
        if (repo.work === lastCheckedWork) return true;
        if (!checkAssetStillActive()) return false;
        lastCheckedWork = repo.work;
        return true;
      }
      return opened.mayHavePreview;
    };
    const openProxy = this.options.openProxyFileForRead ?? openProxyFileForRead;
    let openedProxy: Awaited<ReturnType<typeof openProxyFileForRead>> | undefined;
    // 打开前或打开期间若发生文件身份变化（如外部 touch），重新校验一次；通过后用新身份重新打开，连续两次变化按暂时性错误处理。
    for (let openAttempt = 0; openAttempt < 2; openAttempt += 1) {
      try {
        const candidate = await openProxy(verified.proxyPath, verified.index.proxySizeBytes);
        if (entry.proxyIdentity && !sameFileIdentity(candidate.identity, entry.proxyIdentity)) {
          await candidate.handle.close().catch(() => {});
          if (openAttempt > 0) {
            this.handleProxyTransientFailure(opened, asset, entry, '读取期间代理文件身份已变化');
            return { status: 'forbidden' };
          }
          let recheck: ReadyProxyResolution;
          try {
            recheck = await this.resolveReadyProxyEntry(opened, asset, entry, {
              forceHashCheck: true,
              requestSignal: signal,
            });
          } catch {
            return { status: 'forbidden' };
          }
          if (recheck.status === 'transient') {
            this.handleProxyTransientFailure(opened, asset, entry, recheck.reason);
            return { status: 'forbidden' };
          }
          if (recheck.status === 'upgrade_needed') {
            this.handleProxyUpgradeNeeded(opened, asset, entry);
            return { status: 'not_found' };
          }
          if (recheck.status !== 'ok' || recheck.proxyPath !== readyProxyPath) {
            this.handleProxyCorruption(opened, asset, entry);
            return { status: 'not_found' };
          }
          if (!checkProxyStillActive()) return { status: 'forbidden' };
          verified = recheck;
          continue;
        }
        openedProxy = candidate;
        break;
      } catch (error) {
        if (signal?.aborted || opened.media.signal.aborted) return { status: 'forbidden' };
        const classified = classifyProxyFsError(error);
        if (classified.kind === 'changed') {
          if (openAttempt > 0) {
            this.handleProxyTransientFailure(opened, asset, entry, classified.reason);
            return { status: 'forbidden' };
          }
          let recheck: ReadyProxyResolution;
          try {
            recheck = await this.resolveReadyProxyEntry(opened, asset, entry, {
              forceHashCheck: true,
              requestSignal: signal,
            });
          } catch {
            return { status: 'forbidden' };
          }
          if (recheck.status === 'transient') {
            this.handleProxyTransientFailure(opened, asset, entry, recheck.reason);
            return { status: 'forbidden' };
          }
          if (recheck.status === 'upgrade_needed') {
            this.handleProxyUpgradeNeeded(opened, asset, entry);
            return { status: 'not_found' };
          }
          if (recheck.status !== 'ok' || recheck.proxyPath !== readyProxyPath) {
            this.handleProxyCorruption(opened, asset, entry);
            return { status: 'not_found' };
          }
          if (!checkProxyStillActive()) return { status: 'forbidden' };
          verified = recheck;
          continue;
        }
        if (classified.kind === 'transient') {
          this.handleProxyTransientFailure(opened, asset, entry, classified.reason);
          return { status: 'forbidden' };
        }
        this.handleProxyCorruption(opened, asset, entry);
        return { status: 'not_found' };
      }
    }
    if (!openedProxy) return { status: 'forbidden' };
    if (!checkProxyStillActive()) {
      await openedProxy.handle.close().catch(() => {});
      return { status: 'forbidden' };
    }
    const activeHandle = openedProxy.handle;
    const activeIdentity = openedProxy.identity;
    const verifyFileUnchanged = async () => {
      if (!checkProxyStillActive()) return false;
      try {
        const stat = await activeHandle.stat({ bigint: true });
        const unchanged =
          stat.isFile() &&
          stat.nlink === 1n &&
          stat.size === activeIdentity.size &&
          stat.mtimeNs === activeIdentity.mtimeNs &&
          stat.ctimeNs === activeIdentity.ctimeNs;
        if (!unchanged) {
          // 流式读取期间身份发生变化时先按内容哈希复核，仅确认损坏才删缓存重试，避免对 touch 或暂态错误误删。
          const recheck = await this.resolveReadyProxyEntry(opened, asset, entry, {
            forceHashCheck: true,
          });
          if (recheck.status === 'corrupt') this.handleProxyCorruption(opened, asset, entry);
          else if (recheck.status === 'transient')
            this.handleProxyTransientFailure(opened, asset, entry, recheck.reason);
          else if (recheck.status === 'upgrade_needed')
            this.handleProxyUpgradeNeeded(opened, asset, entry);
        }
        return unchanged;
      } catch (error) {
        const classified = classifyProxyFsError(error);
        if (classified.kind === 'transient' || classified.kind === 'changed') {
          this.handleProxyTransientFailure(opened, asset, entry, classified.reason);
        }
        return false;
      }
    };
    return {
      status: 'ok',
      handle: activeHandle,
      mimeType: openedProxy.mimeType,
      sizeBytes: openedProxy.sizeBytes,
      isStillValid,
      verifyFileUnchanged,
    };
  }
  /** 读取当前打开作品中已就绪视频代理的 v2 帧映射索引，不包含任何磁盘路径；磁盘校验失败时触发坏损自愈。 */
  async readVideoProxyIndex(raw: unknown): Promise<VideoProxyIndex> {
    const id = IdSchema.parse(raw);
    await this.lifecycle;
    const opened = this.current;
    if (!opened || this.closed) throw new Error('请先打开作品');
    const asset = this.findActiveAsset(opened, id);
    if (!asset) throw new Error('素材未登记');
    if (asset.kind !== 'video') throw new Error('预览代理仅适用于视频素材');
    const entry = opened.videoProxies.get(id);
    if (
      !entry ||
      entry.state.status !== 'ready' ||
      entry.state.sourceSha256 !== asset.sha256 ||
      !entry.index
    ) {
      throw new Error('视频代理尚未就绪');
    }
    let resolvedIndex = entry.index;
    if (entry.proxyIdentity && entry.indexIdentity) {
      const resolution = await this.resolveReadyProxyEntry(opened, asset, entry);
      if (resolution.status === 'transient') {
        this.handleProxyTransientFailure(opened, asset, entry, resolution.reason);
        throw new Error(resolution.reason);
      }
      if (resolution.status === 'upgrade_needed') {
        this.handleProxyUpgradeNeeded(opened, asset, entry);
        throw new Error('视频代理尚未就绪');
      }
      if (resolution.status !== 'ok') {
        this.handleProxyCorruption(opened, asset, entry);
        throw new Error('视频代理尚未就绪');
      }
      resolvedIndex = resolution.index;
    }
    if (
      this.closed ||
      this.current !== opened ||
      this.findActiveAsset(opened, id)?.sha256 !== asset.sha256
    ) {
      throw new Error('读取期间作品或素材登记已变更');
    }
    return {
      ...resolvedIndex,
      sourceFrameTicks: [...resolvedIndex.sourceFrameTicks],
    };
  }
  /**
   * 接收渲染进程上报的代理解码永久失败事件：
   * - 仅对当前打开作品中已登记且 sourceSha256 一致的就绪视频代理生效，其余静默忽略；
   * - 同一素材的上报在处理期间去重，处理中再来的上报直接返回，避免并发放大哈希开销；
   * - 强制重新校验代理内容哈希：哈希不符走 handleProxyCorruption 删除重建（最多重试 1 次），
   *   哈希一致说明文件未损坏但 Chromium 无法解码，置为 failed（“代理无法在预览中解码”）且不再重建，避免死循环；
   * - 校验遇 EMFILE/EACCES/EIO 等暂时性错误时置为 failed 且保留磁盘文件。
   */
  async reportProxyDecodeFailure(raw: unknown): Promise<void> {
    const { assetId, sourceSha256 } = ProxyDecodeFailureReportSchema.parse(raw);
    await this.lifecycle;
    const opened = this.current;
    if (!opened || this.closed || opened.media.signal.aborted) return;
    const asset = this.findActiveAsset(opened, assetId);
    if (!asset || asset.kind !== 'video' || asset.sha256 !== sourceSha256) return;
    const entry = opened.videoProxies.get(assetId);
    if (
      !entry ||
      entry.state.status !== 'ready' ||
      entry.state.sourceSha256 !== sourceSha256 ||
      !entry.proxyPath ||
      !entry.index
    ) {
      return;
    }
    if (opened.inFlightProxyDecodeReports.has(assetId)) return;
    opened.inFlightProxyDecodeReports.add(assetId);
    try {
      let resolution: ReadyProxyResolution;
      try {
        resolution = await this.resolveReadyProxyEntry(opened, asset, entry, {
          forceHashCheck: true,
        });
      } catch {
        return;
      }
      if (
        this.closed ||
        this.current !== opened ||
        opened.media.signal.aborted ||
        opened.videoProxies.get(assetId) !== entry ||
        entry.state.status !== 'ready' ||
        this.findActiveAsset(opened, assetId)?.sha256 !== sourceSha256
      ) {
        return;
      }
      if (resolution.status === 'corrupt') {
        this.handleProxyCorruption(opened, asset, entry);
        return;
      }
      if (resolution.status === 'upgrade_needed') {
        this.handleProxyUpgradeNeeded(opened, asset, entry);
        return;
      }
      if (resolution.status === 'transient') {
        this.handleProxyTransientFailure(opened, asset, entry, resolution.reason);
        return;
      }
      // 代理文件完整但 Chromium 无法解码：置为 failed 且不删文件、不重新生成，避免死循环。
      this.clearProxyTransientRetryTimer(opened, assetId);
      opened.verifiedProxies.delete(assetId);
      opened.videoProxies.set(assetId, {
        state: {
          status: 'failed',
          sourceSha256,
          reason: '代理无法在预览中解码',
        },
      });
      this.broadcast();
    } finally {
      opened.inFlightProxyDecodeReports.delete(assetId);
    }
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
          if (verifiedIdentity && asset.kind === 'video') {
            current.rejectedAssets.delete(asset.id);
            current.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...verifiedIdentity });
          }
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
          for (const [assetId, entry] of [...this.current.videoProxies]) {
            if (entry.state.status === 'unavailable' || entry.state.status === 'failed') {
              this.clearProxyTransientRetryTimer(this.current, assetId);
              this.current.videoProxies.delete(assetId);
              this.current.proxyAutoRetries.delete(`${assetId}:${entry.state.sourceSha256}`);
            }
          }
          this.reconcileVideoProxies(this.current, false, true);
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
        const hadPreview = current.mayHavePreview;
        if (req.action === 'preview') current.mayHavePreview = true;
        try {
          return editor.review(req.cardId, req.action);
        } catch (error) {
          current.mayHavePreview = hadPreview;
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
