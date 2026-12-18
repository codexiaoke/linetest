import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { DesktopRequest, WorkDocument } from '@linetest/contracts';
import { WorkRepository, workInterruptionReasons } from '../domains/work/index.js';
import { assembleOpenWork, recordRecentWork } from './open-work.js';
import { workRunning } from './work-runtime-pool.js';
import { disposeWork, disposeBackground } from './work-resources.js';
import { allocateWorkDirectory, isTemporaryLocation } from '../infra/config/projects-directory.js';
import { coreDomain } from '../infra/ports.js';
import { hydrateAndWarmup } from './acp-bridge.js';
import {
  ensureTemplatesLoaded,
  requireStyleKit,
  styleAudioMix,
} from './handlers/template-handlers.js';
import { resolveProjectsDirectory } from './snapshot.js';
import type { HostRequest, OpenWork, WorkbenchHostContext, WorkSwitchRequest } from './types.js';

/** 录音和投影只属于前景，切走时停止；驻留作品不释放写锁和队列。 */
export async function detachCurrentWork(ctx: WorkbenchHostContext, park = false): Promise<void> {
  const current = ctx.current;
  if (!current) return;
  ctx.voiceInput?.cancel.abort();
  current.editor.endPreview();
  if (park) ctx.pool.park(current);
  ctx.current = undefined;
  if (ctx.voiceInput) await Promise.allSettled([ctx.voiceInput.pending]);
  if (!park) await disposeWork(ctx, current);
}

export function cancelBackgroundWork(
  ctx: WorkbenchHostContext,
  req: Extract<HostRequest, { type: 'cancel_background_work' }>,
) {
  return ctx.sequence(async () => {
    const work = ctx.pool.take(req.workDirectory);
    if (!work) throw new Error('后台作品不存在或已切回前景');
    try {
      await disposeWork(ctx, work);
    } finally {
      ctx.broadcast();
    }
  });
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

interface SwitchPlan {
  target?: OpenWork | undefined;
  changeCourse?: boolean;
  run: (park: boolean) => Promise<void>;
}

function selectEpisode(
  ctx: WorkbenchHostContext,
  opened: OpenWork,
  episode: { id?: string | undefined; pendingSeek: OpenWork['pendingSeek'] },
) {
  const episodeId = episode.id ?? opened.episodeId;
  if (episodeId || ctx.course.activeEpisodeId) ctx.course.setActiveEpisode(episodeId ?? null);
  if (episodeId) opened.episodeId = episodeId;
  if (episode.pendingSeek) opened.pendingSeek = episode.pendingSeek;
  else delete opened.pendingSeek;
}

/** 默认作品库的目录分配也会写盘，必须先校验配方及最终风格，再一次性创建完整清单。 */
async function initialWork(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'create_work' }>,
): Promise<WorkDocument> {
  const domain = ctx.options.domain ?? coreDomain;
  if (req.guideId && req.blueprintId) throw new Error('请只选择一个创作模板');
  const guide = req.guideId ? ctx.creativeGuides.resolve(req.guideId) : undefined;
  const work =
    req.blueprintId || req.styleKitId
      ? await styledWork(ctx, req)
      : domain.create(req.title, req.aspectRatio ?? '16:9');
  return guide ? { ...work, templateContext: { ...work.templateContext, guide } } : work;
}

async function styledWork(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'create_work' }>,
): Promise<WorkDocument> {
  const domain = ctx.options.domain ?? coreDomain;
  await ensureTemplatesLoaded(ctx);
  const blueprint = req.blueprintId ? ctx.templates.resolveBlueprint(req.blueprintId) : undefined;
  if (req.blueprintId && !blueprint) throw new Error('找不到指定配方：' + req.blueprintId);
  const styleKitId = req.styleKitId ?? blueprint?.defaultStyleKitId;
  if (!styleKitId) throw new Error('配方缺少默认风格包');
  const kit = requireStyleKit(ctx, styleKitId);
  return {
    ...domain.create(req.title, req.aspectRatio ?? blueprint?.defaultAspectRatio ?? '16:9'),
    visualTheme: kit.visualTheme,
    audioMix: styleAudioMix(kit),
    templateContext: {
      ...(blueprint && { blueprintId: blueprint.id }),
      styleKitId: kit.id,
    },
  };
}

