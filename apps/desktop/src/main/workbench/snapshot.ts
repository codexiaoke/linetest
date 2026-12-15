import {
  WorkbenchSnapshotSchema,
  BuiltinProviderSummarySchema,
  type AppConfig,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { timelineDuration } from '@linetest/core';
import { summarizeAuthorizedFolders, type CourseService } from '../domains/work/index.js';
import { defaultProjectsDirectory } from '../infra/config/projects-directory.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';

const EMPTY_SESSION: WorkbenchSnapshot['session'] = {
  connection: { status: 'disconnected' },
  messages: [],
  configOptions: [],
  prompting: false,
  conversations: [],
};

/** 从全局插件配置解析启用中的本地素材库路径。 */
export function resolveGlobalLibraryDir(preferences: AppConfig): string | undefined {
  const cfg = preferences.plugins.local_media_library;
  const raw = cfg?.enabled ? cfg.settings.directory : undefined;
  const dir = typeof raw === 'string' ? raw.trim() : undefined;
  return dir || undefined;
}

/** 解析当前有效默认作品库根目录。 */
export function resolveProjectsDirectory(preferences: AppConfig): string {
  return preferences.projectsDirectory ?? defaultProjectsDirectory();
}

/** 读取课程快照；索引异常仅记录日志并降级为空，避免阻断单节作品刷新。 */
export function resolveCourseSnapshot(course: CourseService) {
  try {
    return course.snapshot();
  } catch (error) {
    // 课程是派生视图，索引故障不能让已成功落盘的单节编辑看起来失败。
    console.error('课程快照刷新失败', error);
    return null;
  }
}

function buildViewSnapshot(opened: OpenWork | undefined) {
  const editor = opened?.editor;
  const editorView = editor?.view();
  if (opened && editorView?.status === 'base') opened.mediaSession.mayHavePreview = false;
  const view =
    editor && editorView?.status === 'preview'
      ? {
          ...editorView,
          baseDurationTicks: timelineDuration(editor.domain.resolve(editor.repo.work)),
        }
      : (editorView ?? { status: 'empty' as const });
  return { view, work: editorView?.work };
}

function buildCaptureFields(opened: OpenWork | undefined) {
  if (!opened) {
    return {
      capture: undefined,
      captureInsertAtTick: undefined,
      lastCapturedClipId: undefined,
      captureError: undefined,
    };
  }
  return {
    capture: opened.capture.state,
    captureInsertAtTick: opened.capture.insertAtTick,
    lastCapturedClipId: opened.capture.lastClipId,
    captureError: opened.capture.failure?.message,
  };
}

function buildWorkFields(ctx: WorkbenchHostContext, opened: OpenWork | undefined) {
  const { view, work } = buildViewSnapshot(opened);
  const captureFields = buildCaptureFields(opened);
  if (!opened) {
    return {
      ...captureFields,
      authorizedFolders: [],
      view,
      undoCount: 0,
      redoCount: 0,
      snapshots: [],
      importNotice: undefined,
      assetAnalysis: {},
      videoProxies: {},
      pendingSeekTick: undefined,
      pendingSeekId: undefined,
      jobs: [],
      currentWorkHasCustomCover: false,
      session: EMPTY_SESSION,
    };
  }
  const { editor } = opened;
  return {
    ...captureFields,
    authorizedFolders: summarizeAuthorizedFolders(
      editor.repo.directory,
      resolveGlobalLibraryDir(ctx.preferences),
    ),
    view,
    undoCount: editor.undoCount,
    redoCount: editor.redoCount,
    snapshots: opened.snapshots,
    importNotice: opened.importNotice,
    assetAnalysis: opened.analysis.states(),
    videoProxies: opened.mediaSession.proxyStates(work),
    pendingSeekTick: opened.pendingSeek?.tick,
    pendingSeekId: opened.pendingSeek?.id,
    jobs: editor.repo.index.jobs(),
    currentWorkHasCustomCover: ctx.covers.hasCustomCover('work', editor.repo.directory),
    session: editor.reviewSession(),
  };
}

function buildAgentAndSpeechFields(ctx: WorkbenchHostContext) {
  const selected = ctx.agents.builtinConfig;
  const builtinProviders = ctx.preferences.builtinProviders.map(({ apiKey, ...fields }) =>
    BuiltinProviderSummarySchema.parse({ ...fields, apiKeyConfigured: Boolean(apiKey) }),
  );

  const plugins = ctx.pluginHost.summaries();
  return {
    preferredAgent: ctx.current ? ctx.current.selectedAgent : ctx.agents.selectedAgent(),
    builtinProviders,
    builtinRouting: ctx.preferences.builtinRouting,
    webResearch: ctx.preferences.webResearch,
    backgroundWorks: ctx.pool.summaries(),
    ...(selected && {
      builtinDirector: {
        provider: selected.provider,
        model: selected.model,
        baseUrl: selected.baseUrl,
        supportsImages: selected.supportsImages,
        apiKeyConfigured: Boolean(selected.apiKey),
      },
    }),
    ...(ctx.preferences.builtinDisclosureAccepted && { builtinDisclosureAccepted: true }),
    agentPermissionMode: ctx.preferences.agentPermissionMode,
    detectedAgents: ctx.agents.detectedAgents,
    agentAvailability: ctx.agents.availabilitySnapshot(),
    agentConfigs: ctx.agents.configs,
    plugins,
    speechProfiles: ctx.preferences.speechProfiles.map((profile) => ctx.speech.summary(profile)),
    activeSpeechProfileId: ctx.preferences.activeSpeechProfileId ?? null,
    ...(ctx.speechMigrationWarning ? { speechMigrationWarning: ctx.speechMigrationWarning } : {}),
    speechRecognition: ctx.speechRecognition.summary(plugins),
  };
}

/** 汇总当前宿主、作品、课程、代理与语音服务状态，产出经契约校验的只读快照。 */
export function buildWorkbenchSnapshot(ctx: WorkbenchHostContext): WorkbenchSnapshot {
  // 探测异步完成，安装和进度从管理器同步读取，避免并发下载间相互覆盖。
  return WorkbenchSnapshotSchema.parse({
    appVersion: ctx.appVersion,
    templates: ctx.templates.snapshot(),
    ...(ctx.templateNotice ? { templateNotice: ctx.templateNotice } : {}),
    localModels: { ...ctx.localModelsSnapshot, ...ctx.localModels.librarySnapshot() },
    desktopPrefs: ctx.preferences.desktopPrefs,
    preflight: ctx.preflight,
    onboardingCompleted: Boolean(ctx.preferences.onboardingCompletedAt),
    updateState: ctx.updateState,
    skillsState: ctx.skillsState,
    recentWorks: ctx.preferences.recentWorks,
    course: resolveCourseSnapshot(ctx.course),
    recentCourses: ctx.preferences.recentCourses,
    projectsDirectory: resolveProjectsDirectory(ctx.preferences),
    ffmpegPath: ctx.preferences.ffmpegPath ?? null,
    normalizeLoudness: ctx.preferences.defaultExportPreset.normalizeLoudness,
    analysisCacheBytes: ctx.analysisCache.bytes,
    coverRevision: ctx.coverRevision,
    uiTheme: ctx.config.resolveTheme(
      ctx.preferences.uiTheme,
      ctx.options.systemTheme ?? (() => 'dark'),
    ),
    ...buildWorkFields(ctx, ctx.current),
    ...buildAgentAndSpeechFields(ctx),
  });
}
