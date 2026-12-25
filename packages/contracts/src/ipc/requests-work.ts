import { z } from 'zod';
import { ExportPresetSchema } from '../agent/config.js';
import { BgmPresetIdSchema } from '../media/speech.js';
import { IdSchema, SafeRelativeDirSchema, WorkTitleSourceSchema } from '../shared/fields.js';
import { AspectRatioSchema, FrameIndexSchema, TickSchema } from '../shared/time.js';
import { SceneTemplateIdSchema, SfxPresetIdSchema } from '../templates/director-packs.js';
import { TemplateIdSchema } from '../templates/scene-template-meta.js';
import { CourseStyleTemplateSchema } from '../work/course.js';
import { ProjectCoverKindSchema } from './snapshot.js';

/** 作品、课程、素材、录屏、快照与导出相关的渲染层结构化请求分支。 */
export const WORK_AND_MEDIA_REQUESTS = [
  // 文件定位只接受当前作品已经登记的素材 ID，导演消息不能指定宿主路径。
  z.strictObject({ type: z.literal('reveal_asset'), assetId: IdSchema }),
  z.strictObject({ type: z.literal('retry_asset_analysis'), assetId: IdSchema }),
  z.strictObject({ type: z.literal('transcribe_asset'), assetId: IdSchema }),
  z.strictObject({
    type: z.literal('insert_scene_template'),
    templateId: SceneTemplateIdSchema,
    startTick: TickSchema.nonnegative(),
    trackId: IdSchema.optional(),
    newTrack: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('insert_bgm_preset'),
    presetId: BgmPresetIdSchema,
    startTick: TickSchema.nonnegative().optional(),
    trackId: IdSchema.optional(),
    loopToEnd: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('insert_sfx'),
    sfxId: SfxPresetIdSchema,
    startTick: TickSchema.nonnegative(),
    trackId: IdSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('create_work'),
    guideId: TemplateIdSchema.optional(),
    styleKitId: TemplateIdSchema.optional(),
    directory: IdSchema.optional(),
    useDefaultLibrary: z.boolean().optional(),
    title: IdSchema,
    titleSource: WorkTitleSourceSchema.exclude(['director']).optional(),
    aspectRatio: AspectRatioSchema.optional(),
  }),
  z.strictObject({ type: z.literal('open_work'), directory: IdSchema.optional() }),
  z.strictObject({ type: z.literal('close_work') }),
  z.strictObject({
    type: z.literal('create_course'),
    directory: IdSchema.optional(),
    title: IdSchema,
    description: z.string().optional(),
    styleTemplate: CourseStyleTemplateSchema.optional(),
  }),
  z.strictObject({ type: z.literal('open_course'), directory: IdSchema.optional() }),
  z.strictObject({ type: z.literal('close_course') }),
  z.strictObject({
    type: z.literal('create_course_episode'),
    title: IdSchema,
    relativeDir: SafeRelativeDirSchema.optional(),
    summary: z.string().optional(),
    inheritStyle: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('open_course_episode'),
    episodeId: IdSchema,
    seekToTick: TickSchema.nonnegative().optional(),
  }),
  z.strictObject({ type: z.literal('apply_course_style'), episodeId: IdSchema.optional() }),
  z.strictObject({ type: z.literal('scan_course_provenance') }),
  z.strictObject({ type: z.literal('save_course_style_template'), episodeId: IdSchema.optional() }),
  z.strictObject({ type: z.literal('remove_recent_course'), path: IdSchema }),
  z.strictObject({ type: z.literal('choose_projects_directory') }),
  z.strictObject({ type: z.literal('set_ffmpeg_path'), path: z.string().nullable() }),
  z.strictObject({
    type: z.literal('start_capture'),
    windowId: z.int().positive(),
    pid: z.int().positive().optional(),
    countdownSeconds: z.int().min(0).max(5).default(3),
    autoCursor: z.boolean().default(true),
    autoZoom: z.boolean().default(false),
    windowTitle: IdSchema,
    insertAtTick: TickSchema.nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('stop_capture'),
    autoCursor: z.boolean().optional(),
    autoZoom: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('cancel_capture') }),
  z.strictObject({ type: z.literal('retake_capture') }),
  z.strictObject({ type: z.literal('remove_recent_work'), path: IdSchema }),
  z.strictObject({
    type: z.literal('set_project_cover'),
    kind: ProjectCoverKindSchema,
    directory: IdSchema,
    filePath: IdSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('clear_project_cover'),
    kind: ProjectCoverKindSchema,
    directory: IdSchema,
  }),
  z.strictObject({ type: z.literal('set_work_cover_frame'), frameIndex: FrameIndexSchema }),
  z.strictObject({ type: z.literal('create_snapshot'), label: IdSchema }),
  z.strictObject({ type: z.literal('restore_snapshot'), snapshotId: IdSchema }),
  z.strictObject({
    type: z.literal('start_export'),
    preset: ExportPresetSchema.optional(),
    outputPath: IdSchema.optional(),
  }),
  z.strictObject({ type: z.literal('reveal_exported_file'), jobId: IdSchema }),
  z
    .strictObject({
      type: z.literal('import_asset'),
      filePath: IdSchema.optional(),
      filePaths: z.array(IdSchema).min(1).optional(),
      insertAtTick: TickSchema.nonnegative().optional(),
      trackId: IdSchema.optional(),
    })
    .refine(
      (req) => !req.filePaths || (!req.filePath && req.insertAtTick === undefined && !req.trackId),
      '批量导入只支持添加到素材库',
    ),
  z.strictObject({
    type: z.literal('export_subtitles'),
    format: z.enum(['srt', 'vtt']).default('srt'),
    outputPath: IdSchema.optional(),
    bilingual: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal('cancel_job'), jobId: IdSchema }),
] as const;
