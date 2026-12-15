import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import {
  AbsolutePathSchema,
  ComposerIntakeResultSchema,
  HtmlLayoutQuerySchema,
  type ComposerIntakeResult,
  type HtmlLayoutResponse,
  agentCacheKey,
  AspectRatioSchema,
  BgmPresetIdSchema,
  DesktopRequestSchema,
  BUILTIN_DIRECTOR,
  EditProposalSchema,
  IdSchema,
  ProjectCoverKindSchema,
  ProxyDecodeFailureReportSchema,
  SafeExternalUrlSchema,
  SafeHttpsUrlSchema,
  SfxPresetIdSchema,
  VoiceInputSchema,
  WorkbenchSnapshotSchema,
  WorkDocumentSchema,
  type AgentChannelAvailability,
  type AppConfig,
  type AppUpdateState,
  type CustomSceneRuntime,
  type DesktopRequest,
  type DirectorSkillsState,
  type ExportPreset,
  type PreferredAgent,
  type ProjectCover,
  type ProjectCoverKind,
  type SessionConfigItem,
  type VideoProxyIndex,
  type WorkbenchSnapshot,
  type WorkDocument,
  type WorkSnapshotEntry,
} from '@linetest/contracts';
import { timelineDuration } from '@linetest/core';
import { prepareWorkScenes, evalFrame } from '@linetest/scene-runtime';
import type { SpeechPlugin } from '@linetest/plugin-sdk';
import { AcpHostManager } from './acp-host.js';
import { bindBuiltinConfig, builtinFiles, summarizeBuiltinConfig } from './builtin-director.js';
import { testBuiltinConnection } from './builtin-connection.js';
import { builtinModel, publicBuiltinCatalog } from './builtin-provider-catalog.js';
import { AcpPolicy } from './acp-policy.js';
import {
  hashFileHandle,
  ingestAsset,
  ingestGeneratedMedia,
  MEDIA_EXTENSIONS,
  mediaMime,
  readAssetBytes,
} from './asset-ingest.js';
import { alignVoiceClipWithAsr } from './asr-align.js';
import { transcriptToNarrationWords } from './asr-protocol.js';
import { synthesizeBgmPreset } from './bgm-synth.js';
import { synthesizeSfxPreset } from './sfx-synth.js';
import {
  loadCompiledCustomScene,
  loadRawCustomScene,
  transpileCustomSceneSource,
  validateCustomScenePath,
} from './custom-scene-compiler.js';
import { runExportPreflight } from './export-preflight.js';
import { summarizeSpeechProfile, type SpeechGatewayDependencies } from './speech-gateway.js';
import { readNarrationDraft, withNarrationDrafts, type TtsSynthesizer } from './tts-service.js';
import { isDraftNarrationAsset, voiceExtractDraftId } from './work-index-db.js';
import { exportSubtitles } from './subtitle-exporter.js';
import { AppConfigStore } from './config-store.js';
import { type AgentResolutionOptions } from './agent-process.js';
import { EXPORT_STALL_TIMEOUT_MS, JobQueue } from './job-queue.js';
import { OPENAI_SPEECH_PLUGIN_ID, PluginHost } from './plugin-host.js';
import {
  coreDomain,
  unavailableFrames,
  type FrameInspectorPort,
  type WorkDomainPort,
} from './ports.js';
import { SessionLog } from './session-log.js';
import {
  SpeechRecognitionService,
  type SpeechRecognitionDependencies,
} from './speech-recognition.js';
import { resolveSavedSpeechRecognitionConfig } from './speech-recognition-config.js';
import { SpeechService, withoutSpeechProfile, withSavedSpeechProfile } from './speech-service.js';
import {
  AgentChannelCatalog,
  isCodexAgent,
  isMissingPresetAgent,
} from './agent-channel-catalog.js';
import { GlobalAnalysisCache } from './asset-analysis-global-cache.js';
import { AssetAnalysisService } from './asset-analysis-service.js';
import { WorkMediaSession } from './work-media-session.js';
import {
  insertBgmPreset,
  insertSceneTemplate,
  insertSfxPreset,
  saveRecordedVoiceClip,
} from './work-inserts.js';
import { videoTool } from './video-tools.js';
import { chooseRequestFiles, requestFromUser, respondToUserRequest } from './user-requests.js';
import { workInterruptionReasons } from './work-interruption.js';
import { prepareVoiceInput } from './voice-input.js';
import { sha256 } from './scene-files.js';
import { WorkEditor } from './work-editor.js';
import { WorkRepository } from './work-repository.js';
import { MacCaptureHost } from './mac-capture-host.js';
import { nativeCaptureRunner, type CaptureRunner } from './mac-capture-runner.js';
import { registeredCaptureEvents } from './capture-events.js';
import { CourseService } from './course-service.js';
import { courseEpisodeDirectory } from './course-repository.js';
import { ProjectCoverService } from './project-cover.js';
import {
  allocateWorkDirectory,
  defaultProjectsDirectory,
  isTemporaryLocation,
  type TemporaryLocationDecision,
} from './projects-directory.js';
import { ensureVideoProxy, readReadyVideoProxy } from './proxy-manager.js';
import { openProxyFileForRead, type MediaStreamResolution } from './media-protocol.js';
import { DirectorSkillsLoader } from './skills-loader.js';
import {
  addAuthorizedFolder,
  classifyLocalFile,
  listAuthorizedFolders,
  readLocalDocumentFile,
  removeAuthorizedFolder,
  resolveAuthorizedFile,
  scanAuthorizedFolder,
  summarizeAuthorizedFolders,
} from './authorized-folders.js';
import { UpdateService } from './update-service.js';

interface HostOptions {
  captureRunner?: CaptureRunner;
  config?: AppConfigStore;
  appVersion?: string;
  /** 仅实际桌面入口启用启动检查，宿主测试不发起隐式网络请求。 */
  enableAutoUpdateCheck?: boolean;
  updateService?: UpdateService;
  updateFetch?: typeof fetch;
  builtinSkillsDir?: string;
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
  /** 桌面入口注入原生确认框。仅在离开当前作品会中断工作时调用。 */
  confirmInterruptWork?: (work: {
    title: string;
    reasons: string[];
  }) => Promise<'stay' | 'interrupt'>;
  chooseRequestFiles?: typeof chooseRequestFiles;
  chooseComposerFiles?: (mode: 'files' | 'folder') => Promise<string[]>;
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
  /** 语音识别服务的可替换测试替身（如无随包 FFmpeg 时的 WAV 准备器与短超时）。 */
  speechRecognition?: SpeechRecognitionDependencies;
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
      cutId?: string;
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
  analysis: AssetAnalysisService;
  pickingRequests: Set<string>;
  importNotice?: string;
  pendingSeek?: { id: string; tick: number };
}

/** 经 DesktopRequestSchema 校验并补齐默认值后的请求。 */
type HostRequest = ReturnType<typeof DesktopRequestSchema.parse>;
type WorkSwitchRequest = Extract<
  HostRequest,
  {
    type:
      | 'open_work'
      | 'create_work'
      | 'close_work'
      | 'open_course'
      | 'create_course'
      | 'close_course'
      | 'open_course_episode';
  }
