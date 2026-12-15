import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { DesktopRequest } from '@linetest/contracts';
import { MacCaptureHost, nativeCaptureRunner } from '../domains/capture/index.js';
import {
  AssetAnalysisService,
  WorkMediaSession,
  type WorkMediaSessionDeps,
} from '../domains/media/index.js';
import { withNarrationDrafts } from '../domains/speech/index.js';
import {
  SessionLog,
  WorkEditor,
  WorkRepository,
  workInterruptionReasons,
} from '../domains/work/index.js';
import { allocateWorkDirectory, isTemporaryLocation } from '../infra/config/projects-directory.js';
import { JobQueue } from '../infra/job-queue.js';
import { coreDomain } from '../infra/ports.js';
import { hydrateAndWarmup, makeAcpHost } from './acp-bridge.js';
import { resolveProjectsDirectory } from './snapshot.js';
import type { OpenWork, WorkbenchHostContext, WorkSwitchRequest } from './types.js';

/** 卸载当前作品：取消代理与分析任务、关闭录屏与 ACP 会话，最后释放数据库句柄。 */
export async function detachCurrentWork(ctx: WorkbenchHostContext): Promise<void> {
  const current = ctx.current;
  ctx.current = undefined;
  if (!current) return;
  try {
    current.mediaSession.clearAllProxyTransientRetryTimers();
    current.media.abort();
    ctx.options.frames?.clearHtmlLayouts?.();
    if (ctx.voiceInput) await Promise.allSettled([ctx.voiceInput.pending]);
    current.queue.close();
    await current.analysis.settled();
    try {
      await current.capture.cancel();
    } finally {
      await current.acp.close();
    }
  } finally {
    current.editor.repo.close();
    ctx.coverRevision++;
  }
}

/**
 * 经目录选择框确定新建作品或课程的落盘目录；选到系统临时目录时经宿主注入的确认框提示风险，
 * 选「重新选择」时循环重试，取消或宿主关闭时中止。程序化直传 `req.directory` 不经过本方法。
 */
async function pickDirectoryForCreate(
  ctx: WorkbenchHostContext,
  pick: () => Promise<string | undefined> | undefined,
): Promise<string | undefined> {
  while (true) {
    const chosen = await pick();
    if (ctx.closed || !chosen) return undefined;
    if (!isTemporaryLocation(chosen) || !ctx.options.confirmTemporaryLocation) return chosen;
    const decision = await ctx.options.confirmTemporaryLocation(chosen);
    if (ctx.closed) return undefined;
    if (decision === 'proceed') return chosen;
    if (decision === 'cancel') return undefined;
  }
}

function buildMediaSessionDeps(ctx: WorkbenchHostContext): WorkMediaSessionDeps {
  return {
    ...(ctx.options.ensureVideoProxy && { ensureVideoProxy: ctx.options.ensureVideoProxy }),
    ...(ctx.options.readReadyVideoProxy && {
      readReadyVideoProxy: ctx.options.readReadyVideoProxy,
    }),
    ...(ctx.options.hashFileHandle && { hashFileHandle: ctx.options.hashFileHandle }),
    ...(ctx.options.hashProxyFileHandle && {
      hashProxyFileHandle: ctx.options.hashProxyFileHandle,
    }),
    ...(ctx.options.openProxyFileForRead && {
      openProxyFileForRead: ctx.options.openProxyFileForRead,
    }),
  };
}

function buildWorkEditor(ctx: WorkbenchHostContext, repo: WorkRepository): WorkEditor {
  const domain = ctx.options.domain ?? coreDomain;
  let editor: WorkEditor | undefined = undefined;
  const onEditorChanged = () => {
    if (editor && ctx.current?.editor === editor) {
      ctx.current.mediaSession.reconcileVideoProxies(false);
      ctx.current.analysis.reconcile(editor.repo.work.assets);
    }
    ctx.broadcast();
  };
  const makeEditor =
    ctx.options.createWorkEditor ??
    ((...args: ConstructorParameters<typeof WorkEditor>) => new WorkEditor(...args));
  const createdEditor = makeEditor({
    repo,
    log: new SessionLog(repo.index, onEditorChanged),
    domain: withNarrationDrafts(domain, repo.directory),
    changed: onEditorChanged,
    shouldAutoAccept: () => ctx.preferences.agentPermissionMode !== 'approval_required',
    speechProfile: (profileId) =>
      ctx.speech.narrationOptions({ profileId }, ctx.shutdown.signal).options.profile,
  });
  editor = createdEditor;
  return createdEditor;
}

