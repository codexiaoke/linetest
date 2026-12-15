import {
  insertBgmPreset,
  insertSceneTemplate,
  insertSfxPreset,
  removeAuthorizedFolder,
} from '../../domains/work/index.js';
import { unavailableFrames } from '../../infra/ports.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { assertWorkStillOpen } from '../voice-align.js';
import { switchWork } from '../work-lifecycle.js';
import { unavailableTemplates } from './template-handlers.js';

type CreateWorkReq = Extract<HostRequest, { type: 'create_work' }>;
type OpenWorkReq = Extract<HostRequest, { type: 'open_work' }>;
type CloseWorkReq = Extract<HostRequest, { type: 'close_work' }>;
type OpenEpisodeReq = Extract<HostRequest, { type: 'open_course_episode' }>;
type StartCaptureReq = Extract<HostRequest, { type: 'start_capture' }>;
type StopCaptureReq = Extract<HostRequest, { type: 'stop_capture' }>;
type CommandReq = Extract<HostRequest, { type: 'command' }>;
type CommandsReq = Extract<HostRequest, { type: 'commands' }>;
type UndoReq = Extract<HostRequest, { type: 'undo' }>;
type RedoReq = Extract<HostRequest, { type: 'redo' }>;
type CreateSnapshotReq = Extract<HostRequest, { type: 'create_snapshot' }>;
type SetWorkCoverFrameReq = Extract<HostRequest, { type: 'set_work_cover_frame' }>;
type RestoreSnapshotReq = Extract<HostRequest, { type: 'restore_snapshot' }>;
type ReviewPlanReq = Extract<HostRequest, { type: 'review_plan' }>;
type ReviewCardReq = Extract<HostRequest, { type: 'review_card' }>;
type TuneCardReq = Extract<HostRequest, { type: 'tune_card' }>;
type CancelJobReq = Extract<HostRequest, { type: 'cancel_job' }>;
type InsertTemplateReq = Extract<HostRequest, { type: 'insert_scene_template' }>;
type InsertBgmReq = Extract<HostRequest, { type: 'insert_bgm_preset' }>;
type InsertSfxReq = Extract<HostRequest, { type: 'insert_sfx' }>;
type RemoveFolderReq = Extract<HostRequest, { type: 'remove_authorized_folder' }>;

async function setWorkCoverFromFrame(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: SetWorkCoverFrameReq,
): Promise<void> {
  const { editor } = current;
  const { repo } = editor;
  if (editor.view().status !== 'base') throw new Error('退出试看后才能将当前帧设为封面');
  const frames = ctx.options.frames ?? unavailableFrames;
  const result = await frames.inspect(
    repo.work,
    { frameIndices: [req.frameIndex], aspectRatio: repo.work.aspectRatio },
    AbortSignal.any([current.media.signal, ctx.shutdown.signal]),
    repo.directory,
  );
  const first = result.frames[0];
  if (!first?.image?.data) throw new Error('无法渲染当前帧作为封面');
  assertWorkStillOpen(ctx, current, current.media.signal);
  await ctx.covers.setCustomCoverFromFramePng(
    'work',
    repo.directory,
    Buffer.from(first.image.data, 'base64'),
  );
  ctx.coverRevision++;
  ctx.broadcast();
}

function handleCardOrPlanReview(current: OpenWork, req: ReviewPlanReq | ReviewCardReq) {
  const hadPreview = current.mediaSession.mayHavePreview;
  if (req.action === 'preview') current.mediaSession.mayHavePreview = true;
  try {
    if (req.type === 'review_plan') {
      return current.editor.reviewPlan(req.planId, req.action, req.cardIds, req.reviewVersion);
    }
    return current.editor.review(req.cardId, req.action, req.reviewVersion, req.acceptedBefore);
  } catch (error) {
    current.mediaSession.mayHavePreview = hadPreview;
    throw error;
  }
}

