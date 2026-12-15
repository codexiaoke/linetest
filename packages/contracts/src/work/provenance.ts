import { z } from 'zod';
import { IdSchema, Sha256Schema, WorkAssetPathSchema } from '../shared/fields.js';

/** 授权是创作者维护的显式状态，未确认的素材可供预览并在导出前提示。 */
export const LicenseStatusSchema = z.enum(['unconfirmed', 'owned', 'licensed', 'restricted']);
/** 片段与跨课节索引共用出处定位结构，文件路径本身不授予访问权限。 */
export const ProvenanceSourceSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('code'),
      file: IdSchema,
      startLine: z.int().positive(),
      endLine: z.int().positive(),
    })
    .refine((lines) => lines.startLine <= lines.endLine, '源码行号范围倒置'),
  z.strictObject({
    kind: z.literal('data'),
    file: IdSchema,
    sheet: z.string().optional(),
    range: IdSchema,
  }),
  z.strictObject({ kind: z.literal('screenshot'), origin: IdSchema }),
  z.strictObject({ kind: z.literal('asset'), assetId: IdSchema, origin: z.string().optional() }),
]);
/** 来源描述是索引依据，记录文件名本身不授予智能体读取权限。 */
export const ProvenanceSpecSchema = z.strictObject({
  id: IdSchema,
  source: ProvenanceSourceSchema,
  licenseStatus: LicenseStatusSchema,
  licenseNote: z.string().optional(),
  /** 绑定时的源文件或片段指纹，扫描时据此标记受影响的片段。 */
  contentSha256: Sha256Schema.optional(),
});
/** 保存受源变更影响的出处和失去挂靠的动作，供创作者逐项核对。 */
export const ClipReviewFlagSchema = z.strictObject({
  status: z.enum(['ok', 'needs_review']),
  reason: z.string(),
  provenanceIds: z.array(IdSchema),
  markedAt: z.string(),
  unanchoredActionIds: z.array(IdSchema).optional(),
});
/** 素材按内容指纹去重；外部原件保留绝对路径，归档文件必须位于作品 assets/。 */
export const AssetRecordSchema = z.strictObject({
  id: IdSchema,
  sha256: Sha256Schema,
  // 已探测的真实媒体时长，老作品及探测降级时允许缺省。
  durationTicks: z.int().positive().optional(),
  kind: z.enum(['video', 'image', 'audio', 'font', 'image_sequence', 'model_3d']),
  location: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('archived'), path: WorkAssetPathSchema }),
    z.strictObject({
      kind: z.literal('external'),
      path: z
        .string()
        .min(1)
        .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/)
        .refine((path) => !path.includes('\0')),
    }),
  ]),
  licenseStatus: LicenseStatusSchema,
  sourceUrl: z.url().optional(),
  /** 宿主录音与派生音频的来源随登记保存，移出归档目录后也不参与跨作品共享。 */
  audioSource: z.enum(['recording', 'generated']).optional(),
});
/** 作品保留的出处记录。 */
export type ProvenanceSpec = z.infer<typeof ProvenanceSpecSchema>;
/** 片段和课程索引共用的出处定位类型。 */
export type ProvenanceSource = z.infer<typeof ProvenanceSourceSchema>;
/** 片段的源变更核对状态。 */
export type ClipReviewFlag = z.infer<typeof ClipReviewFlagSchema>;
/** 原始素材的稳定标识、位置与授权状态。 */
export type AssetRecord = z.infer<typeof AssetRecordSchema>;

/** 由创作者维护的素材授权状态。 */
export type LicenseStatus = z.infer<typeof LicenseStatusSchema>;

/** 旧版口播及配音的 ID 可能是随机数。只从登记 ID 或作品归档路径推断，不按外部文件名猜测。 */
export function privateAudioSource(asset: AssetRecord): AssetRecord['audioSource'] {
  if (asset.audioSource || asset.kind !== 'audio') return asset.audioSource;
  const path = asset.location.kind === 'archived' ? asset.location.path : '';
  if (asset.id.startsWith('voice-rec-') || path.startsWith('assets/voice-rec-')) return 'recording';
  if (
    /^(tts|bgm|sfx|voice-ext|voice-extract|audio-package)-/.test(asset.id) ||
    /^assets\/(tts|bgm|sfx|voice-extract)-/.test(path)
  )
    return 'generated';
}

/** 旧作品只按登记来源与宿主的归档规则识别，外部同名文件仍由创作者标注。 */
export function isHostAsset(asset: AssetRecord): boolean {
  return (
    (asset.kind === 'audio' && !!privateAudioSource(asset)) ||
    (asset.kind === 'video' &&
      asset.location.kind === 'archived' &&
      /^assets\/captures\/cap-[a-f0-9]{16}\.mp4$/.test(asset.location.path))
  );
}

/** 预检与无桥接时的界面共用提醒。已标为受限的素材不能混进可忽略的来源提示。 */
export function assetLicenseWarnings(assets: readonly AssetRecord[]) {
  const unmarked: string[] = [],
    restricted: string[] = [];
  for (const asset of assets) {
    if (isHostAsset(asset)) continue;
    const name = asset.location.path.split(/[\\/]/).at(-1) || '未命名素材';
    if (asset.licenseStatus === 'unconfirmed') unmarked.push(name);
    if (asset.licenseStatus === 'restricted') restricted.push(name);
  }
  const warnings = [];
  if (unmarked.length)
    warnings.push({
      message: '有 ' + unmarked.length + ' 个素材还没标注来源（自己拍的可以忽略），不影响导出',
      fileNames: unmarked,
    });
  if (restricted.length)
    warnings.push({
      message: '有 ' + restricted.length + ' 个素材的使用受限，发布前请确认授权范围',
      fileNames: restricted,
    });
  return warnings;
}
