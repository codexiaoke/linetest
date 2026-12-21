import type { CreativeGuideLibrary } from '../agent/session/creative-guides.js';
import type {
  AgentChannelAvailability,
  AppConfig,
  AppUpdateState,
  DesktopRequestSchema,
  DirectorSkillsState,
  EnvironmentPreflightState,
  LocalModelsSnapshot,
  RecommendedLocalModel,
  PreferredAgent,
  PreflightPermissions,
  SessionConfigItem,
  TemplateCatalogProvider,
} from '@linetest/contracts';
import type { BuiltinDirectorOptions } from '../agent/builtin/engine/index.js';
import type { WorkerProbe, WorkerListConfig } from '../agent/builtin/worker-protocol.js';
import type { WebResearchService, WebTransport } from '../agent/web/index.js';
import type { PreflightDependencies } from '../infra/preflight/index.js';
import type { PowerSaveCoordinator } from '../infra/power-save.js';
import type { GlobalResourceScheduler } from '../infra/resource-scheduler.js';
import type { OpenWork, WorkRuntimePool } from './work-runtime-pool.js';
import type { AgentChannelCatalog } from '../agent/acp/agent-channel-catalog.js';
import type { AgentResolutionOptions } from '../agent/acp/agent-process.js';
import type { DirectorSkillsLoader } from '../agent/session/skills-loader.js';
import type { chooseRequestFiles } from '../agent/session/user-requests.js';
import type { CaptureRunner } from '../domains/capture/index.js';
import type { exportWorkToMp4 } from '../domains/export/index.js';
import type {
  AssetAnalysisServiceOptions,
  GlobalAnalysisCache,
  ensureVideoProxy,
  hashFileHandle,
  openProxyFileForRead,
  readReadyVideoProxy,
} from '../domains/media/index.js';
import type { PluginHost } from '../domains/plugins/index.js';
import type {
  LocalModelManager,
  LocalSpeechWorkerClient,
  SpeechGatewayDependencies,
  SpeechRecognitionDependencies,
  SpeechRecognitionService,
  SpeechService,
  TtsSynthesizer,
} from '../domains/speech/index.js';
import type {
  TemplateRegistry,
  TemplateThumbnailCache,
  TemplateThumbnailSpec,
  UserTemplateCatalogProvider,
} from '../domains/templates/index.js';
import type { UpdateService } from '../domains/update/index.js';
import type { CourseService, ProjectCoverService, WorkEditor } from '../domains/work/index.js';
import type { AppConfigStore } from '../infra/config/config-store.js';
import type { TemporaryLocationDecision } from '../infra/config/projects-directory.js';
import type { FrameInspectorPort, WorkDomainPort } from '../infra/ports.js';

/** 主进程工作台宿主构造选项，测试可注入外部端口、选择器与编码替身。 */
export interface HostOptions {
  maxBackgroundWorks?: number;
  powerSave?: Pick<PowerSaveCoordinator, 'acquire' | 'release' | 'dispose'>;
  scheduler?: GlobalResourceScheduler;
  webTransport?: WebTransport;
  createBuiltinWorker?: BuiltinDirectorOptions['createWorker'];
  probeBuiltinProvider?: (config: WorkerProbe) => Promise<void>;
  fetchBuiltinModels?: (config: WorkerListConfig) => Promise<string[]>;
  captureRunner?: CaptureRunner;
  config?: AppConfigStore;
  appVersion?: string;
  /** 仅实际桌面入口启用启动检查，宿主测试不发起隐式网络请求。 */
  enableAutoUpdateCheck?: boolean;
  /** 仅实际桌面入口启用启动体检，避免宿主单测隐式探测本机。 */
  enableStartupPreflight?: boolean;
  /** 随包构图目录由桌面入口定位，工作台不依赖 Electron。 */
  compositionAssetsDir?: string;
  /** 只读当前授权状态，体检不得触发系统授权弹窗。 */
  probeMediaPermissions?: (
    signal: AbortSignal,
  ) => PreflightPermissions | undefined | Promise<PreflightPermissions | undefined>;
  /** 允许按项替换本地探测器，其余项目仍使用真实实现。 */
  preflightProbes?: Partial<PreflightDependencies>;
  /** 单项限时，避免慢设备阻塞后续检查。 */
  preflightTimeoutMs?: number;
  updateService?: UpdateService;
  updateFetch?: typeof fetch;
  /** 由 Electron 入口同步配置宿主和内置导演的网络会话。 */
  setSystemProxy?: (enabled: boolean) => Promise<void>;
  builtinSkillsDir?: string;
  /** 内置创作模板只供用户主动选择，不加入导演系统技能。 */
  builtinGuidesDir?: string;
  skillsLoader?: DirectorSkillsLoader;
  openExternalUrl?: (url: string) => Promise<void>;
  openPathInExplorer?: (path: string) => Promise<void>;
  revealFileInExplorer?: (path: string) => Promise<void>;
  systemTheme?: () => 'dark' | 'light';
  domain?: WorkDomainPort;
  frames?: FrameInspectorPort;
  /** 默认读取配置根下的 templates，外部目录结构可通过独立提供器接入。 */
  templatesDirectory?: string;
  templateProviders?: readonly TemplateCatalogProvider[];
  /** 模板包路径只由主进程的原生对话框提供，取消时不派发文件操作。 */
  chooseTemplatePackImportPath?: () => Promise<string | undefined>;
  chooseTemplatePackExportPath?: (defaultName: string) => Promise<string | undefined>;
  /** 仅返回 PNG 字节，不把作品路径或离屏窗口交给目录。 */
  renderTemplateThumbnail?: (spec: TemplateThumbnailSpec) => Promise<Uint8Array | undefined>;
  chooseDirectory?: (action?: 'create_work' | 'open_work') => Promise<string | undefined>;
  chooseCourseDirectory?: (action: 'create_course' | 'open_course') => Promise<string | undefined>;
  /** 设置页「更改…」选择默认作品库目录时调用。 */
  chooseProjectsDirectory?: () => Promise<string | undefined>;
  /** 模型导入只登记外部路径，模型库选择器才允许创建新目录。 */
  chooseLocalModelDirectory?: () => Promise<string | undefined>;
  chooseModelsDirectory?: () => Promise<string | undefined>;
  speechRuntimeDir?: string;
  localModelsCatalog?: readonly RecommendedLocalModel[];
  localModelsFetch?: typeof fetch;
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
  /** 按需注入视觉场记描述器；默认不向外部传递任何素材。 */
  describeVisual?: AssetAnalysisServiceOptions['describeVisual'];
  exportWork?: typeof exportWorkToMp4;
}