async function openWorkAtDirectory(
  ctx: WorkbenchHostContext,
  initial: WorkDocument | undefined,
  directory: string,
  episode: { id?: string | undefined; pendingSeek: OpenWork['pendingSeek']; park: boolean },
): Promise<void> {
  const resident = initial ? undefined : ctx.pool.take(directory);
  let repo: WorkRepository | undefined;
  let opened = resident;
  try {
    if (!opened) {
      repo = initial ? WorkRepository.create(directory, initial) : WorkRepository.open(directory);
      opened = assembleOpenWork(ctx, repo);
    }
    recordRecentWork(ctx, opened.editor.repo);
    selectEpisode(ctx, opened, episode);
    await detachCurrentWork(ctx, episode.park);
    ctx.current = opened;
    if (!resident) {
      opened.mediaSession.reconcileVideoProxies(false);
      opened.analysis.reconcile(opened.editor.repo.work.assets);
      hydrateAndWarmup(ctx, opened);
    }
  } catch (error) {
    if (opened && ctx.current === opened) ctx.current = undefined;
    if (resident) ctx.pool.park(resident);
    else if (opened) await disposeWork(ctx, opened);
    else repo?.close();
    throw error;
  } finally {
    ctx.broadcast();
  }
}

async function openCourseAtDirectory(
  ctx: WorkbenchHostContext,
  req: Extract<DesktopRequest, { type: 'open_course' | 'create_course' }>,
  directory: string,
  park: boolean,
): Promise<void> {
  const opened =
    req.type === 'create_course'
      ? ctx.course.createCourse(directory, req)
      : ctx.course.openCourse(directory);
  try {
    await detachCurrentWork(ctx, park);
    ctx.writeConfig({
      ...ctx.preferences,
      // 最近课程不设条数上限，按路径去重并置顶，欢迎页按可见范围加载封面。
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

async function closeCurrentWork(ctx: WorkbenchHostContext, park: boolean): Promise<void> {
  if (ctx.course.activeEpisodeId) ctx.course.setActiveEpisode(null);
  try {
    await detachCurrentWork(ctx, park);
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
): Promise<SwitchPlan | undefined> {
  const initial = req.type === 'create_work' ? await initialWork(ctx, req) : undefined;
  if (ctx.closed) return;
  const path = await resolveOpenWorkDirectory(ctx, req);
  if (!path) return undefined;
  const directory = req.type === 'open_work' ? realpathSync.native(path) : path;
  const pendingSeek =
    episode?.seekToTick === undefined ? undefined : { id: randomUUID(), tick: episode.seekToTick };
  if (
    req.type === 'open_work' &&
    ctx.current?.workDirectory === directory &&
    !ctx.current.editor.repo.requiresReopen
  ) {
    if (episode) {
      ctx.course.setActiveEpisode(episode.id);
      ctx.current.episodeId = episode.id;
    }
    if (pendingSeek) ctx.current.pendingSeek = pendingSeek;
    else delete ctx.current.pendingSeek;
    ctx.broadcast();
    return undefined;
  }
  return {
    target: req.type === 'open_work' ? ctx.pool.get(directory) : undefined,
    run: async (park) => {
      if (ctx.current?.workDirectory === directory && ctx.current.editor.repo.requiresReopen)
        await detachCurrentWork(ctx);
      return openWorkAtDirectory(ctx, initial, directory, { id: episode?.id, pendingSeek, park });
    },
  };
}

/** 只确定去向。清除课节、创建目录和替换课程索引都要等到确认之后。 */
async function prepareWorkSwitch(
  ctx: WorkbenchHostContext,
  req: WorkSwitchRequest,
): Promise<SwitchPlan | undefined> {
  switch (req.type) {
    case 'close_work':
      return { run: (park) => closeCurrentWork(ctx, park) };
    case 'close_course':
      return { changeCourse: true, run: () => closeCurrentCourse(ctx) };
    case 'create_course':
    case 'open_course': {
      const directory =
        req.directory ??
        (req.type === 'create_course'
          ? await pickDirectoryForCreate(ctx, () =>
              ctx.options.chooseCourseDirectory?.('create_course'),
            )
          : await ctx.options.chooseCourseDirectory?.('open_course'));
      if (!directory) return;
      const changeCourse =
        req.type === 'create_course' ||
        ctx.course.snapshot()?.courseDirectory !== realpathSync.native(directory);
      return { changeCourse, run: (park) => openCourseAtDirectory(ctx, req, directory, park) };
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

function interruptionReasons(current: OpenWork) {
  const session = current.editor.log.state;
  return workInterruptionReasons({
    session: { ...session, prompting: session.prompting || Boolean(session.runningConversationId) },
    jobs: current.editor.repo.index.jobs(),
    capture: current.capture.state,
  });
}

function canPark(ctx: WorkbenchHostContext, current: OpenWork, plan: SwitchPlan) {
  return Boolean(
    !(current.episodeId && plan.changeCourse) &&
    !current.editor.repo.requiresReopen &&
    current.capture.state.status === 'idle' &&
    (plan.target ||
      ctx.pool.activeCount < ctx.pool.maxBackgroundWorks ||
      Boolean(ctx.pool.evictable())) &&
    workRunning(current),
  );
}

function switching(ctx: WorkbenchHostContext, plan: SwitchPlan, closeCourse: boolean) {
  const current = ctx.current;
  const episodes = plan.changeCourse ? ctx.pool.values().filter((w) => w.episodeId) : [];
  const leaving = current && (!closeCourse || current.episodeId);
  const park = Boolean(current && !closeCourse && canPark(ctx, current, plan));
  const reasons = leaving && !park ? interruptionReasons(current) : [];
  for (const episode of episodes)
    reasons.push(...interruptionReasons(episode).map((reason) => episode.title + ' · ' + reason));
  const proceed = async () => {
    if (ctx.closed || ctx.current !== current) return;
    if (plan.target && ctx.pool.get(plan.target.workDirectory) !== plan.target) return;
    if (episodes.some((w) => ctx.pool.get(w.workDirectory) !== w)) return;
    if (episodes.length) await disposeBackground(ctx, episodes);
    // 满池转入新后台作品前，自动释放已完成或已失败且无待审卡的常驻作品。
    if (park && !plan.target && ctx.pool.activeCount >= ctx.pool.maxBackgroundWorks) {
      const idle = ctx.pool.evictable();
      if (idle) await disposeBackground(ctx, [idle]);
    }
    const shouldPark =
      park && Boolean(plan.target || ctx.pool.activeCount < ctx.pool.maxBackgroundWorks);
    await plan.run(shouldPark);
  };
  return { current, reasons, proceed, title: current?.title ?? episodes[0]?.title ?? '课程' };
}

/** 系统确认框不能占住生命周期队列；返回后必须核对作品实例，防止误关重开的同名作品。 */
export async function switchWork(ctx: WorkbenchHostContext, req: WorkSwitchRequest) {
  const confirm = ctx.options.confirmInterruptWork;
  let pending: ReturnType<typeof switching> | undefined;
  await ctx.sequence(async () => {
    const plan = await prepareWorkSwitch(ctx, req);
    if (!plan || ctx.closed) return;
    const next = switching(ctx, plan, req.type === 'close_course');
    if (confirm && next.reasons.length) pending = next;
    else await next.proceed();
  });
  if (!pending || !confirm || ctx.closed || ctx.current !== pending.current) return;
  const { title, reasons, proceed } = pending;
  if ((await confirm({ title, reasons })) === 'interrupt') await ctx.sequence(proceed);
}
