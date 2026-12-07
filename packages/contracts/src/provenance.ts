import { z } from 'zod';
import { IdSchema, WorkAssetPathSchema } from './fields.js';

/** 授权是创作者维护的显式状态，未确认的素材可供预览并在导出前提示。 */
export const LicenseStatusSchema = z.enum(['unconfirmed', 'owned', 'licensed', 'restricted']);
const source = z.discriminatedUnion('kind', [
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
  source,
  licenseStatus: LicenseStatusSchema,
  licenseNote: z.string().optional(),
});
/** 素材按内容指纹去重；外部原件保留绝对路径，归档文件必须位于作品 assets/。 */
export const AssetRecordSchema = z.strictObject({
  id: IdSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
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
});
/** 作品保留的出处记录。 */
export type ProvenanceSpec = z.infer<typeof ProvenanceSpecSchema>;
/** 原始素材的稳定标识、位置与授权状态。 */
export type AssetRecord = z.infer<typeof AssetRecordSchema>;

/** 由创作者维护的素材授权状态。 */
export type LicenseStatus = z.infer<typeof LicenseStatusSchema>;
