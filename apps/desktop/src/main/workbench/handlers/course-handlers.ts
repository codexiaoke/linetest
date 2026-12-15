import { realpathSync } from 'node:fs';
import type { HostRequest, WorkbenchHostContext } from '../types.js';
import { switchWork } from '../work-lifecycle.js';

type CreateCourseReq = Extract<HostRequest, { type: 'create_course' }>;
type OpenCourseReq = Extract<HostRequest, { type: 'open_course' }>;
type CloseCourseReq = Extract<HostRequest, { type: 'close_course' }>;
type ApplyCourseStyleReq = Extract<HostRequest, { type: 'apply_course_style' }>;
type CreateEpisodeReq = Extract<HostRequest, { type: 'create_course_episode' }>;
type SaveStyleTemplateReq = Extract<HostRequest, { type: 'save_course_style_template' }>;
type RemoveRecentCourseReq = Extract<HostRequest, { type: 'remove_recent_course' }>;

function canonicalDirectory(directory: string) {
  try {
    return realpathSync.native(directory);
  } catch {
    return directory;
  }
}

async function applyCourseStyle(
  ctx: WorkbenchHostContext,
  req: ApplyCourseStyleReq,
): Promise<void> {
  const episodeId = req.episodeId ?? ctx.course.activeEpisodeId ?? undefined;
  const directory = episodeId
    ? canonicalDirectory(ctx.course.resolveEpisodeDirectory(episodeId))
    : undefined;
  const editor = (directory && ctx.pool.get(directory)?.editor) || ctx.current?.editor;
  if (episodeId && editor && directory === editor.repo.directory) {
    if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    ctx.course.applyStyleToEpisode(episodeId, editor.repo, (work) => editor.edit(work));
    return;
  }
  ctx.course.applyStyleToEpisode(episodeId);
  ctx.broadcast();
}

export const courseLifecycleHandlers = {
  create_course: (ctx: WorkbenchHostContext, req: CreateCourseReq) => switchWork(ctx, req),
  open_course: (ctx: WorkbenchHostContext, req: OpenCourseReq) => switchWork(ctx, req),
  close_course: (ctx: WorkbenchHostContext, req: CloseCourseReq) => switchWork(ctx, req),
  apply_course_style: (ctx: WorkbenchHostContext, req: ApplyCourseStyleReq) =>
    ctx.sequence(() => applyCourseStyle(ctx, req)),
};

export const courseAppHandlers = {
  create_course_episode: (ctx: WorkbenchHostContext, req: CreateEpisodeReq) => {
    ctx.course.createEpisode(req);
    ctx.broadcast();
  },
  save_course_style_template: (ctx: WorkbenchHostContext, req: SaveStyleTemplateReq) => {
    ctx.course.saveStyleFromEpisode(req.episodeId);
    ctx.broadcast();
  },
  scan_course_provenance: (ctx: WorkbenchHostContext) => {
    ctx.course.scanProvenance();
    ctx.broadcast();
  },
  remove_recent_course: (ctx: WorkbenchHostContext, req: RemoveRecentCourseReq) => {
    ctx.writeConfig({
      ...ctx.preferences,
      recentCourses: ctx.preferences.recentCourses.filter((r) => r.path !== req.path),
    });
    ctx.broadcast();
  },
};