export const workLifecycleHandlers = {
  create_work: (ctx: WorkbenchHostContext, req: CreateWorkReq) => {
    if (req.blueprintId || req.styleKitId) unavailableTemplates();
    return switchWork(ctx, req);
  },
  open_work: (ctx: WorkbenchHostContext, req: OpenWorkReq) => switchWork(ctx, req),
  close_work: (ctx: WorkbenchHostContext, req: CloseWorkReq) => switchWork(ctx, req),
  open_course_episode: (ctx: WorkbenchHostContext, req: OpenEpisodeReq) => switchWork(ctx, req),
};

export const workRequestHandlers = {
  cancel_capture: (_ctx: WorkbenchHostContext, current: OpenWork) => current.capture.cancel(),
  start_capture: (_ctx: WorkbenchHostContext, current: OpenWork, req: StartCaptureReq) =>
    current.capture.start(req),
  retake_capture: (_ctx: WorkbenchHostContext, current: OpenWork) => current.capture.retake(),
  stop_capture: (_ctx: WorkbenchHostContext, current: OpenWork, req: StopCaptureReq) =>
    current.capture.stop(req.autoCursor, req.autoZoom),
  command: (_ctx: WorkbenchHostContext, current: OpenWork, req: CommandReq) =>
    current.editor.reviewCommands([req.command]),
  commands: (_ctx: WorkbenchHostContext, current: OpenWork, req: CommandsReq) =>
    current.editor.reviewCommands(req.commands),
  undo: (_ctx: WorkbenchHostContext, current: OpenWork, req: UndoReq) =>
    current.editor.history(req.type),
  redo: (_ctx: WorkbenchHostContext, current: OpenWork, req: RedoReq) =>
    current.editor.history(req.type),
  create_snapshot: (ctx: WorkbenchHostContext, current: OpenWork, req: CreateSnapshotReq) => {
    current.snapshots.unshift(current.editor.repo.saveSnapshot(req.label));
    ctx.broadcast();
  },
  set_work_cover_frame: setWorkCoverFromFrame,
  restore_snapshot: (_ctx: WorkbenchHostContext, current: OpenWork, req: RestoreSnapshotReq) =>
    current.editor.edit(current.editor.repo.readSnapshot(req.snapshotId)),
  review_plan: (_ctx: WorkbenchHostContext, current: OpenWork, req: ReviewPlanReq) =>
    handleCardOrPlanReview(current, req),
  review_card: (_ctx: WorkbenchHostContext, current: OpenWork, req: ReviewCardReq) =>
    handleCardOrPlanReview(current, req),
  tune_card: (_ctx: WorkbenchHostContext, current: OpenWork, req: TuneCardReq) =>
    current.editor.tune(req.cardId, req.paramId, req.value),
  cancel_job: (_ctx: WorkbenchHostContext, current: OpenWork, req: CancelJobReq) =>
    current.queue.cancel(req.jobId),
  insert_scene_template: (
    _ctx: WorkbenchHostContext,
    current: OpenWork,
    req: InsertTemplateReq,
  ) => {
    if (current.editor.view().status !== 'base')
      throw new Error('退出试看后才能插入包装或舞台模板');
    insertSceneTemplate(current.editor, req);
  },
  insert_bgm_preset: (_ctx: WorkbenchHostContext, current: OpenWork, req: InsertBgmReq) => {
    if (current.editor.view().status !== 'base') throw new Error('退出试看后才能插入内置底乐');
    insertBgmPreset(current.editor, req);
  },
  insert_sfx: (_ctx: WorkbenchHostContext, current: OpenWork, req: InsertSfxReq) => {
    if (current.editor.view().status !== 'base') throw new Error('退出试看后才能插入内置音效');
    insertSfxPreset(current.editor, req);
  },
  remove_authorized_folder: (
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: RemoveFolderReq,
  ) => {
    removeAuthorizedFolder(current.editor.repo.directory, req.folderId);
    ctx.broadcast();
  },
};
