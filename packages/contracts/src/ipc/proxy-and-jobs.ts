import { z } from 'zod';
import { SafeHttpsUrlSchema } from '../agent/config.js';
import { IdSchema } from '../shared/fields.js';
import { FrameIndexSchema, TICKS_PER_SECOND, TickRangeSchema, TickSchema } from '../shared/time.js';
import { AssetRecordSchema } from '../work/provenance.js';

/** 命名的整片历史版本快照摘要，供界面查看与回退。 */
export const WorkSnapshotEntrySchema = z.strictObject({
  id: IdSchema,
  label: IdSchema,
  createdAt: z.iso.datetime(),
});
/** 单条历史作品快照摘要。 */
export type WorkSnapshotEntry = z.infer<typeof WorkSnapshotEntrySchema>;

/** 仅用于工作台视频预览的只读自定义媒体协议名，地址只允许携带登记素材 ID。 */
export const LINETEST_MEDIA_SCHEME = 'linetest-media' as const;

/** 仅接受作品登记 ID 和整数源帧，模型与缓存路径由宿主决定。 */
export const AssetMatteRequestSchema = z.strictObject({
  assetId: IdSchema,
  frameIndex: z.int().nonnegative(),
  matte: z.enum(['foreground', 'mask']),
  matteQuality: z.enum(['fast', 'hair']).optional(),
});
export type AssetMatteRequest = z.infer<typeof AssetMatteRequestSchema>;

/** 720p 视频预览代理的帧映射索引（v2）。 */
export const VideoProxyIndexSchema = z.strictObject({
  version: z.literal(2),
  sourceSha256: AssetRecordSchema.shape.sha256,
  proxySha256: AssetRecordSchema.shape.sha256.optional(),
  proxySizeBytes: z.int().positive(),
  sourceWidthPx: z.int().positive(),
  sourceHeightPx: z.int().positive(),
  ticksPerSecond: z.literal(TICKS_PER_SECOND),
  sourceVideoEndTick: TickSchema.positive().optional(),
  lastFrameDurationTicks: TickSchema.positive().optional(),
  sourceFrameTicks: z
    .array(z.int())
    .min(1)
    .refine(
      (ticks) => ticks.every((tick, index) => index === 0 || tick > (ticks[index - 1] ?? tick)),
      '代理帧映射刻度必须严格递增',
    ),
});
export type VideoProxyIndex = z.infer<typeof VideoProxyIndexSchema>;

/** 渲染进程在视频代理触发永久解码失败时向主进程上报复核的结构化载荷。 */
export const ProxyDecodeFailureReportSchema = z.strictObject({
  assetId: IdSchema,
  sourceSha256: AssetRecordSchema.shape.sha256,
});
export type ProxyDecodeFailureReport = z.infer<typeof ProxyDecodeFailureReportSchema>;

/** 单个视频素材在当前打开作品中的预览代理状态；仅携带轻量摘要，大帧表按需经只读桥读取。 */
export const VideoProxyStateSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('pending'),
    sourceSha256: AssetRecordSchema.shape.sha256,
  }),
  z.strictObject({
    status: z.literal('ready'),
    sourceSha256: AssetRecordSchema.shape.sha256,
    sourceWidthPx: z.int().positive(),
    sourceHeightPx: z.int().positive(),
    frameCount: z.int().positive(),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    sourceSha256: AssetRecordSchema.shape.sha256,
    reason: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal('failed'),
    sourceSha256: AssetRecordSchema.shape.sha256,
    reason: z.string().min(1),
  }),
]);
export type VideoProxyState = z.infer<typeof VideoProxyStateSchema>;

/** 后台任务按状态携带进度、结果或失败原因；导出任务保留对应作品快照身份。 */
export const JobRecordSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['ingest', 'prepare', 'generate', 'inspect_frames', 'export']),
  title: IdSchema,
  snapshotId: IdSchema.optional(),
  state: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('queued') }),
    z.strictObject({ status: z.literal('running'), progress: z.number().min(0).max(1) }),
    z.strictObject({ status: z.literal('completed'), outputPath: IdSchema.optional() }),
    z.strictObject({ status: z.literal('failed'), message: IdSchema }),
    z.strictObject({ status: z.literal('cancelled') }),
  ]),
});
export type JobRecord = z.infer<typeof JobRecordSchema>;