function recordRecentWork(ctx: WorkbenchHostContext, repo: WorkRepository): void {
  ctx.writeConfig({
    ...ctx.preferences,
    // 最近作品不设条数上限，按路径去重并置顶，欢迎页自行分页展示。
    recentWorks: [
      {
        path: repo.directory,
        title: repo.work.metadata.title,
        aspectRatio: repo.work.aspectRatio,
        updatedAt: new Date().toISOString(),
      },
      ...ctx.preferences.recentWorks.filter((r) => r.path !== repo.directory),
    ],
  });
}

function assembleOpenWork(
  ctx: WorkbenchHostContext,
  repo: WorkRepository,
  pendingSeek: OpenWork['pendingSeek'],
): OpenWork {
  const createdEditor = buildWorkEditor(ctx, repo);
  const queue = new JobQueue();
  queue.subscribe((job) => {
    repo.index.saveJob(job);
    if (ctx.current?.editor === createdEditor) ctx.broadcast();
  });
  const acp = makeAcpHost(ctx, createdEditor, queue);
  const snapshots = repo.listSnapshots();
  createdEditor.refreshPlans();
  createdEditor.view();
  recordRecentWork(ctx, repo);
  const capture = new MacCaptureHost(
    createdEditor,
    ctx.options.captureRunner ?? nativeCaptureRunner,
    ctx.broadcast,
  );
  const media = new AbortController();
  const mediaSession: WorkMediaSession = new WorkMediaSession({
    editor: createdEditor,
    signal: media.signal,
    isActive: () => !ctx.closed && ctx.current?.mediaSession === mediaSession,
    broadcast: ctx.broadcast,
    ffmpegPath: () => ctx.preferences.ffmpegPath,
    deps: buildMediaSessionDeps(ctx),
  });
  return {
    editor: createdEditor,
    acp,
    queue,
    snapshots,
    capture,
    media,
    mediaSession,
    pickingRequests: new Set(),
    analysis: new AssetAnalysisService({
      globalCache: ctx.analysisCache,
      mediaSession,
      directory: repo.directory,
      signal: media.signal,
      recognition: ctx.speechRecognition,
      dictionary: () => repo.work.pronunciationDict,
      ffmpegPath: () => ctx.preferences.ffmpegPath,
      waitForProxies: (signal) => mediaSession.waitForVideoProxies(signal),
      changed: ctx.broadcast,
    }),
    ...(pendingSeek && { pendingSeek }),
  };
}

async function openWorkAtDirectory(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
  directory: string,
  episode: { id?: string | undefined; pendingSeek: OpenWork['pendingSeek'] },
): Promise<void> {
  if (ctx.course.activeEpisodeId) ctx.course.setActiveEpisode(null);
  let repo: WorkRepository | undefined;
  try {
    await detachCurrentWork(ctx);
    const domain = ctx.options.domain ?? coreDomain;
    const repository =
      req.type === 'create_work'
        ? WorkRepository.create(directory, domain.create(req.title, req.aspectRatio ?? '16:9'))
        : WorkRepository.open(directory);
    repo = repository;
    const opened = assembleOpenWork(ctx, repository, episode.pendingSeek);
    if (episode.id) ctx.course.setActiveEpisode(episode.id);
    ctx.current = opened;
    // 打开作品时在后台串行补生成缺失或过期的视频代理，不阻塞打开；切换或关闭作品时随 media.signal 中止。
    opened.mediaSession.reconcileVideoProxies(false);
    opened.analysis.reconcile(repository.work.assets);
    hydrateAndWarmup(ctx, opened);
  } catch (e) {
    ctx.current = undefined;
    if (ctx.course.activeEpisodeId) ctx.course.setActiveEpisode(null);
    repo?.close();
    throw e;
  } finally {
    ctx.broadcast();
  }
}

async function openCourseAtDirectory(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'open_course' | 'create_course' }>,
  directory: string,
): Promise<void> {
  const opened =
    req.type === 'create_course'
      ? ctx.course.createCourse(directory, req)
      : ctx.course.openCourse(directory);
  try {
    await detachCurrentWork(ctx);
    ctx.writeConfig({
      ...ctx.preferences,
      // 最近课程不设条数上限，按路径去重并置顶，欢迎页自行分页展示。
      recentCourses: [
        {
          path: opened.courseDirectory,
          title: opened.course.metadata.title,
          aspectRatio: opened.course.styleTemplate.aspectRatio,
          updatedAt: new Date().toISOString(),
        },
        ...ctx.preferences.recentCourses.filter((r) => r.path !== opened.courseDirectory),
      ],
    });
  } finally {
    ctx.broadcast();
  }
}

