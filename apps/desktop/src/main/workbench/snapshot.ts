import type { AcpSession, AppConfig, WorkbenchSnapshot } from '@linetest/contracts';
import { timelineDuration } from '@linetest/core';
import type { CourseService } from '../domains/work/index.js';
import { defaultProjectsDirectory } from '../infra/config/projects-directory.js';
import { snapshotCache } from './snapshot-cache.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';

const EMPTY_SESSION: AcpSession = {
  connection: { status: 'disconnected' },
  messages: [],
  configOptions: [],
  prompting: false,
  conversations: [],
};

/** 从全局插件配置解析启用中的本地素材库路径。 */
export function resolveGlobalLibraryDir(preferences: AppConfig): string | undefined {
  const cfg = preferences.plugins.local_media_library;
  const raw = cfg?.enabled ? (cfg.settings.libraryDir ?? cfg.settings.directory) : undefined;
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

const EMPTY_VIEW = { status: 'empty' } as const;
const EMPTY_LIST = [] as const;

function buildViewSnapshot(opened: OpenWork, cache: ReturnType<typeof snapshotCache>) {
  const { editor } = opened;
  const view = editor.view();
  if (view.status === 'base') {
    opened.mediaSession.mayHavePreview = false;
    return view;
  }
  const base = editor.repo.work;
  const baseDurationTicks = cache.baseDuration([base], () =>
    timelineDuration(editor.domain.resolve(base)),
  );
  return cache.preview([view, base], () => ({ ...view, baseDurationTicks }));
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

function buildWorkFields(ctx: WorkbenchHostContext, cache: ReturnType<typeof snapshotCache>) {
  const opened = ctx.current;
  const captureFields = buildCaptureFields(opened);
  if (!opened) {
    return {
      ...captureFields,
      authorizedFolders: EMPTY_LIST,
      view: EMPTY_VIEW,
      undoCount: 0,
      redoCount: 0,
      snapshots: [],
      importNotice: undefined,
      assetAnalysis: {},
      videoProxies: {},
      pendingSeekTick: undefined,
      pendingSeekId: undefined,
      jobs: EMPTY_LIST,
      currentWorkHasCustomCover: false,
      session: EMPTY_SESSION,
    };
  }
  const { editor } = opened;
  const view = buildViewSnapshot(opened, cache);
  const conversation = editor.log.state.activeConversationId;
  const saved = conversation ? editor.repo.index.assistants.list(conversation) : [];
  const liveRuns = new Map(
    [...(opened.assistantRuns?.values() ?? [])]
      .filter((run) => run.conversationId === conversation)
      .map((run) => [run.id, run]),
  );
  const tasks = liveRuns.size
    ? saved.map((t) => {
        const live = liveRuns.get(t.id);
        return live
          ? {
              ...t,
              result: live.text,
              ...(live.progress ? { progress: live.progress } : {}),
              ...(live.items.length ? { items: [...live.items] } : {}),
            }
          : t;
      })
    : saved;
  return {
    ...captureFields,
    authorizedFolders: cache.authorizedFolders(opened, resolveGlobalLibraryDir(ctx.preferences)),
    view,
    undoCount: editor.undoCount,
    redoCount: editor.redoCount,
    snapshots: opened.snapshots,
    importNotice: opened.importNotice,
    assetAnalysis: opened.analysis.states(),
    videoProxies: opened.mediaSession.proxyStates(view.work),
    pendingSeekTick: opened.pendingSeek?.tick,
    pendingSeekId: opened.pendingSeek?.id,
    jobs: editor.repo.index.jobs(),
    currentWorkHasCustomCover: cache.cover([editor.repo.directory, ctx.coverRevision], () =>
      ctx.covers.hasCustomCover('work', editor.repo.directory),
    ),
    session: {
      ...cache.session(editor),
      ...opened.acp.promptQueue?.snapshot(),
      ...(tasks.length && { assistantTasks: tasks }),
    },
  };
}

function buildAgentAndSpeechFields(
  ctx: WorkbenchHostContext,
  cache: ReturnType<typeof snapshotCache>,
) {
  const selected = ctx.agents.builtinConfig;
  const builtinProviders = ctx.preferences.builtinProviders.map(({ apiKey, ...fields }) => ({
    ...fields,
    apiKeyConfigured: Boolean(apiKey),
  }));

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
    ...(ctx.creativeGuides.requiresApproval(
      ctx.current?.editor.repo.work.templateContext?.guide,
    ) && { guideRequiresApproval: true }),
    detectedAgents: ctx.agents.detectedAgents,
    agentAvailability: ctx.agents.availabilitySnapshot(),
    agentConfigs: ctx.agents.configs,
    plugins,
    speechProfiles: cache.speechProfiles(
      [
        ctx.localModelsSnapshot.installed,
        ctx.localModelsSnapshot.runtimeAvailable,
        ...ctx.preferences.speechProfiles,
      ],
      () => ctx.preferences.speechProfiles.map((profile) => ctx.speech.summary(profile)),
    ),
    activeSpeechProfileId: ctx.preferences.activeSpeechProfileId ?? null,
    ...(ctx.speechMigrationWarning ? { speechMigrationWarning: ctx.speechMigrationWarning } : {}),
    speechRecognition: ctx.speechRecognition.summary(plugins),
  };
}

/** 汇总当前宿主、作品、课程、代理与语音服务状态，产出经契约校验的只读快照。 */
export function buildWorkbenchSnapshot(ctx: WorkbenchHostContext): WorkbenchSnapshot {
  const cache = snapshotCache(ctx);
  return cache.parse({
    appVersion: ctx.appVersion,
    creativeGuides: ctx.creativeGuides.snapshot(),
    templates: ctx.templates.snapshot(),
    ...(ctx.templateNotice ? { templateNotice: ctx.templateNotice } : {}),
    localModels: ctx.localModelsSnapshot,
    desktopPrefs: ctx.preferences.desktopPrefs,
    preflight: ctx.preflight,
    onboardingCompleted: Boolean(ctx.preferences.onboardingCompletedAt),
    updateState: ctx.updateState,
    skillsState: ctx.skillsState,
    recentWorks: ctx.preferences.recentWorks,
    course: cache.courseSnapshot(ctx, () => resolveCourseSnapshot(ctx.course)),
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
    ...buildWorkFields(ctx, cache),
    ...buildAgentAndSpeechFields(ctx, cache),
  });
}