/** 主进程展开的绝对刻度与左闭右开帧区间；失去语义目标的引用保留给创作者复核。 */
export const ResolvedTimelineSchema = z.strictObject({
  clips: z.array(
    z
      .strictObject({
        clipId: IdSchema,
        trackId: IdSchema,
        range: TickRangeSchema,
        startFrame: FrameIndexSchema,
        endFrame: FrameIndexSchema,
      })
      .refine((clip) => clip.endFrame >= clip.startFrame, '结束帧早于开始帧'),
  ),
  unresolved: z.array(
    z.strictObject({ clipId: IdSchema, targetClipId: IdSchema, cueId: IdSchema }),
  ),
});
export type ResolvedTimeline = z.infer<typeof ResolvedTimelineSchema>;

/** 暴露给工作台设置页的插件非敏感状态摘要；严禁包含 apiKey 等凭据明文。 */
export const PluginStatusSummarySchema = z.strictObject({
  id: IdSchema,
  name: IdSchema,
  kind: z.enum(['media_source', 'generative_media', 'speech', 'scene_pack']),
  description: z.string(),
  enabled: z.boolean(),
  configured: z.boolean(),
  publicSettings: z.record(z.string(), z.string()).default({}),
  hasSecret: z.boolean().default(false),
  tools: z.array(IdSchema).default([]),
});
export type PluginStatusSummary = z.infer<typeof PluginStatusSummarySchema>;

/** 软件更新可来自 GitHub Releases 或用户配置的通用 HTTPS 更新源。 */
export const AppUpdateSourceSchema = z.enum(['github', 'generic']);
export type AppUpdateSource = z.infer<typeof AppUpdateSourceSchema>;

/** 软件更新检查各阶段的快照，下载和发布页地址仅在发现更新时提供。 */
export const AppUpdateStateSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('idle') }),
  z.strictObject({ status: z.literal('checking'), checkedAt: z.string().optional() }),
  z.strictObject({
    status: z.literal('up_to_date'),
    checkedAt: z.string(),
    source: AppUpdateSourceSchema,
    latestVersion: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal('available'),
    checkedAt: z.string(),
    source: AppUpdateSourceSchema,
    latestVersion: z.string().min(1),
    publishedAt: z.string().optional(),
    releaseNotes: z.string().optional(),
    downloadUrl: SafeHttpsUrlSchema,
    releasePageUrl: SafeHttpsUrlSchema.optional(),
    canAutoInstall: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('error'),
    checkedAt: z.string(),
    message: z.string().min(1),
  }),
]);
export type AppUpdateState = z.infer<typeof AppUpdateStateSchema>;

/** 输入框 `/` 菜单可用的导演技能摘要（内置题材、专项能力与用户自定义技能）。 */
export const DirectorSkillSummarySchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1),
  description: z.string().trim().min(1),
  category: z.enum(['genre', 'capability', 'custom']),
});
export type DirectorSkillSummary = z.infer<typeof DirectorSkillSummarySchema>;

/** 作品级授权素材目录摘要（不向渲染进程暴露宿主绝对路径）。 */
export const AuthorizedFolderSummarySchema = z.strictObject({
  id: IdSchema,
  name: z.string().trim().min(1),
  mediaCount: z.int().nonnegative(),
  docCount: z.int().nonnegative(),
  source: z.enum(['work', 'library']).default('work'),
});
export type AuthorizedFolderSummary = z.infer<typeof AuthorizedFolderSummarySchema>;

/** 输入框选文件/拖入文件或文件夹后的标准化接收结果。 */
export const ComposerIntakeResultSchema = z.strictObject({
  assets: z
    .array(
      z.strictObject({
        assetId: IdSchema,
        label: z.string().min(1),
        kind: z.enum(['video', 'image', 'audio']),
      }),
    )
    .default([]),
  documents: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        text: z.string().min(1),
        bytes: z.int().nonnegative(),
      }),
    )
    .default([]),
  folders: z.array(AuthorizedFolderSummarySchema).default([]),
  skipped: z.array(z.string()).default([]),
});
export type ComposerIntakeResult = z.infer<typeof ComposerIntakeResultSchema>;

/** 导演技能热加载的目录、覆盖主题、自定义技能与最近刷新结果。 */
export const DirectorSkillsStateSchema = z.strictObject({
  overridesDir: z.string(),
  overriddenTopics: z.array(z.string().min(1)).default([]),
  customSkills: z.array(z.string().min(1)).default([]),
  availableSkills: z.array(DirectorSkillSummarySchema).optional(),
  lastReloadedAt: z.string().min(1).nullable().default(null),
  errors: z.array(z.string()).default([]),
});
export type DirectorSkillsState = z.infer<typeof DirectorSkillsStateSchema>;