async function closeCurrentWork(ctx: WorkbenchHostContext): Promise<void> {
  if (ctx.course.activeEpisodeId) ctx.course.setActiveEpisode(null);
  try {
    await detachCurrentWork(ctx);
  } finally {
    ctx.broadcast();
  }
}

async function closeCurrentCourse(ctx: WorkbenchHostContext): Promise<void> {
  const hadOpenEpisode = ctx.course.activeEpisodeId !== null;
  ctx.course.closeCourse();
  try {
    if (hadOpenEpisode) await detachCurrentWork(ctx);
  } finally {
    ctx.broadcast();
  }
}

async function resolveOpenWorkDirectory(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
): Promise<string | undefined> {
  if (req.directory) return req.directory;
  if (req.type === 'open_work') return ctx.options.chooseDirectory?.('open_work');
  if (req.useDefaultLibrary) {
    return allocateWorkDirectory(resolveProjectsDirectory(ctx.preferences), req.title);
  }
  return pickDirectoryForCreate(ctx, () => ctx.options.chooseDirectory?.('create_work'));
}

async function prepareOpen(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'open_work' | 'create_work' }>,
  episode?: { id: string; seekToTick?: number | undefined },
): Promise<(() => Promise<void>) | undefined> {
  const directory = await resolveOpenWorkDirectory(ctx, req);
  if (!directory) return undefined;
  const pendingSeek =
    episode?.seekToTick === undefined ? undefined : { id: randomUUID(), tick: episode.seekToTick };
  if (
    req.type === 'open_work' &&
    ctx.current?.editor.repo.directory === realpathSync.native(directory) &&
    !ctx.current.editor.repo.requiresReopen
  ) {
    if (episode) ctx.course.setActiveEpisode(episode.id);
    else if (ctx.course.activeEpisodeId) ctx.course.setActiveEpisode(null);
    if (pendingSeek) ctx.current.pendingSeek = pendingSeek;
    else delete ctx.current.pendingSeek;
    ctx.broadcast();
    return undefined;
  }
  return () => openWorkAtDirectory(ctx, req, directory, { id: episode?.id, pendingSeek });
}

/** 只确定去向。清除课节、创建目录和替换课程索引都要等到确认之后。 */
async function prepareWorkSwitch(
  ctx: WorkbenchHostContext,
  req: WorkSwitchRequest,
): Promise<(() => Promise<void>) | undefined> {
  switch (req.type) {
    case 'close_work':
      return () => closeCurrentWork(ctx);
    case 'close_course':
      if (!ctx.course.activeEpisodeId) {
        await closeCurrentCourse(ctx);
        return undefined;
      }
      return () => closeCurrentCourse(ctx);
    case 'create_course':
    case 'open_course': {
      const directory =
        req.directory ??
        (req.type === 'create_course'
          ? await pickDirectoryForCreate(ctx, () =>
              ctx.options.chooseCourseDirectory?.('create_course'),
            )
          : await ctx.options.chooseCourseDirectory?.('open_course'));
      return directory ? () => openCourseAtDirectory(ctx, req, directory) : undefined;
    }
    case 'open_course_episode':
      return prepareOpen(
        ctx,
        { type: 'open_work', directory: ctx.course.resolveEpisodeDirectory(req.episodeId) },
        { id: req.episodeId, seekToTick: req.seekToTick },
      );
    case 'create_work':
    case 'open_work':
      return prepareOpen(ctx, req);
  }
}

/**
 * 目录选择和无需确认的切换仍按请求顺序执行。普通请求也会等待 lifecycle，
 * 因此仅把待执行的切换带出队列，等用户确认后再入队核对作品实例，防止误关重开的同名作品。
 */
export async function switchWork(ctx: WorkbenchHostContext, req: WorkSwitchRequest): Promise<void> {
  const confirm = ctx.options.confirmInterruptWork;
  let pending: { current: OpenWork; reasons: string[]; proceed: () => Promise<void> } | undefined;
  await ctx.sequence(async () => {
    const proceed = await prepareWorkSwitch(ctx, req);
    if (!proceed || ctx.closed) return;
    const current = ctx.current;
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
  if (!pending || !confirm || ctx.closed || ctx.current !== pending.current) return;
  const { current, reasons, proceed } = pending;
  const title = current.editor.repo.work.metadata.title;
  if ((await confirm({ title, reasons })) !== 'interrupt') return;
  await ctx.sequence(async () => {
    if (!ctx.closed && ctx.current === current) await proceed();
  });
}
