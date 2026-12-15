import { z } from 'zod';
import {
  CourseRelativePathSchema,
  haveUniqueIds,
  IdSchema,
  SafeRelativeDirSchema,
  Sha256Schema,
} from '../shared/fields.js';
import { ProvenanceSourceSchema } from './provenance.js';
import { freezeTree } from '../shared/readonly-tree.js';
import {
  AspectRatioSchema,
  RationalFpsSchema,
  TickRangeSchema,
  TickSchema,
} from '../shared/time.js';
import { WorkVisualThemeSchema } from './work.js';
import { TemplateIdSchema } from '../templates/scene-template-meta.js';

/** 新建或同步课节时可继承的成片风格；音乐与片头片尾以课程内相对路径引用。 */
export const CourseStyleTemplateSchema = z.strictObject({
  /** 旧课程只有实际主题，不反推风格包标识。 */
  styleKitId: TemplateIdSchema.optional(),
  visualTheme: WorkVisualThemeSchema,
  aspectRatio: AspectRatioSchema,
  fps: RationalFpsSchema,
  voicePluginId: IdSchema.optional(),
  voiceId: z.string().optional(),
  /** 配音速度倍率，由选用的语音插件解释。 */
  speakingRate: z.number().optional(),
  bgmAssetRelativePath: CourseRelativePathSchema.optional(),
  introTemplatePath: CourseRelativePathSchema.optional(),
  outroTemplatePath: CourseRelativePathSchema.optional(),
});
/** 课程统一登记的代码仓、数据文件或素材目录；登记本身不授予访问权限。 */
export const CourseSharedSourceSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['code_repo', 'data_file', 'asset_dir']),
  path: IdSchema,
  label: IdSchema,
  sha256: Sha256Schema.optional(),
  updatedAt: z.iso.datetime().optional(),
});
/** 课节引用独立的单集作品目录，列表按从零开始的顺序值展示。 */
export const CourseEpisodeRefSchema = z.strictObject({
  id: IdSchema,
  title: IdSchema,
  relativeDir: SafeRelativeDirSchema,
  order: z.int().nonnegative(),
  summary: z.string().optional(),
});
/** 课程清单 linetest-course.json。课节 ID 与目录名各自唯一，以便切换和定位。 */
export const CourseDocumentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  metadata: z.strictObject({
    id: IdSchema,
    title: IdSchema,
    description: z.string().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
  styleTemplate: CourseStyleTemplateSchema,
  sharedSources: z.array(CourseSharedSourceSchema).default([]),
  episodes: z
    .array(CourseEpisodeRefSchema)
    .refine(haveUniqueIds, '课节 ID 必须唯一')
    .refine(
      (episodes) =>
        new Set(episodes.map((episode) => episode.relativeDir)).size === episodes.length,
      '课节目录名必须唯一',
    ),
});
/** 一条跨课节出处命中，起止刻度使用该课节的绝对时间轴。 */
export const CourseProvenanceHitSchema = TickRangeSchema.safeExtend({
  episodeId: IdSchema,
  episodeTitle: IdSchema,
  relativeDir: SafeRelativeDirSchema,
  clipId: IdSchema,
  clipTitle: z.string(),
  provenanceId: IdSchema,
  source: ProvenanceSourceSchema,
  stale: z.boolean(),
  reason: z.string().optional(),
});
/** 课程总览的课节统计，时长单位为 Tick，目录缺失时仍保留登记项。 */
export const CourseEpisodeStatusSchema = z.strictObject({
  episodeId: IdSchema,
  title: IdSchema,
  relativeDir: SafeRelativeDirSchema,
  order: z.int().nonnegative(),
  durationTicks: TickSchema.nonnegative(),
  clipCount: z.int().nonnegative(),
  needsReviewCount: z.int().nonnegative(),
  unconfirmedLicenseCount: z.int().nonnegative(),
  exists: z.boolean(),
  updatedAt: z.iso.datetime().optional(),
});
/** 课程的深只读快照，尚未打开课节时 activeEpisodeId 为 null。 */
export const CourseSnapshotSchema = z
  .strictObject({
    courseDirectory: IdSchema,
    course: CourseDocumentSchema,
    activeEpisodeId: IdSchema.nullable(),
    episodes: z.array(CourseEpisodeStatusSchema),
    staleHits: z.array(CourseProvenanceHitSchema).default([]),
    lastScannedAt: z.iso.datetime().optional(),
  })
  .transform(freezeTree);

/** 已校验的课程成片风格模板。 */
export type CourseStyleTemplate = z.infer<typeof CourseStyleTemplateSchema>;
/** 一条课程共享来源登记。 */
export type CourseSharedSource = z.infer<typeof CourseSharedSourceSchema>;
/** 指向独立作品目录的课节登记项。 */
export type CourseEpisodeRef = z.infer<typeof CourseEpisodeRefSchema>;
/** 已补齐默认值的课程清单。 */
export type CourseDocument = z.infer<typeof CourseDocumentSchema>;
/** 含课节身份和片段时间范围的跨集出处命中。 */
export type CourseProvenanceHit = z.infer<typeof CourseProvenanceHitSchema>;
/** 课程总览中单集的存在状态与汇总统计。 */
export type CourseEpisodeStatus = z.infer<typeof CourseEpisodeStatusSchema>;
/** 可交给前端展示的深只读课程快照。 */
export type CourseSnapshot = z.infer<typeof CourseSnapshotSchema>;