>;
/** 不需要打开作品、在生命周期队列空闲后直接处理的应用级请求。 */
const APP_REQUEST_TYPES = [
  'set_desktop_prefs',
  'check_for_updates',
  'refresh_analysis_cache',
  'clear_analysis_cache',
  'open_update_download',
  'open_external_url',
  'reload_director_skills',
  'open_skills_directory',
  'save_speech_profile',
  'delete_speech_profile',
  'set_active_speech_profile',
  'save_speech_recognition',
  'test_speech_recognition',
  'revoke_voice_cloud_consent',
  'create_course_episode',
  'save_course_style_template',
  'scan_course_provenance',
  'remove_recent_course',
  'choose_projects_directory',
  'set_ffmpeg_path',
  'set_export_loudness',
  'set_ui_theme',
  'set_agent_permission_mode',
  'refresh_agent_catalog',
  'remove_recent_work',
  'set_project_cover',
  'clear_project_cover',
] as const satisfies readonly DesktopRequest['type'][];
type AppRequest = Extract<HostRequest, { type: (typeof APP_REQUEST_TYPES)[number] }>;
const appRequestTypes: ReadonlySet<string> = new Set(APP_REQUEST_TYPES);
function isAppRequest(req: HostRequest): req is AppRequest {
  return appRequestTypes.has(req.type);
}
/** 作品与智能体切换共用生命周期队列，人工确认和工具请求能在提示挂起期间继续执行。 */
export class WorkbenchHostController {
  private current: OpenWork | undefined;
  private readonly course: CourseService;
  private readonly config: AppConfigStore;
  private readonly analysisCache: GlobalAnalysisCache;
  private readonly agents: AgentChannelCatalog;
  private readonly appVersion: string;
  private readonly updateService: UpdateService;
  private readonly skills: DirectorSkillsLoader;
  private updateState: AppUpdateState = { status: 'idle' };
  private updateEpoch = 0;
  private updateCheck: AbortController | undefined;
  private skillsState: DirectorSkillsState;
  readonly pluginHost: PluginHost;
  private readonly speechRecognition: SpeechRecognitionService;
  private voiceInput:
    { requestId: string; cancel: AbortController; pending: Promise<unknown> } | undefined;
  private preferences: AppConfig;
  private readonly listeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  private readonly presetAudio = new Map<string, { mimeType: 'audio/wav'; bytes: Uint8Array }>();
  private lifecycle: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly shutdown = new AbortController();
  private readonly covers: ProjectCoverService;
  private coverRevision = 0;
  private readonly speechMigrationWarning: string | undefined;
  private readonly speech: SpeechService;
  constructor(private readonly options: HostOptions = {}) {
    this.config = options.config ?? new AppConfigStore();
    this.analysisCache = new GlobalAnalysisCache(this.config.configDir);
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
        ...(options.builtinSkillsDir && { builtinDir: options.builtinSkillsDir }),
        overridesDir: join(this.config.configDir, 'skills', 'linetest-director'),
      });
    this.skillsState = this.skills.reload();
    this.speech = new SpeechService({
      config: () => this.preferences,
      shutdown: this.shutdown.signal,
      ...(options.pluginFetch && { pluginFetch: options.pluginFetch }),
      ...(options.speechGateway && { speechGateway: options.speechGateway }),
      ...(options.ttsSynthesizer && { ttsSynthesizer: options.ttsSynthesizer }),
    });
    this.pluginHost = new PluginHost(this.preferences.plugins, options.pluginFetch);
    this.speechRecognition = new SpeechRecognitionService({
      config: () => this.preferences,
      pluginHost: this.pluginHost,
      shutdown: this.shutdown.signal,
      onStateChange: this.broadcast,
      ...(options.speechRecognition && { dependencies: options.speechRecognition }),
    });
    this.agents = new AgentChannelCatalog({
      configDir: this.config.configDir,
      legacyConfigs: this.preferences.agentConfigCache,
      preferredAgent: () => this.preferences.preferredAgent,
      selectionExplicit: () => this.preferences.agentSelectionExplicit === true,
      builtinConfig: () => this.preferences.builtinDirector,
      isClosed: () => this.closed,
      shutdown: this.shutdown.signal,
      broadcast: this.broadcast,
      hasOpenWork: () => Boolean(this.current),
      onCatalogRefreshed: (agent, configs) => this.applyRefreshedCatalog(agent, configs),
      autoConnect: Boolean(options.autoConnectAgent),
      ...(options.detectAgents && { detectAgents: options.detectAgents }),
      ...(options.inspectAgentAvailability && {
        inspectAgentAvailability: options.inspectAgentAvailability,
      }),
      ...(options.prepareAgentAdapter && { prepareAgentAdapter: options.prepareAgentAdapter }),
      ...(options.agentResolution && { agentResolution: options.agentResolution }),
      ...(options.probeAgent && { probeAgent: options.probeAgent }),
    });
    if (this.agents.canDetect) {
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
  /** 随包目录只在进入设置页时通过窄桥读取，避免在编辑期间反复广播所有模型。 */
  readBuiltinProviderCatalog() {
    const catalog = this.agents.builtinBundle?.catalog;
    return catalog ? publicBuiltinCatalog(catalog) : null;
  }
  private globalLibraryDir(): string | undefined {
    const cfg = this.preferences.plugins.local_media_library;
    const raw = cfg?.enabled ? cfg.settings.directory : undefined;
    const dir = typeof raw === 'string' ? raw.trim() : undefined;
    return dir || undefined;
  }

  /** 输入框直投文件/文件夹或打开原生选择器：媒体外部引用入库、文件夹加入授权目录、文稿提取正文。 */
  async intakeComposerFiles(input?: {
    paths?: string[];
    mode?: 'files' | 'folder';
  }): Promise<ComposerIntakeResult> {
    const opened = this.current;
    if (!opened) throw new Error('请先打开或新建一个作品');
    const { editor } = opened;
    const { repo } = editor;
    const mode = input?.mode ?? 'files';
    const rawPaths =
      input?.paths && input.paths.length > 0
        ? input.paths
        : ((await this.options.chooseComposerFiles?.(mode)) ?? []);
    if (rawPaths.length === 0) return ComposerIntakeResultSchema.parse({});

    const assets: ComposerIntakeResult['assets'] = [];
    const documents: ComposerIntakeResult['documents'] = [];
    const folders: ComposerIntakeResult['folders'] = [];
    const skipped: string[] = [];
    let mutated = false;

    for (const rawPath of rawPaths.slice(0, 24)) {
      if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
      let targetPath: string;
      let st;
      try {
        targetPath = realpathSync.native(rawPath);
        st = lstatSync(targetPath);
      } catch {
        skipped.push(basename(rawPath) || rawPath);
        continue;
      }
      if (st.isDirectory()) {
        try {
          const added = addAuthorizedFolder(repo.directory, targetPath);
          const scanned = scanAuthorizedFolder(added);
          folders.push({
            id: scanned.id,
            name: scanned.name,
            mediaCount: scanned.mediaCount,
            docCount: scanned.docCount,
            source: scanned.source,
          });
          mutated = true;
        } catch {
          skipped.push(basename(rawPath) || rawPath);
        }
        continue;
      }
      if (!st.isFile()) {
        skipped.push(basename(rawPath) || rawPath);
        continue;
      }
      const kind = classifyLocalFile(targetPath);
      if (kind === 'document') {
        try {
          const doc = readLocalDocumentFile(targetPath);
          documents.push({ name: doc.name, text: doc.text, bytes: doc.bytes });
        } catch {
          skipped.push(basename(rawPath) || rawPath);
        }
        continue;
      }
      if (kind === 'video' || kind === 'image' || kind === 'audio') {
        try {
          const ingested = await ingestAsset(repo.directory, repo.work, targetPath, {
            type: 'import_asset',
            filePath: targetPath,
          });
          if (ingested.commands.length) editor.command(ingested.commands);
          opened.analysis.reconcile(repo.work.assets);
          assets.push({
            assetId: ingested.asset.id,
            label: basename(rawPath),
            kind,
          });
          mutated = true;
        } catch {
          skipped.push(basename(rawPath) || rawPath);
        }
        continue;
      }
      skipped.push(basename(rawPath) || rawPath);
    }

    if (mutated) this.broadcast();
    return ComposerIntakeResultSchema.parse({ assets, documents, folders, skipped });
  }

  /** 将输入框粘贴的视觉参考图转存为当前作品正式图片素材，便于导演放入时间轴。 */
  async savePastedImageAsset(input: {
    name: string;
    mimeType: 'image/png' | 'image/jpeg';
    data: string;
  }): Promise<{ assetId: string; label: string }> {
    const opened = this.current;
    if (!opened) throw new Error('请先打开或新建一个作品');
    const bytes = new Uint8Array(Buffer.from(input.data, 'base64'));
    if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024) {
      throw new Error('参考图大小超出限制（上限 8 MB）');
    }
    const ext = input.mimeType === 'image/jpeg' ? '.jpg' : '.png';
    const baseName = input.name.replace(/[\\/]/g, '_').trim() || `参考图${ext}`;
    const filename = /\.(png|jpe?g)$/i.test(baseName) ? baseName : `${baseName}${ext}`;
    const ingested = await ingestGeneratedMedia(
      opened.editor.repo.directory,
      opened.editor.repo.work,
      {
        filename,
        kind: 'image',
        bytes,
      },
    );
    if (ingested.commands.length) opened.editor.command(ingested.commands);
    opened.analysis.reconcile(opened.editor.repo.work.assets);
    this.broadcast();
    return { assetId: ingested.asset.id, label: filename };
  }

  getSnapshot(): WorkbenchSnapshot {
    const catalog = this.agents.builtinBundle?.catalog;
    const opened = this.current,
      editor = opened?.editor;
    const editorView = editor?.view();
    if (opened && editorView?.status === 'base') opened.mediaSession.mayHavePreview = false;
    const view =
      editor && editorView?.status === 'preview'
        ? {
            ...editorView,
            baseDurationTicks: timelineDuration(editor.domain.resolve(editor.repo.work)),
          }
        : (editorView ?? { status: 'empty' as const });
    const plugins = this.pluginHost.summaries();
    return WorkbenchSnapshotSchema.parse({
      appVersion: this.appVersion,
      desktopPrefs: this.preferences.desktopPrefs,
      updateState: this.updateState,
      skillsState: this.skillsState,
      authorizedFolders: opened
        ? summarizeAuthorizedFolders(opened.editor.repo.directory, this.globalLibraryDir())
        : [],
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
      normalizeLoudness: this.preferences.defaultExportPreset.normalizeLoudness,
      analysisCacheBytes: this.analysisCache.bytes,
      importNotice: opened?.importNotice,
      assetAnalysis: opened?.analysis.states() ?? {},
      videoProxies: opened?.mediaSession.proxyStates(editorView?.work) ?? {},
      pendingSeekTick: opened?.pendingSeek?.tick,
      pendingSeekId: opened?.pendingSeek?.id,
      jobs: editor?.repo.index.jobs() ?? [],
      coverRevision: this.coverRevision,
      currentWorkHasCustomCover: editor
        ? this.covers.hasCustomCover('work', editor.repo.directory)
        : false,
      preferredAgent: this.agents.selectedAgent(),
      ...(this.agents.builtinConfig && {
        builtinDirector: summarizeBuiltinConfig(this.agents.builtinConfig, catalog),
      }),
      ...(this.preferences.builtinDisclosureAccepted && { builtinDisclosureAccepted: true }),
      agentPermissionMode: this.preferences.agentPermissionMode,
      detectedAgents: this.agents.detectedAgents,
      agentAvailability: this.agents.availabilitySnapshot(),
      agentConfigs: this.agents.configs,
      plugins,
      speechProfiles: this.preferences.speechProfiles.map(summarizeSpeechProfile),
      activeSpeechProfileId: this.preferences.activeSpeechProfileId ?? null,
      ...(this.speechMigrationWarning
        ? { speechMigrationWarning: this.speechMigrationWarning }
        : {}),
      speechRecognition: this.speechRecognition.summary(plugins),
      session: editor?.reviewSession() ?? {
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
  /** 刷新本机 CLI 与 ACP 适配器探测结果，同步更新缓存并按需触发后台预热与目录拉取。 */
  private async refreshAgentDetection() {
    const previousSelection = this.agents.selectedAgent();
    const found = await this.agents.detect();
    if (!found) return;
    const missingPreset = isMissingPresetAgent(this.preferences.preferredAgent, found);
    if (missingPreset || previousSelection?.id !== this.agents.selectedAgent()?.id) {
      // 上次选中的预设通道在本机不存在时，自动回落为按本机已装通道探测。
      if (missingPreset) this.writeConfig({ ...this.preferences, preferredAgent: null });
      if (this.current) {
        const opened = this.current;
        void this.sequence(async () => {
          if (this.current !== opened) return;
          await opened.acp.close();
          this.rebuildAgentHost(opened);
        });
      }
    } else if (this.current && this.options.autoConnectAgent) {
      this.hydrateAndWarmup(this.current);
    }
    if (this.options.autoConnectAgent) {
      void this.agents.probeMissing(found);
    }
    this.broadcast();
  }
  /** 后台拿到当前通道的新目录且会话尚未连接时，先用它填充配置栏。 */
  private applyRefreshedCatalog(agent: PreferredAgent, configs: SessionConfigItem[]) {
    const active = this.agents.effectiveAgent();
    if (
      this.current &&
      active &&
      agentCacheKey(active) === agentCacheKey(agent) &&
      this.current.editor.log.state.connection.status !== 'ready'
    ) {
      this.current.editor.log.configure(configs);
    }
  }
  /** 仅在启用自动预热时，先用本机缓存秒显上次模型配置，再在后台建立 ACP 会话。 */
  private hydrateAndWarmup(opened: OpenWork) {
    if (!this.options.autoConnectAgent) return;
    if (
      this.agents.selectedAgent()?.id === 'builtin' &&
      (!this.agents.builtinConfig?.apiKey || !this.preferences.builtinDisclosureAccepted)
    )
      return;
    if (opened.editor.log.state.configOptions.length === 0) {
      const target = this.agents.effectiveAgent();
      const cached = target ? this.agents.cachedConfigsFor(target) : undefined;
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
      preferredAgent: this.agents.selectedAgent(),
      configDir: this.config.configDir,
      ...(this.preferences.builtinDirector && {
        builtinDirector: this.preferences.builtinDirector,
      }),
      builtinDisclosureAccepted: () => Boolean(this.preferences.builtinDisclosureAccepted),
      agentResolution: this.agents.resolution(),
      permissionMode: () => this.preferences.agentPermissionMode,
      redactSecrets: (value) => this.pluginHost.redactSecrets(value),
      log: editor.log,
      referenceSource: () => {
        if (this.current?.editor !== editor) throw new Error('作品已关闭');
        const view = editor.view();
        return {
          ...view,
          conversationId: editor.log.state.activeConversationId,
          ...(view.status === 'preview' && {
            previewId: view.cardId ?? view.planId,
            baseDurationTicks: timelineDuration(editor.domain.resolve(editor.repo.work)),
          }),
          analysis: this.current.analysis,
          addAnnotation: (annotation) => editor.command({ type: 'add_annotation', annotation }),
        };
      },
      skills: this.skills,
      policy: new AcpPolicy(
        directory,
        this.options.authorizedSources?.(directory),
        this.config.path,
      ),
      cachedConfigs: (agent) => this.agents.cachedConfigsFor(agent),
      onConfigs: (agent, options) => this.agents.saveConfigs(agent, options),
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
            analysis: current.analysis,
            requestFromUser: (input) =>
              requestFromUser(
                current,
                this.speechRecognition.summary(),
                input,
                this.preferences.builtinDirector?.apiKey,
              ),
            alignLocalVoice: this.voiceAligner(editor.repo.work, 'director'),
            mediaSession: current.mediaSession,
            ffmpegPath: ffmpegPath ?? undefined,
            skills: this.skills,
            speechProfiles: () => this.speech.acpProfiles(),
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
            authorizedFolders: () =>
              listAuthorizedFolders(editor.repo.directory, this.globalLibraryDir()).map((folder) =>
                scanAuthorizedFolder(folder),
              ),
            resolveAuthorizedFile: (folderId, relativePath) =>
              resolveAuthorizedFile(
                editor.repo.directory,
                folderId,
                relativePath,
                this.globalLibraryDir(),
              ),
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
                  '还没有接入图片生成服务，请用户在「设置 → 扩展能力」里启用并配置图片生成插件。',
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
            speechEngine: () => this.speech.engineSummary(),
            narrationOptions: (input, jobSignal) =>
              this.speech.narrationOptions(
                input,
                AbortSignal.any([jobSignal, current.media.signal]),
              ),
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
      this.options.frames?.clearHtmlLayouts?.();
      if (this.voiceInput) await Promise.allSettled([this.voiceInput.pending]);
      current.queue.close();
      await current.analysis.settled();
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
  /**
   * 目录选择和无需确认的切换仍按请求顺序执行。普通请求也会等待 lifecycle，
   * 因此仅把待执行的切换带出队列，等用户确认后再入队核对作品实例，防止误关重开的同名作品。
   */
  private async switchWork(req: WorkSwitchRequest) {
    const confirm = this.options.confirmInterruptWork;
    let pending: { current: OpenWork; reasons: string[]; proceed: () => Promise<void> } | undefined;
    await this.sequence(async () => {
      const proceed = await this.prepareWorkSwitch(req);
      if (!proceed || this.closed) return;
      const current = this.current;
      if (current && confirm) {
        const reasons = workInterruptionReasons({
          session: current.editor.log.state,
          jobs: current.editor.repo.index.jobs(),
          capture: current.capture.state,
        });
        if (reasons.length) {
          pending = { current, reasons, proceed };
          return;
        }
      }
      await proceed();
    });
    if (!pending || !confirm || this.closed || this.current !== pending.current) return;
    const { current, reasons, proceed } = pending;
    const title = current.editor.repo.work.metadata.title;
    if ((await confirm({ title, reasons })) !== 'interrupt') return;
    await this.sequence(async () => {
      if (!this.closed && this.current === current) await proceed();
    });
  }
  /** 只确定去向。清除课节、创建目录和替换课程索引都要等到确认之后。 */
  private async prepareWorkSwitch(req: WorkSwitchRequest) {
    switch (req.type) {
      case 'close_work':
        return () => this.closeWork();
      case 'close_course':
        if (!this.course.activeEpisodeId) return this.closeCourse();
        return () => this.closeCourse();
      case 'create_course':
      case 'open_course': {
        const directory =
          req.directory ??
          (req.type === 'create_course'
            ? await this.pickDirectoryForCreate(() =>
                this.options.chooseCourseDirectory?.('create_course'),
              )
            : await this.options.chooseCourseDirectory?.('open_course'));
        if (directory) return () => this.openCourse(req, directory);
        return;
      }
      case 'open_course_episode':
        return this.prepareOpen(
          { type: 'open_work', directory: this.course.resolveEpisodeDirectory(req.episodeId) },
          { id: req.episodeId, seekToTick: req.seekToTick },
        );
      case 'create_work':
      case 'open_work':
        return this.prepareOpen(req);
    }
  }
  private async prepareOpen(
    req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
    episode?: { id: string; seekToTick?: number | undefined },
  ) {
    const directory =
      req.directory ??
      (req.type === 'create_work'
        ? req.useDefaultLibrary
          ? allocateWorkDirectory(this.resolvedProjectsDirectory(), req.title)
          : await this.pickDirectoryForCreate(() => this.options.chooseDirectory?.('create_work'))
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
    return () => this.open(req, directory, episode?.id, pendingSeek);
  }
  private async open(
    req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
    directory: string,
    episodeId: string | undefined,
    pendingSeek: OpenWork['pendingSeek'],
  ) {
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
          this.current.analysis.reconcile(editor.repo.work.assets);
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
        (profileId) =>
          this.speech.narrationOptions({ profileId }, this.shutdown.signal).options.profile,
      );
      editor = createdEditor;
      const queue = new JobQueue();
      queue.subscribe((job) => {
        repository.index.saveJob(job);
        if (this.current?.editor === createdEditor) this.broadcast();
      });
      const acp = this.makeHost(createdEditor, queue);
      const snapshots = repo.listSnapshots();
      createdEditor.refreshPlans();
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
      if (episodeId) this.course.setActiveEpisode(episodeId);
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
        snapshots,
        capture,
        media,
        mediaSession,
        pickingRequests: new Set(),
        analysis: new AssetAnalysisService({
          globalCache: this.analysisCache,
          mediaSession,
          directory: repository.directory,
          signal: media.signal,
          recognition: this.speechRecognition,
          dictionary: () => repository.work.pronunciationDict,
          ffmpegPath: () => this.preferences.ffmpegPath,
          waitForProxies: (signal) => mediaSession.waitForVideoProxies(signal),
          changed: this.broadcast,
        }),
        ...(pendingSeek && { pendingSeek }),
      };
      // 打开作品时在后台串行补生成缺失或过期的视频代理，不阻塞打开；切换或关闭作品时随 media.signal 中止。
      this.current.mediaSession.reconcileVideoProxies(false);
      this.current.analysis.reconcile(repository.work.assets);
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
  private async openCourse(
    req: Extract<DesktopRequest, { type: 'open_course' | 'create_course' }>,
    directory: string,
  ) {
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
  private async saveRecordedVoice(
    current: OpenWork,
    req: Extract<DesktopRequest, { type: 'save_recorded_voice' }>,
  ) {
    const { editor } = current;
    const { clipId } = saveRecordedVoiceClip(editor, req);
    // 仅在当前语音识别后端（本地 MCP 或云端 OpenAI 兼容插件）已配置时自动发起词级对齐。
    if (!req.autoAlign || !this.speechRecognition.summary().configured) return;
    try {
      await this.alignVoice(current, clipId);
    } catch {
      // 录音已经提交，转写失败可以从现有旁白再次发起。
      if (this.current === current && !this.closed)
        editor.log.add('system', {
          kind: 'text',
          text: '录音已保存，自动语音对齐失败。可选择该片段后重试。',
        });
    }
  }
  private voiceAligner(work: WorkDocument, source: 'user' | 'director'): SpeechPlugin['align'] {
    return async (audio, signal) => {
      // 读取录音期间可能切换驱动，必须在实际转写前检查，不能把导演请求当作用户同意。
      if (source === 'director') {
        const config = this.speechRecognition.summary();
        if (!config.configured) throw new Error('请先配置语音识别服务');
        if (config.driver !== 'mcp') throw new Error('这段口播需要发到云端识别，需先请用户确认');
      }
      const transcript = await this.speechRecognition.transcribe(
        { kind: 'bytes', filename: audio.filename, bytes: audio.bytes },
        { pronunciationDict: work.pronunciationDict },
        signal,
      );
      return transcriptToNarrationWords(transcript);
    };
  }
  private async alignVoice(current: OpenWork, clipId: string) {
    const { editor, media } = current;
    const { repo } = editor;
    const before = repo.work;
    const signal = AbortSignal.any([media.signal, this.shutdown.signal]);
    const alignment = await alignVoiceClipWithAsr(
      before,
      repo.directory,
      clipId,
      this.voiceAligner(before, 'user'),
      { signal, detectSilences: true },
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
  /** 固定只读桥只接受当前作品的登记 ID，关键帧使用服务已核验的缓存键。 */
  async readAssetUnderstanding(raw: unknown, includeKeyframes: unknown = true) {
    const id = IdSchema.parse(raw);
    if (typeof includeKeyframes !== 'boolean') throw new Error('关键帧读取选项无效');
    await this.lifecycle;
    if (!this.current || this.closed) throw new Error('请先打开作品');
    return this.current.analysis.readDetail(id, includeKeyframes);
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
    if (voiceExtractDraftId.test(id) && !repo.work.assets.some((item) => item.id === id))
      return { mimeType: 'audio/wav', bytes: new Uint8Array(editor.readPreviewVoice(id)) };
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
  /** 语音指令不入库。核对端点、原子保存授权与发起请求之间不挂起，避免换服务后错发。 */
  async recognizeVoice(raw: unknown) {
    const input = VoiceInputSchema.parse(raw);
    const current = this.current;
    if (!current || this.closed || current.editor.repo.work.metadata.id !== input.workId)
      throw new Error('作品已切换，请重新录音');
    if (current.editor.log.state.activeConversationId !== input.conversationId)
      throw new Error('对话已切换，请重新录音');
    if (this.voiceInput) throw new Error('正在识别上一段语音');
    const audio = prepareVoiceInput(input, this.speechRecognition);
    if (input.cloud?.consent === 'always') {
      this.writeConfig({ ...this.preferences, voiceCloudConsent: input.cloud.endpointId });
      this.broadcast();
    }
    const cancel = new AbortController();
    const signal = AbortSignal.any([
      cancel.signal,
      current.media.signal,
      AbortSignal.timeout(300_000),
    ]);
    const pending = this.speechRecognition.transcribe(
      { kind: 'voice', configDir: this.config.configDir, ...audio },
      {},
      signal,
    );
    this.voiceInput = { requestId: input.requestId, cancel, pending };
    try {
      const result = await pending;
      signal.throwIfAborted();
      if (
        current !== this.current ||
        current.editor.log.state.activeConversationId !== input.conversationId
      )
        throw new Error('对话已切换，请重新录音');
      const text = result.segments
        .map((segment) => segment.text)
        .join(' ')
        .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
        .trim();
      if (!text) throw new Error('没有识别到语音');
      return text;
    } finally {
      this.voiceInput = undefined;
    }
  }

  /** 独立于作品的只读试听，只返回经网关校验的 WAV 字节或失败原因码。 */
  async previewSpeechProfile(rawProfileId: unknown, rawSampleText?: unknown) {
    if (this.closed) throw new Error('工作台已关闭');
    return this.speech.previewProfile(rawProfileId, rawSampleText);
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
  private readonly layoutRequests = new Map<string, AbortController>();
  /** A/B 只允许指定当前投影片段内的候选。按候选取消过期预览，不改变已采用版本和共享时间轴。 */
  private async readHtmlLayout(raw: unknown): Promise<HtmlLayoutResponse | null> {
    const parsed = HtmlLayoutQuerySchema.safeParse(raw);
    if (!parsed.success || !this.options.frames?.measureHtml) return null;
    const { clipId, takeId, frameIndex } = parsed.data;
    await this.lifecycle;
    const current = this.current;
    if (this.closed || !current) return null;
    const { editor, media } = current;
    const key = JSON.stringify([clipId, takeId]);
    const request = new AbortController();
    this.layoutRequests.get(key)?.abort();
    this.layoutRequests.set(key, request);
    const signal = AbortSignal.any([media.signal, this.shutdown.signal, request.signal]);
    try {
      const { work, timeline } = editor.view();
      const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      const payload = clip?.takes.find((t) => t.id === takeId)?.payload;
      if (!clip || payload?.kind !== 'custom_scene' || payload.runtime !== 'html') return null;
      const staged = editor.previewSource(payload.path);
      const source =
        staged === undefined
          ? loadCompiledCustomScene(editor.repo.directory, payload.path, 'html')
          : transpileCustomSceneSource(staged, payload.path, 'html');
      const projection =
        clip.activeTakeId === takeId
          ? work
          : {
              ...work,
              tracks: work.tracks.map((track) => ({
                ...track,
                clips: track.clips.map((c) => (c === clip ? { ...c, activeTakeId: takeId } : c)),
              })),
            };
      const scene = await prepareWorkScenes(projection, timeline);
      signal.throwIfAborted();
      const aspectRatio = work.aspectRatio;
      const portrait = aspectRatio === '9:16';
      const view = {
        aspectRatio,
        widthPx: portrait ? 1080 : 1920,
        heightPx: portrait ? 1920 : 1080,
      };
      const frame = evalFrame(
        scene,
        frameIndex,
        { ...view, overlayClipIds: new Set([clipId]) },
        {},
        { [payload.path]: source },
      );
      const probe = frame.layers[0]?.htmlProbe;
      if (!probe?.required) return null;
      const layout = await this.options.frames.measureHtml(source, view, probe, signal);
      if (!layout || signal.aborted || current !== this.current || editor.view().work !== work)
        return null;
      return { digest: sha256(probe.svg + JSON.stringify(probe.scrolls)), layout };
    } catch {
      // 作品切换、暂存失效或离屏页不可用时不向渲染进程暴露主机路径。
      return null;
    } finally {
      if (this.layoutRequests.get(key) === request) this.layoutRequests.delete(key);
    }
  }
  /** 编译当前作品引用的源码。测量请求与源码读取共用既有受限通道。 */
  async readCustomScene(raw: string): Promise<string>;
  async readCustomScene(raw: unknown): Promise<string | HtmlLayoutResponse | null>;
  async readCustomScene(raw: unknown): Promise<string | HtmlLayoutResponse | null> {
    if (typeof raw !== 'string') return this.readHtmlLayout(raw);
    const scenePath = validateCustomScenePath(IdSchema.parse(raw));
    await this.lifecycle;
    const editor = this.current?.editor;
    if (!editor || this.closed) throw new Error('请先打开作品');
    const view = editor.view();
    let runtime: CustomSceneRuntime | undefined;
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
    const source = editor.previewSource(scenePath);
    return source === undefined
      ? loadCompiledCustomScene(editor.repo.directory, scenePath, runtime)
      : transpileCustomSceneSource(source, scenePath, runtime);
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
    return editor.previewSource(scenePath) ?? loadRawCustomScene(editor.repo.directory, scenePath);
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
      this.current?.analysis,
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
  /** 以当前通道偏好重建作品的 ACP 宿主（旧宿主须已关闭）；消息与待审卡保留在原编辑器。 */
  private rebuildAgentHost(opened: OpenWork, resetFailedConnection = false) {
    opened.acp = this.makeHost(opened.editor, opened.queue);
    if (resetFailedConnection && opened.editor.log.state.connection.status === 'failed')
      opened.editor.log.connect({ status: 'disconnected' });
    this.hydrateAndWarmup(opened);
  }
  private async closeWork() {
    if (this.course.activeEpisodeId) this.course.setActiveEpisode(null);
    try {
      await this.detach();
    } finally {
      this.broadcast();
    }
  }
  private async closeCourse() {
    const hadOpenEpisode = this.course.activeEpisodeId !== null;
    this.course.closeCourse();
    try {
      if (hadOpenEpisode) await this.detach();
    } finally {
      this.broadcast();
    }
  }
  private async applyCourseStyle(req: Extract<HostRequest, { type: 'apply_course_style' }>) {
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
  }
  /** 等待选择器或媒体探测时持有当前作品的生命周期。 */
  private async importSelectedAsset(req: Extract<HostRequest, { type: 'import_asset' }>) {
    const current = this.current;
    if (!current) throw new Error('请先打开作品');
    const { editor } = current;
    if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    // 单文件调用仍支持宿主已有的指定轨道导入。多选和拖入只登记，绝不向时间轴提交片段。
    if (req.filePath) {
      await this.importAsset(current, req.filePath, req);
      return;
    }
    const choose = this.options.chooseRequestFiles ?? chooseRequestFiles;
    const paths =
      req.filePaths ??
      (await choose({
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '图片、视频、音频与 3D 模型', extensions: MEDIA_EXTENSIONS }],
      }));
    if (!paths.length) return;
    delete current.importNotice;
    let unsupported = 0,
      unreadable = 0;
    for (const path of paths) {
      this.assertOpen(current, this.shutdown.signal);
      let file: string;
      try {
        if (!isAbsolute(path)) throw new Error('请选择本地文件');
        file = realpathSync.native(path);
        if (!lstatSync(file).isFile() || !mediaMime(file)) {
          unsupported++;
          continue;
        }
      } catch {
        unreadable++;
        continue;
      }
      try {
        await this.importAsset(current, file, { type: 'import_asset' });
      } catch (error) {
        // 选好后原件仍可能被移走或没有读取权限。只跳过这一个原件，作品保存及会话错误照常上报。
        if (!(error instanceof Error && 'path' in error && error.path === file)) throw error;
        unreadable++;
      }
    }
    const messages = [];
    if (unsupported) messages.push(unsupported + ' 个文件格式不支持');
    if (unreadable) messages.push(unreadable + ' 个文件无法读取');
    if (messages.length) current.importNotice = messages.join('，');
    this.broadcast();
  }
  private async importAsset(
    current: OpenWork,
    path: string,
    req: Extract<HostRequest, { type: 'import_asset' }>,
  ) {
    const { editor, acp } = current;
    const work = editor.repo.work;
    const { asset, commands, verifiedIdentity } = await ingestAsset(
      editor.repo.directory,
      work,
      path,
      req,
    );
    this.assertOpen(current, this.shutdown.signal);
    if (current.acp !== acp || editor.repo.work !== work)
      throw new Error('导入期间作品已修改，请重试');
    editor.command(commands);
    // 导入已对原件做过流式 SHA-256，且前后两次 stat 一致时预热身份缓存，避免首播、代理和素材分析重复整段哈希。
    if (verifiedIdentity && (asset.kind === 'video' || asset.kind === 'audio'))
      current.mediaSession.rememberVerifiedAsset(asset.id, asset.sha256, verifiedIdentity);
    return asset.id;
  }

  private respondToRequest(
    current: OpenWork,
    req: Extract<HostRequest, { type: 'user_request_response' }>,
  ) {
    const { acp } = current;
    return respondToUserRequest(
      current,
      this.speechRecognition.summary(),
      req,
      this.options.chooseRequestFiles ?? chooseRequestFiles,
      async (paths) => {
        // 系统选择框不占用生命周期队列。返回时先检查原作品和对话，再按内容指纹逐个登记。
        this.assertOpen(current, this.shutdown.signal);
        if (current.acp !== acp) throw new Error('请求卡所属会话已切换');
        const ids = new Set<string>();
        for (const path of paths)
          ids.add(await this.importAsset(current, path, { type: 'import_asset' }));
        return [...ids];
      },
    );
  }
  private async resetAgentSession(req: Extract<HostRequest, { type: 'reset_session' }>) {
    const current = this.current;
    if (!current) throw new Error('请先打开作品');
    await current.acp.close();
    current.editor.log.clearSavedSession();
    if (req.clearHistory) {
      current.editor.endPreview();
      current.editor.log.clearMessages();
    }
    this.rebuildAgentHost(current);
    this.broadcast();
  }
  /** 新建、切换或删除当前对话；切走当前对话时关闭旧会话并按新对话重建宿主。 */
  private async switchConversation(
    req: Extract<
      HostRequest,
      { type: 'create_conversation' | 'select_conversation' | 'delete_conversation' }
    >,
  ) {
    const current = this.current;
    if (!current) throw new Error('请先打开作品');
    const prevActive = current.editor.log.state.activeConversationId;
    // 切走当前对话立即中止模型调用；删除其他历史对话不打断当前录音。
    if (
      req.type === 'create_conversation' ||
      (req.type === 'select_conversation' && req.conversationId !== prevActive) ||
      (req.type === 'delete_conversation' && req.conversationId === prevActive)
    )
      this.voiceInput?.cancel.abort();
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
    current.editor.refreshPlans();
    this.rebuildAgentHost(current);
    this.broadcast();
  }
  /** 两个入口共用同一次原子写入。落盘成功后再更新服务，换地址或停用时一并撤销语音授权。 */
  private saveSpeechRecognition(
    speechRecognition: AppConfig['speechRecognition'],
    cloud?: { enabled: boolean; settings: Record<string, string> },
  ) {
    const previous = this.preferences;
    const next = { ...previous, speechRecognition };
    if (cloud) {
      const id = OPENAI_SPEECH_PLUGIN_ID;
      next.plugins = this.pluginHost.mergeSettings(id, cloud.enabled, cloud.settings);
      if (
        !cloud.enabled ||
        previous.plugins[id]?.settings.baseUrl !== next.plugins[id]?.settings.baseUrl
      )
        delete next.voiceCloudConsent;
    }
    this.writeConfig(next);
    if (cloud) this.pluginHost.reload(next.plugins);
    if (
      (cloud && speechRecognition.driver === 'openai_plugin') ||
      JSON.stringify(previous.speechRecognition) !== JSON.stringify(speechRecognition)
    ) {
      this.speechRecognition.onConfigChanged();
      this.current?.analysis.configChanged();
    }
    this.broadcast();
  }
  /** 插件工具集合变化且已有打开作品时，重建会话使新工具即刻挂载到内置 stdio 桥。 */
  private async configurePlugin(req: Extract<HostRequest, { type: 'configure_plugin' }>) {
    if (req.pluginId === OPENAI_SPEECH_PLUGIN_ID)
      return this.saveSpeechRecognition(this.preferences.speechRecognition, req);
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
      this.rebuildAgentHost(opened);
    }
    this.broadcast();
  }
  /** 仅允许在当前已配置厂商的目录内同步切换内置模型，复用既有 Key 且绝不跨厂商修改。 */
  private syncBuiltinModel(rawModelValue: string): boolean {
    const saved = this.agents.builtinConfig;
    if (!saved) return false;
    const prefix =
      (saved.provider === 'openai_compatible' ? 'linetest-openai_compatible' : saved.provider) +
      '/';
    if (!rawModelValue.startsWith(prefix)) return false;
    const model = rawModelValue.slice(prefix.length);
    if (!model) return false;
    const next = { ...saved, model };
    try {
      builtinModel(next, this.agents.builtinBundle?.catalog);
    } catch {
      return false;
    }
    if (saved.model !== model) {
      this.writeConfig({ ...this.preferences, builtinDirector: next });
    }
    return true;
  }
  private async setPreferredAgent(req: Extract<HostRequest, { type: 'set_preferred_agent' }>) {
    const current = this.current;
    await current?.acp.close();
    try {
      this.writeConfig({
        ...this.preferences,
        preferredAgent: req.preferredAgent,
        agentSelectionExplicit: true,
      });
    } finally {
      // 偏好落盘失败时仍可按旧偏好重连；作品、消息和待审卡继续使用原编辑器。
      if (current) {
        this.rebuildAgentHost(current, true);
      }
      this.broadcast();
    }
  }
  /** 安装私有适配器后重新探测；安装的正是当前（或未指定）通道时重连打开作品的会话。 */
  private async prepareAgentAdapter(req: Extract<HostRequest, { type: 'prepare_agent_adapter' }>) {
    if (!this.agents.beginPrepare(req.agentId)) return;
    this.broadcast();
    try {
      await this.agents.installAdapter(req.agentId);
      if (this.closed) return;
      this.agents.finishPrepare(req.agentId);
      await this.refreshAgentDetection();
      const shouldReconnect =
        !this.preferences.preferredAgent || this.preferences.preferredAgent.id === req.agentId;
      if (shouldReconnect && this.current) {
        const opened = this.current;
        await this.sequence(async () => {
          if (this.current !== opened) return;
          await opened.acp.close();
          this.rebuildAgentHost(opened, true);
          this.broadcast();
        });
      }
    } catch (error) {
      this.agents.failPrepare(req.agentId, error);
      this.broadcast();
      throw error;
    } finally {
      if (this.agents.stopPreparing(req.agentId)) {
        this.broadcast();
      }
    }
    return;
  }
  /** 更换语音配置后立即同步未决方案的配音基线，恢复配置也能解除过期提示。 */
  private refreshSpeechPlans() {
    const editor = this.current?.editor;
    if (editor && !editor.repo.requiresReopen) editor.refreshPlans();
    this.broadcast();
  }
  /** 不依赖打开作品的应用级设置与课程、封面请求。 */
  private async applyAppRequest(req: AppRequest) {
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
      case 'refresh_analysis_cache':
      case 'clear_analysis_cache': {
        try {
          if (req.type === 'clear_analysis_cache') await this.analysisCache.clear();
          else await this.analysisCache.refresh();
        } catch {
          throw new Error('无法访问分析缓存，请检查本机目录权限');
        }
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
        const saved = withSavedSpeechProfile(
          this.preferences,
          req.profile,
          req.preserveSecret === true,
        );
        this.writeConfig(saved.config);
        if (saved.profile.driver === 'mcp_speech') this.speech.disposeMcpClient();
        this.refreshSpeechPlans();
        return;
      }
      case 'delete_speech_profile': {
        const { config, deleted } = withoutSpeechProfile(this.preferences, req.profileId);
        this.writeConfig(config);
        if (deleted?.driver === 'mcp_speech') this.speech.disposeMcpClient();
        this.refreshSpeechPlans();
        return;
      }
      case 'set_active_speech_profile': {
        const next = { ...this.preferences };
        next.activeSpeechProfileId =
          req.profileId === null ? null : this.speech.requireProfile(req.profileId).id;
        this.writeConfig(next);
        this.refreshSpeechPlans();
        return;
      }
      case 'save_speech_recognition': {
        const previous = this.preferences.speechRecognition;
        const next = resolveSavedSpeechRecognitionConfig(previous, req.config, (text) =>
          this.pluginHost.redactSecrets(text),
        );
        return this.saveSpeechRecognition(
          next,
          req.cloud && { enabled: true, settings: req.cloud },
        );
      }
      case 'revoke_voice_cloud_consent': {
        const next = { ...this.preferences };
        delete next.voiceCloudConsent;
        this.writeConfig(next);
        this.broadcast();
        return;
      }
      case 'test_speech_recognition': {
        await this.speechRecognition.testConnection();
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
      case 'set_export_loudness': {
        this.writeConfig({
          ...this.preferences,
          defaultExportPreset: {
            ...this.preferences.defaultExportPreset,
            normalizeLoudness: req.enabled,
          },
        });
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
        : this.agents.detectedAgents.length > 0
          ? this.agents.detectedAgents
          : this.preferences.preferredAgent
            ? [this.preferences.preferredAgent]
            : [];
      await this.agents.probeMissing(targets, true);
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
  }
  /** 作用于当前打开作品的请求；作品需重新打开以恢复磁盘状态时一律拒绝（取消拍摄除外）。 */
  private async dispatchWorkRequest(req: HostRequest) {
    const current = this.current;
    if (!current) throw new Error('请先打开作品');
    if (req.type === 'cancel_capture') return current.capture.cancel();
    if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    const { editor, queue } = current,
      repo = editor.repo;
    switch (req.type) {
      case 'retry_asset_analysis':
        return current.analysis.retry(req.assetId);
      case 'transcribe_asset':
        return current.analysis.transcribe(req.assetId);
      case 'start_capture':
        return current.capture.start(req);
      case 'retake_capture':
        return current.capture.retake();
      case 'stop_capture':
        return current.capture.stop(req.autoCursor, req.autoZoom);
      case 'command':
      case 'commands':
        return editor.reviewCommands(req.type === 'command' ? [req.command] : req.commands);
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
      case 'review_plan':
      case 'review_card': {
        const hadPreview = current.mediaSession.mayHavePreview;
        if (req.action === 'preview') current.mediaSession.mayHavePreview = true;
        try {
          if (req.type === 'review_plan')
            return editor.reviewPlan(req.planId, req.action, req.cardIds, req.reviewVersion);
          return editor.review(req.cardId, req.action, req.reviewVersion, req.acceptedBefore);
        } catch (error) {
          current.mediaSession.mayHavePreview = hadPreview;
          throw error;
        }
      }
      case 'tune_card':
        return editor.tune(req.cardId, req.paramId, req.value);
      case 'cancel_job':
        return queue.cancel(req.jobId);
      case 'save_recorded_voice':
        return this.saveRecordedVoice(current, req);
      case 'insert_scene_template':
        if (editor.view().status !== 'base') throw new Error('退出试看后才能插入包装或舞台模板');
        insertSceneTemplate(editor, req);
        return;
      case 'insert_bgm_preset':
        if (editor.view().status !== 'base') throw new Error('退出试看后才能插入内置底乐');
        insertBgmPreset(editor, req);
        return;
      case 'insert_sfx':
        if (editor.view().status !== 'base') throw new Error('退出试看后才能插入内置音效');
        insertSfxPreset(editor, req);
        return;
      case 'export_subtitles':
        exportSubtitles(repo.work, repo.directory, req.format, req.outputPath, {
          bilingual: req.bilingual,
        });
        return;
      case 'start_export': {
        const run = this.options.exportWork;
        if (!run) throw new Error('导出编码器尚未接通');
        const snapshot = repo.saveSnapshot('导出 ' + repo.work.metadata.title);
        current.snapshots.unshift(snapshot);
        const work = repo.work;
        const defaults = this.preferences.defaultExportPreset;
        const preset = req.preset
          ? {
              ...req.preset,
              normalizeLoudness: req.preset.normalizeLoudness ?? defaults.normalizeLoudness,
              ...(req.preset.targetLufs === undefined && defaults.targetLufs !== undefined
                ? { targetLufs: defaults.targetLufs }
                : {}),
            }
          : defaults;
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
        if (req.voiceNote && req.voiceNote.conversationId !== editor.log.state.activeConversationId)
          throw new Error('对话已切换，请重新录音');
        if (editor.log.state.connection.status === 'failed')
          current.acp = this.makeHost(editor, queue);
        return current.acp.prompt(
          req.text,
          req.selection,
          req.references,
          req.voiceNote,
          req.skills,
          req.attachments,
        );
      case 'remove_authorized_folder':
        removeAuthorizedFolder(editor.repo.directory, req.folderId);
        this.broadcast();
        return;
      case 'permission_response':
        return current.acp.respondPermission(req.requestId, req.optionId);
      case 'user_request_response':
        return this.respondToRequest(current, req);
      case 'clarification_response':
        return current.acp.interactions.respondClarification(req.requestId, req.answers);
      case 'set_session_config': {
        const targetAgent = req.agent;
        const active = this.agents.effectiveAgent();
        // 跨通道切换会先写目标缓存，不经过当前 ACP 连接的配置校验。
        const target = targetAgent ?? active;
        if (req.id === 'mode' && target && isCodexAgent(target.id, target.command))
          throw new Error('Codex 的只读模式由 Linetest 管理');
        const switching =
          Boolean(targetAgent) &&
          (!active || agentCacheKey(targetAgent as PreferredAgent) !== agentCacheKey(active));
        if (targetAgent && switching) {
          // 跨通道点选内置模型时，先同步到同厂商的模型配置，切换后即以目标模型启动。
          if (targetAgent.id === BUILTIN_DIRECTOR.id && req.id === 'model') {
            this.syncBuiltinModel(req.value);
          } else {
            // 跨通道点选模型时：先乐观更新目标通道缓存，再原子切通道，后台预热会自动应用该模型。
            const key = agentCacheKey(targetAgent);
            const cached = this.agents.configs[key];
            if (cached?.length) {
              const updated = cached.map((item) =>
                item.id === req.id && item.options.some((o) => o.id === req.value)
                  ? { ...item, value: req.value, options: [...item.options] }
                  : { ...item, options: [...item.options] },
              );
              this.agents.saveConfigs(targetAgent, updated);
            }
          }
          await this.dispatch({ type: 'set_preferred_agent', preferredAgent: targetAgent });
          return;
        }
        if (active?.id === BUILTIN_DIRECTOR.id && req.id === 'model') {
          if (editor.log.state.connection.status === 'ready') {
            await current.acp.configure(req.id, req.value);
            this.syncBuiltinModel(req.value);
            this.broadcast();
            return;
          }
          // 尚未建连（例如未确认首次说明或未预热）时，直接更新同厂商默认模型并刷新侧栏显示。
          if (!this.syncBuiltinModel(req.value)) throw new Error('无效的会话配置');
          const nextConfigs = this.agents.cachedConfigsFor(BUILTIN_DIRECTOR);
          if (nextConfigs) editor.log.configure([...nextConfigs]);
          current.acp = this.makeHost(editor, queue);
          this.broadcast();
          return;
        }
        return current.acp.configure(req.id, req.value);
      }
    }
  }
  async dispatch(raw: unknown) {
    const req = DesktopRequestSchema.parse(raw);
    if (this.closed) throw new Error('工作台已关闭');
    // 以下请求自行决定是否进入生命周期队列：作品/课程切换、会话重建与适配器安装。
    switch (req.type) {
      case 'create_work':
      case 'open_work':
      case 'close_work':
      case 'create_course':
      case 'open_course':
      case 'close_course':
      case 'open_course_episode':
        return this.switchWork(req);
      case 'apply_course_style':
        return this.sequence(() => this.applyCourseStyle(req));
      case 'import_asset':
        return this.sequence(() => this.importSelectedAsset(req));
      case 'reset_session':
        return this.sequence(() => this.resetAgentSession(req));
      case 'create_conversation':
      case 'select_conversation':
      case 'delete_conversation':
        return this.sequence(() => this.switchConversation(req));
      case 'configure_plugin':
        return this.sequence(() => this.configurePlugin(req));
      case 'cancel_voice_input':
        if (this.voiceInput?.requestId === req.requestId) this.voiceInput.cancel.abort();
        return;
      case 'cancel_prompt':
        await this.current?.acp.cancelPrompt();
        return;
      case 'reveal_builtin_notices': {
        const files = builtinFiles(this.agents.resolution().bundledAdaptersDir);
        if (!files || !this.options.revealFileInExplorer) throw new Error('无法定位随包第三方许可');
        return this.options.revealFileInExplorer(files.notices);
      }
      case 'accept_builtin_disclosure':
        this.writeConfig({ ...this.preferences, builtinDisclosureAccepted: true });
        this.broadcast();
        return;
      case 'test_builtin_director':
        return testBuiltinConnection(
          bindBuiltinConfig(
            req.config,
            this.agents.builtinConfig,
            this.agents.builtinBundle?.catalog,
          ),
          this.agents.builtinBundle,
        );
      case 'save_builtin_director':
        return this.sequence(async () => {
          const prevProvider = this.agents.builtinConfig?.provider;
          const config = bindBuiltinConfig(
            req.config,
            this.agents.builtinConfig,
            this.agents.builtinBundle?.catalog,
          );
          const opened = this.agents.selectedAgent()?.id === 'builtin' ? this.current : undefined;
          await opened?.acp.close();
          try {
            if (prevProvider !== config.provider) this.agents.clearConfigs(BUILTIN_DIRECTOR);
            this.writeConfig({ ...this.preferences, builtinDirector: config });
          } finally {
            if (opened) this.rebuildAgentHost(opened, true);
            this.broadcast();
          }
        });
      case 'set_preferred_agent':
        return this.sequence(() => this.setPreferredAgent(req));
      case 'prepare_agent_adapter':
        return this.prepareAgentAdapter(req);
    }
    await this.lifecycle;
    if (this.closed) throw new Error('工作台已关闭');
    if (isAppRequest(req)) return this.applyAppRequest(req);
    return this.dispatchWorkRequest(req);
  }
  close() {
    this.closed = true;
    this.invalidateUpdateCheck();
    this.shutdown.abort();
    this.speech.disposeMcpClient();
    this.speechRecognition.dispose();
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
