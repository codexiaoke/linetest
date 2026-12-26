import { z } from 'zod';
import { LibraryGuideSchema } from '../templates/creative-guide.js';
import { AcpSessionSchema, SessionConfigItemSchema } from '../agent/acp.js';
import {
  AgentChannelAvailabilitySchema,
  AgentPermissionModeSchema,
  BuiltinDirectorRoutingSchema,
  BuiltinDirectorSummarySchema,
  BuiltinProviderSummarySchema,
  WebResearchConfigSchema,
  DEFAULT_DESKTOP_PREFS,
  DesktopPrefsSchema,
  PreferredAgentSchema,
  RecentWorkEntrySchema,
} from '../agent/config.js';
import { AssetAnalysisStatusSchema } from '../media/analysis.js';
import { CaptureStateSchema } from '../media/capture.js';
import {
  createEmptyLocalModelsSnapshot,
  LocalModelsSnapshotSchema,
} from '../media/local-models.js';
import {
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
  SpeechRecognitionSummarySchema,
} from '../media/recognition.js';
import { SpeechProfileSummarySchema } from '../media/speech.js';
import {
  createIdlePreflightState,
  EnvironmentPreflightStateSchema,
} from '../preflight/environment-preflight.js';
import { IdSchema } from '../shared/fields.js';
import { freezeTree } from '../shared/readonly-tree.js';
import { TickSchema } from '../shared/time.js';
import {
  createEmptyTemplateCatalogSnapshot,
  TemplateCatalogSnapshotSchema,
} from '../templates/template-system.js';
import { PortraitReflowWarningSchema } from '../work/composition.js';
import { CourseSnapshotSchema } from '../work/course.js';
import { ProjectedWorkSchema, WorkDocumentSchema } from '../work/work.js';
import {
  AppUpdateStateSchema,
  AuthorizedFolderSummarySchema,
  DirectorSkillsStateSchema,
  JobRecordSchema,
  PluginStatusSummarySchema,
  ResolvedTimelineSchema,
  VideoProxyStateSchema,
  WorkSnapshotEntrySchema,
} from './proxy-and-jobs.js';

/** 跨作品仅公开进度和待处理数量，后台对话内容与账号凭据不进入摘要。 */
export const BackgroundWorkSummarySchema = z.strictObject({
  workDirectory: IdSchema,
  workId: IdSchema,
  title: IdSchema,
  status: z.enum(['running', 'waiting_user', 'completed', 'failed']),
  stageLabel: z.string().optional(),
  pendingCardCount: z.int().nonnegative(),
  exportProgress: z.number().min(0).max(1).optional(),
  updatedAt: z.string(),
});
/** 供作品切换界面展示的后台运行摘要。 */
export type BackgroundWorkSummary = z.infer<typeof BackgroundWorkSummarySchema>;

