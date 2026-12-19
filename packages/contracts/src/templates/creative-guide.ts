import { z } from 'zod';
import { TemplateIdSchema } from './scene-template-meta.js';
import { AspectRatioSchema } from '../shared/time.js';

/** 作品只存标识，模板库选用时由宿主核对随包画件和风格。模板文件不能携带可执行源码、资产路径或工具授权。 */
const designSchema = z.strictObject({
  componentId: TemplateIdSchema,
  styleKitId: TemplateIdSchema,
  aspectRatio: AspectRatioSchema,
});

/** 作品保存选用时的完整指导和可选设计引用，实际画件经修改卡确认后独立落盘。 */
export const CreativeGuideSchema = z.strictObject({
  id: TemplateIdSchema,
  design: designSchema.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\r\n\0]+$/u),
  description: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[^\r\n\0]+$/u),
  body: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .regex(/^[^\0]+$/u),
});
export type CreativeGuide = z.infer<typeof CreativeGuideSchema>;

/** 只在保存时通过 IPC 传送短片。模板列表仅带版本号，播放时按需流式读取。 */
export const GUIDE_PREVIEW_LIMIT = 32 * 1024 * 1024;

export function isMp4Header(bytes: Uint8Array) {
  return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp';
}

/** 分类仅用于浏览本机模板库，顺序对应选择器，改分类不改变作品中的创作指导。 */
export const GuideCategorySchema = z.enum([
  '技术科普',
  '知识讲解',
  '产品展示',
  '旅行人文',
  '影音娱乐',
  '活动宣传',
]);

/** 封面和预览只属于本机模板库，不接受磁盘路径和外部地址。 */
export const LibraryGuideSchema = CreativeGuideSchema.extend({
  // 只读来源由宿主扫描目录时确定，不随作品或保存请求传入。
  builtin: z.literal(true).optional(),
  category: GuideCategorySchema.optional(),
  previewRevision: z.number().int().nonnegative().optional(),
  cover: z
    .string()
    .max(65536)
    .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/u)
    .optional(),
});
export type LibraryGuide = z.infer<typeof LibraryGuideSchema>;

/** 只比较实际交给导演的内容，修改封面不使作品副本过期。 */
export function sameCreativeGuide(a: CreativeGuide, b: CreativeGuide) {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.description === b.description &&
    a.body === b.body &&
    a.design?.componentId === b.design?.componentId &&
    a.design?.styleKitId === b.design?.styleKitId &&
    a.design?.aspectRatio === b.design?.aspectRatio
  );
}
