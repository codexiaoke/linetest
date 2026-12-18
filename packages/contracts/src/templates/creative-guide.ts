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

/** 仅模板选择器使用的本地 JPEG 缩略图，禁止传入路径和外部地址。 */
export const LibraryGuideSchema = CreativeGuideSchema.extend({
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
