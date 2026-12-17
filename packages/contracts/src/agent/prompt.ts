import { z } from 'zod';
import { IdSchema, NormalizedRectSchema } from '../shared/fields.js';
import {
  AspectRatioSchema,
  FrameIndexSchema,
  TickRangeSchema,
  TICKS_PER_SECOND,
} from '../shared/time.js';
import { TemplateIdSchema, TemplateKindSchema } from '../templates/template-system.js';

/** 帧图像内容块直接传输 Base64 数据（PNG 或 JPEG），不接受任意本地文件路径。 */
export const FrameImageSchema = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg']),
  data: z.base64().min(1),
});
/** 点选元素、圈选局部或拖选时间后，结构上下文与当前截图可一起进入 ACP prompt。 */
export const CanvasSelectionContextSchema = z
  .strictObject({
    frameIndex: FrameIndexSchema,
    aspectRatio: AspectRatioSchema,
    clipId: IdSchema.optional(),
    elementId: IdSchema.optional(),
    elementLabel: z.string().trim().min(1).max(60).optional(),
    region: NormalizedRectSchema.optional(),
    range: TickRangeSchema.optional(),
    image: FrameImageSchema.optional(),
  })
  .refine((s) => s.elementId === undefined || s.clipId !== undefined, '选中元素必须关联片段');
/** 单轮对话的引用上限，手动添加和时间轴选中项共用。 */
export const MAX_PROMPT_REFERENCES = 12;
export const MAX_PROMPT_ATTACHMENTS = 6;
export const MAX_PROMPT_SKILLS = 4;
/** 输入框随本轮消息发送的临时附件（视觉参考图或参考文稿），不污染正式素材库。 */
export const PromptAttachmentSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('image'),
    name: z.string().trim().min(1).max(160),
    mimeType: z.enum(['image/png', 'image/jpeg']),
    data: z.base64().min(1),
  }),
  z.strictObject({
    kind: z.literal('document'),
    name: z.string().trim().min(1).max(160),
    text: z.string().min(1).max(40_000),
    bytes: z.int().nonnegative().optional(),
  }),
]);
export type PromptAttachment = z.infer<typeof PromptAttachmentSchema>;

/** 历史消息里展示的轻量附件与技能标记，不把整份文档或大图落进聊天日志。 */
export const ChatAttachmentTagSchema = z.strictObject({
  kind: z.enum(['image', 'document']),
  name: z.string().trim().min(1).max(160),
  bytes: z.int().nonnegative().optional(),
});
export type ChatAttachmentTag = z.infer<typeof ChatAttachmentTagSchema>;

export const ChatSkillTagSchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1).max(80),
});
export type ChatSkillTag = z.infer<typeof ChatSkillTagSchema>;

const reference = z.strictObject({ label: z.string().optional() });
const referenceId = IdSchema.regex(/^[^\r\n\u2028\u2029]+$/u);
/** 只按作品内标识寻址，镜头和转写序号从零开始。发送端可省略标签，宿主始终重新解析。 */
export const PromptReferenceSchema = z.discriminatedUnion('kind', [
  reference.extend({ kind: z.literal('asset'), assetId: referenceId }),
  reference.extend({
    kind: z.literal('shot'),
    assetId: referenceId,
    shotIndex: z.int().nonnegative(),
  }),
  reference.extend({
    kind: z.literal('transcript'),
    assetId: referenceId,
    segmentIndex: z.int().nonnegative(),
  }),
  reference.extend({ kind: z.literal('clip'), clipId: referenceId }),
  reference.extend({ kind: z.literal('range'), range: TickRangeSchema }),
  reference.extend({ kind: z.literal('annotation'), annotationId: referenceId }),
  reference.extend({
    kind: z.literal('template'),
    templateKind: TemplateKindSchema,
    templateId: TemplateIdSchema,
  }),
]);
/** 输入草稿与消息记录共用的结构化引用。 */
export type PromptReference = z.infer<typeof PromptReferenceSchema>;
/** 引用身份与显示名无关，同一素材的不同句段、镜头可同时引用。 */
export function promptReferenceKey(ref: PromptReference): string {
  switch (ref.kind) {
    case 'asset':
      return 'asset:' + ref.assetId;
    case 'shot':
      return 'shot:' + ref.assetId + ':' + ref.shotIndex;
    case 'transcript':
      return 'transcript:' + ref.assetId + ':' + ref.segmentIndex;
    case 'clip':
      return 'clip:' + ref.clipId;
    case 'annotation':
      return 'annotation:' + ref.annotationId;
    case 'range':
      return 'range:' + ref.range.startTick + ':' + ref.range.endTick;
    case 'template':
      return 'template:' + ref.templateKind + ':' + ref.templateId;
  }
}
/** 草稿和历史气泡共用显示规则。传入素材文件名、片段标题、原句或批注正文，按 Unicode 码点截字。 */
export function promptReferenceLabel(ref: PromptReference, text: string): string {
  const line = text.replace(/[\r\n\u2028\u2029]+/gu, ' ');
  switch (ref.kind) {
    case 'shot':
      return line + ' · 镜头 ' + (ref.shotIndex + 1);
    case 'transcript': {
      const chars = Array.from(line);
      return '“' + chars.slice(0, 20).join('') + (chars.length > 20 ? '…' : '') + '”';
    }
    case 'annotation':
      return '批注：' + Array.from(line).slice(0, 20).join('');
    case 'range':
      return (
        (ref.range.startTick / TICKS_PER_SECOND).toFixed(1) +
        '–' +
        (ref.range.endTick / TICKS_PER_SECOND).toFixed(1) +
        ' 秒'
      );
    case 'clip':
      return line || '未命名片段';
    case 'asset':
      return line;
    case 'template': {
      const prefix =
        ref.templateKind === 'style_kit'
          ? '风格：'
          : ref.templateKind === 'blueprint'
            ? '配方：'
            : '模板：';
      return prefix + (line || ref.templateId);
    }
  }
}

/** 发送给主进程的多模态选区。 */
export type CanvasSelectionContext = z.infer<typeof CanvasSelectionContextSchema>;

/** 随选区发送或由离屏抽帧返回的 PNG 图像。 */
export type FrameImage = z.infer<typeof FrameImageSchema>;

/** 对话内一卡多选表单的单条问题字段（用于一轮收齐风格、画幅、精剪强度等偏好）。 */
export const UserRequestFormFieldSchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1).max(32),
  options: z.array(z.string().trim().min(1).max(40)).min(2).max(6),
  multi: z.boolean().optional(),
});
export type UserRequestFormField = z.infer<typeof UserRequestFormFieldSchema>;

/** 导演工具和持久化请求卡共用的字段。云端同意逐项回传引用，不能超过单轮引用上限。 */
export const UserRequestFields = {
  reason: z.string().trim().min(1).max(200),
  accept: z.array(z.enum(['video', 'audio', 'image'])).min(1),
  assetIds: z
    .array(referenceId)
    .min(1)
    .max(MAX_PROMPT_REFERENCES)
    .refine((ids) => new Set(ids).size === ids.length, '请勿重复指定同一素材'),
  script: z.string().max(2000).optional(),
  fields: z
    .array(UserRequestFormFieldSchema)
    .min(1)
    .max(4)
    .refine((list) => new Set(list.map((f) => f.id)).size === list.length, '表单字段 ID 不能重复'),
};