export type WorkbenchHostControllerOptions = HostOptions;
export type DesktopOptions = HostOptions;

export type { OpenWork } from './work-runtime-pool.js';

/** 进行中的语音指令识别句柄。 */
export interface VoiceInputState {
  readonly requestId: string;
  readonly cancel: AbortController;
  readonly pending: Promise<unknown>;
}

/** 经 DesktopRequestSchema 校验并补齐默认值后的请求。 */
export type HostRequest = ReturnType<typeof DesktopRequestSchema.parse>;

export type WorkSwitchRequest = Extract<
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

/** 工作台各子模块与处理器共享的宿主内部上下文（单向依赖，严禁反向依赖控制器类）。 */
export interface WorkbenchHostContext {
  readonly options: HostOptions;
  readonly pool: WorkRuntimePool;
  readonly powerSave: NonNullable<HostOptions['powerSave']> | undefined;
  readonly scheduler: GlobalResourceScheduler;
  readonly webResearch: WebResearchService;
  readonly config: AppConfigStore;
  readonly course: CourseService;
  readonly analysisCache: GlobalAnalysisCache;
  readonly agents: AgentChannelCatalog;
  readonly appVersion: string;
  readonly updateService: UpdateService;
  readonly skills: DirectorSkillsLoader;
  readonly pluginHost: PluginHost;
  readonly speechRecognition: SpeechRecognitionService;
  readonly speech: SpeechService;
  readonly speechWorker: LocalSpeechWorkerClient;
  readonly localModels: LocalModelManager;
  localModelsSnapshot: LocalModelsSnapshot;
  readonly refreshLocalModels: () => Promise<void>;
  /** 前后台作品共用同一目录，刷新成功后整体替换并广播。 */
  readonly templates: TemplateRegistry;
  readonly templateThumbnails: TemplateThumbnailCache;
  /** 个人模板读写共用配置根，目录提供器和存储层各自追加 templates。 */
  readonly creativeGuides: CreativeGuideLibrary;
  readonly userTemplatesRoot: string;
  readonly userTemplateProvider: UserTemplateCatalogProvider;
  readonly refreshTemplates: (mode?: 'after-write') => Promise<void>;
  templateNotice: string | undefined;
  readonly covers: ProjectCoverService;
  readonly shutdown: AbortController;
  readonly presetAudio: Map<string, { mimeType: 'audio/wav'; bytes: Uint8Array }>;
  readonly layoutRequests: Map<string, AbortController>;
  readonly speechMigrationWarning: string | undefined;
  current: OpenWork | undefined;
  preferences: AppConfig;
  /** 只允许当前轮次推进快照，重跑或关闭时中止在途检查。 */
  preflight: EnvironmentPreflightState;
  preflightRunId: number;
  preflightAbort: AbortController | undefined;
  /** 首次通道发现由宿主管理，体检只能等待，不能中止它。 */
  initialAgentDetection: Promise<void> | undefined;
  updateState: AppUpdateState;
  updateEpoch: number;
  updateCheck: AbortController | undefined;
  skillsState: DirectorSkillsState;
  voiceInput: VoiceInputState | undefined;
  coverRevision: number;
  closed: boolean;
  readonly redact: (value: string) => string;
  readonly broadcast: () => void;
  readonly writeConfig: (next: AppConfig) => void;
  readonly sequence: (action: () => Promise<void>) => Promise<void>;
  readonly waitLifecycle: () => Promise<void>;
  readonly dispatch: (raw: unknown) => Promise<void>;
}