/** 空工作台、正式作品与待审投影互斥；解析后的时间轴始终对应当前展示的作品。 */
export const WorkbenchSnapshotSchema = z
  .strictObject({
    appVersion: z.string().min(1).default('0.1.0'),
    preflight: EnvironmentPreflightStateSchema.default(createIdlePreflightState),
    onboardingCompleted: z.boolean().default(false),
    desktopPrefs: DesktopPrefsSchema.default(DEFAULT_DESKTOP_PREFS),
    updateState: AppUpdateStateSchema.default({ status: 'idle' }),
    skillsState: DirectorSkillsStateSchema.default(() =>
      DirectorSkillsStateSchema.parse({ overridesDir: '' }),
    ),
    authorizedFolders: z.array(AuthorizedFolderSummarySchema).optional(),
    view: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('empty') }),
      z.strictObject({
        status: z.literal('base'),
        workDirectory: IdSchema.optional(),
        work: WorkDocumentSchema,
        timeline: ResolvedTimelineSchema,
      }),
      z
        .strictObject({
          status: z.literal('preview'),
          baseDurationTicks: TickSchema.nonnegative().optional(),
          cardId: IdSchema.optional(),
          planId: IdSchema.optional(),
          workDirectory: IdSchema.optional(),
          work: ProjectedWorkSchema,
          timeline: ResolvedTimelineSchema,
        })
        .refine((v) => !!v.cardId !== !!v.planId, '试看须指定一张卡或一个方案'),
    ]),
    capture: CaptureStateSchema.default({ status: 'idle' }),
    captureInsertAtTick: TickSchema.nonnegative().optional(),
    lastCapturedClipId: IdSchema.optional(),
    captureError: z.string().optional(),
    snapshots: z.array(WorkSnapshotEntrySchema).default([]),
    recentWorks: z.array(RecentWorkEntrySchema).default([]),
    course: CourseSnapshotSchema.nullable().default(null),
    creativeGuides: z.array(LibraryGuideSchema).default([]),
    guideRequiresApproval: z.boolean().optional(),
    templates: TemplateCatalogSnapshotSchema.default(createEmptyTemplateCatalogSnapshot),
    recentCourses: z.array(RecentWorkEntrySchema).default([]),
    projectsDirectory: z.string().default(''),
    ffmpegPath: z.string().nullable().default(null),
    normalizeLoudness: z.boolean().default(true),
    analysisCacheBytes: z.int().nonnegative().optional(),
    pendingSeekTick: TickSchema.nonnegative().optional(),
    pendingSeekId: IdSchema.optional(),
    portraitWarnings: z.array(PortraitReflowWarningSchema).default([]),
    importNotice: z.string().optional(),
    templateNotice: z.string().optional(),
    assetAnalysis: z.record(IdSchema, AssetAnalysisStatusSchema).default({}),
    videoProxies: z.record(IdSchema, VideoProxyStateSchema).default({}),
    undoCount: z.int().nonnegative(),
    redoCount: z.int().nonnegative(),
    session: AcpSessionSchema,
    preferredAgent: PreferredAgentSchema.nullable().default(null),
    builtinDirector: BuiltinDirectorSummarySchema.optional(),
    builtinProviders: z.array(BuiltinProviderSummarySchema).default([]),
    builtinRouting: BuiltinDirectorRoutingSchema.optional(),
    webResearch: WebResearchConfigSchema.default({ enabled: true }),
    backgroundWorks: z.array(BackgroundWorkSummarySchema).default([]),
    builtinDisclosureAccepted: z.literal(true).optional(),
    agentPermissionMode: AgentPermissionModeSchema.default('approval_required'),
    detectedAgents: z.array(PreferredAgentSchema).default([]),
    agentAvailability: z.array(AgentChannelAvailabilitySchema).default([]),
    agentConfigs: z.record(z.string(), z.array(SessionConfigItemSchema)).default({}),
    plugins: z.array(PluginStatusSummarySchema).default([]),
    speechProfiles: z.array(SpeechProfileSummarySchema).default([]),
    activeSpeechProfileId: IdSchema.nullable().default(null),
    speechMigrationWarning: z.string().optional(),
    speechRecognition: SpeechRecognitionSummarySchema.default(DEFAULT_SPEECH_RECOGNITION_SUMMARY),
    localModels: LocalModelsSnapshotSchema.default(createEmptyLocalModelsSnapshot),
    jobs: z.array(JobRecordSchema),
    coverRevision: z.int().nonnegative().default(0),
    currentWorkHasCustomCover: z.boolean().default(false),
    uiTheme: z.enum(['dark', 'light']),
  })
  .transform(freezeTree);

/** 渲染进程收到的深只读快照。 */
export type WorkbenchSnapshot = z.infer<typeof WorkbenchSnapshotSchema>;

/** 封面归属类型：单集作品或系列课程。 */
export const ProjectCoverKindSchema = z.enum(['work', 'course']);
export type ProjectCoverKind = z.infer<typeof ProjectCoverKindSchema>;

/** 首页与课程总览展示的封面载荷：来源区分创作者自定义图片与自动抽取的默认首帧。 */
export const ProjectCoverSchema = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  bytes: z.instanceof(Uint8Array),
  source: z.enum(['custom', 'first_frame']),
  /** 只在能读到单集作品的正式时间轴时提供，课程不借用首集时长。 */
  durationTicks: TickSchema.nonnegative().optional(),
});
export type ProjectCover = z.infer<typeof ProjectCoverSchema>;

/** 媒体窄桥只传输登记素材的二进制内容及其受支持的类型。 */
export const AssetBinarySchema = z.strictObject({
  mimeType: z.enum([
    'image/png',
    'image/jpeg',
    'image/webp',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'audio/wav',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/ogg',
    'audio/flac',
  ]),
  bytes: z.instanceof(Uint8Array),
});
