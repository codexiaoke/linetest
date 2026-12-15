import type {
  AgentChannelAvailability,
  AppConfig,
  AppUpdateState,
  DesktopRequest,
  DesktopRequestSchema,
  DirectorSkillsState,
  PreferredAgent,
  SessionConfigItem,
  WorkSnapshotEntry,
} from '@linetest/contracts';
import type { AcpHostManager } from '../agent/acp/acp-host.js';
import type { AgentChannelCatalog } from '../agent/acp/agent-channel-catalog.js';
import type { AgentResolutionOptions } from '../agent/acp/agent-process.js';
import type { DirectorSkillsLoader } from '../agent/session/skills-loader.js';
import type { chooseRequestFiles } from '../agent/session/user-requests.js';
import type { CaptureRunner, MacCaptureHost } from '../domains/capture/index.js';
import type { exportWorkToMp4 } from '../domains/export/index.js';
import type {
  AssetAnalysisService,
  GlobalAnalysisCache,
  WorkMediaSession,
  ensureVideoProxy,
  hashFileHandle,
  openProxyFileForRead,
  readReadyVideoProxy,
} from '../domains/media/index.js';
import type { PluginHost } from '../domains/plugins/index.js';
import type {
  SpeechGatewayDependencies,
  SpeechRecognitionDependencies,
  SpeechRecognitionService,
  SpeechService,
  TtsSynthesizer,
} from '../domains/speech/index.js';
import type { UpdateService } from '../domains/update/index.js';
import type { CourseService, ProjectCoverService, WorkEditor } from '../domains/work/index.js';
import type { AppConfigStore } from '../infra/config/config-store.js';
import type { TemporaryLocationDecision } from '../infra/config/projects-directory.js';
import type { JobQueue } from '../infra/job-queue.js';
import type { FrameInspectorPort, WorkDomainPort } from '../infra/ports.js';

/** 主进程工作台宿主构造选项，测试可注入外部端口、选择器与编码替身。 */
export interface HostOptions {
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
  exportWork?: typeof exportWorkToMp4;
}

export type WorkbenchHostControllerOptions = HostOptions;
export type DesktopOptions = HostOptions;

/** 单个已打开作品在宿主内的全部运行态句柄。 */
export interface OpenWork {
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

/** 不需要打开作品、在生命周期队列空闲后直接处理的应用级请求。 */
export const APP_REQUEST_TYPES = [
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

export type AppRequest = Extract<HostRequest, { type: (typeof APP_REQUEST_TYPES)[number] }>;

/** 工作台各子模块与处理器共享的宿主内部上下文（单向依赖，严禁反向依赖控制器类）。 */
export interface WorkbenchHostContext {
  readonly options: HostOptions;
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
  readonly covers: ProjectCoverService;
  readonly shutdown: AbortController;
  readonly presetAudio: Map<string, { mimeType: 'audio/wav'; bytes: Uint8Array }>;
  readonly layoutRequests: Map<string, AbortController>;
  readonly speechMigrationWarning: string | undefined;
  current: OpenWork | undefined;
  preferences: AppConfig;
  updateState: AppUpdateState;
  updateEpoch: number;
  updateCheck: AbortController | undefined;
  skillsState: DirectorSkillsState;
  voiceInput: VoiceInputState | undefined;
  coverRevision: number;
  closed: boolean;
  readonly broadcast: () => void;
  readonly writeConfig: (next: AppConfig) => void;
  readonly sequence: (action: () => Promise<void>) => Promise<void>;
  readonly waitLifecycle: () => Promise<void>;
  readonly dispatch: (raw: unknown) => Promise<void>;
}
