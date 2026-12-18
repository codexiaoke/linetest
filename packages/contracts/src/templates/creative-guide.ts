import { z } from 'zod';
import { TemplateIdSchema } from './scene-template-meta.js';

/** 作品只保存选用时的文字，不依赖模板库路径或封面，也不注册全局导演技能。 */
export const CreativeGuideSchema = z.strictObject({
  id: TemplateIdSchema,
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

/** 封面和预览只属于本机模板库，不接受磁盘路径和外部地址。 */
export const LibraryGuideSchema = CreativeGuideSchema.extend({
  // 只读来源由宿主扫描目录时确定，不随作品或保存请求传入。
  builtin: z.literal(true).optional(),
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
  return a.id === b.id && a.name === b.name && a.description === b.description && a.body === b.body;
}
