import { z } from 'zod';
import { FrameImageSchema } from '../acp.js';
import {
  IdSchema,
  NormalizedRectSchema,
  PublishedScenePathSchema,
  StagingScenePathSchema,
  WorkAssetPathSchema,
} from '../../shared/fields.js';
import { TickSchema } from '../../shared/time.js';
import {
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type SceneTemplateId,
  type SfxPresetId,
} from '../../templates/director-packs.js';
import { COMPOSITION_ISSUES } from '../../work/composition.js';
import { ModificationCardSchema, PlanTitleSchema } from '../../work/modification-card.js';

export { SceneTemplateIdSchema, SfxPresetIdSchema, type SceneTemplateId, type SfxPresetId };

export const sourceJpeg = FrameImageSchema.extend({ mimeType: z.literal('image/jpeg') });

/** 导出前预检返回的单条阻塞错误或提醒项。 */
export const ExportPreflightIssueSchema = z.strictObject({
  severity: z.enum(['error', 'warning']),
  category: z.enum([
    'missing_asset',
    'unconfirmed_license',
    'layout',
    'custom_scene',
    'outdated_template',
  ]),
  message: z.string(),
  /** 同类授权提醒只给出可展开的文件名，禁止携带目录。 */
  fileNames: z.array(z.string().regex(/^[^/\\]+$/)).optional(),
  targetId: IdSchema.optional(),
});

/** 导出前统一检查结果；存在 error 时阻止直接提交，warning 仅作显式提醒。 */
export const ExportPreflightSchema = z.strictObject({
  ok: z.boolean(),
  issues: z.array(ExportPreflightIssueSchema),
});

/** 导出前预检条目类型。 */
export type ExportPreflightIssue = z.infer<typeof ExportPreflightIssueSchema>;
/** 导出前统一预检结果。 */
export type ExportPreflight = z.infer<typeof ExportPreflightSchema>;

/** 可选参数：以本次新卡取代当前会话中一张仍待审的旧卡（支持完整 cardId 或 8 位短 ID）。 */
export const proposalOptions = {
  plan: PlanTitleSchema.optional(),
  supersedesCardId: IdSchema.optional().describe('仅取代待审卡，已接受勿传'),
};

export const takeProposal = {
  summary: IdSchema,
  clipId: IdSchema,
  takeId: IdSchema,
  label: IdSchema,
  ...proposalOptions,
};

/** 抽帧得到的具体排版问题，供运行时和宿主共用。 */
export const LayoutIssueSchema = z.strictObject({
  kind: z.enum([
    'text_truncated',
    'text_overflow',
    'overlap',
    'outside_safe_area',
    'font_too_small',
    ...COMPOSITION_ISSUES,
  ]),
  elementIds: z.array(IdSchema),
  message: IdSchema,
  region: NormalizedRectSchema.optional(),
});

// 只公开最终位置和提示，检测框、缓存路径不进入导演回执。
export const overlayPlacementsResult = z
  .array(
    z.strictObject({
      clipId: IdSchema,
      placement: IdSchema,
      mode: z.enum(['auto', 'explicit', 'default']),
      warnings: z.array(z.string()),
    }),
  )
  .optional();

export const proposedCard = z.strictObject({
  card: ModificationCardSchema.refine(
    (card) =>
      card.status === 'pending' || card.status === 'blocked_by_lock' || card.status === 'accepted',
    '工具只能产生待审、受锁阻挡或按创作者权限档位自动接受的卡',
  ),
});

/** 面向智能体的素材源或图片生成插件公开状态摘要（严禁包含任何密钥或私密参数）。 */
export const MediaPluginPublicSummarySchema = z.strictObject({
  id: IdSchema,
  name: z.string(),
  kind: z.enum(['media_source', 'generative_media']),
  enabled: z.boolean(),
  configured: z.boolean(),
  tools: z.array(z.string()).default([]),
});
export type MediaPluginPublicSummary = z.infer<typeof MediaPluginPublicSummarySchema>;

export const optionalMediaPlacement = {
  plan: PlanTitleSchema.optional(),
  summary: IdSchema.optional(),
  clipId: IdSchema.optional(),
  trackId: IdSchema.optional(),
  startTick: TickSchema.nonnegative().optional(),
  durationTicks: TickSchema.positive().optional(),
  clipTitle: z.string().trim().min(1).optional(),
  takeId: IdSchema.optional(),
  takeLabel: z.string().trim().min(1).optional(),
};

export const safeSceneFileName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]+\.tsx?$/, '文件名仅限安全字符与 .ts/.tsx 后缀')
  .refine(
    (fileName) => StagingScenePathSchema.safeParse(`scenes/.staging/${fileName}`).success,
    '暂存画面文件名不合法',
  );

// 源码工具只接受作品内的正式或暂存画面路径，宿主读取前仍须校验真实路径。
export const customSceneSourcePath = z.union([PublishedScenePathSchema, StagingScenePathSchema]);

export const originalAudio = z.enum(['on', 'off', 'none']).optional();
export const clickZoomReceipt = {
  autoZoomClicks: z.int().nonnegative().optional(),
  autoZoomSkipped: z.literal('existing_clip').optional(),
};
export const originalAudioWarnings = z
  .array(z.strictObject({ assetId: IdSchema, message: z.string() }))
  .optional();

// 导演输出与磁盘登记分开校验。外部原件仅允许单个文件名，不授予路径访问能力。
export const externalFilename = z.string().regex(/^[^\\/]+$/);
export const publicAssetPath = {
  path: z.union([WorkAssetPathSchema, externalFilename]),
  external: z.literal(true).optional(),
};
export const publicLocation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('archived'), path: WorkAssetPathSchema }),
  z.strictObject({
    kind: z.literal('external'),
    path: externalFilename,
    external: z.literal(true),
  }),
]);
