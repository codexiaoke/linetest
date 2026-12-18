import { z } from 'zod';
import {
  GUIDE_PREVIEW_LIMIT,
  LibraryGuideSchema,
  isMp4Header,
} from '../templates/creative-guide.js';
import { IdSchema } from '../shared/fields.js';
import { TickSchema } from '../shared/time.js';
import {
  ComponentTemplateMetaSchema,
  TemplateGenreSchema,
  TemplateIdSchema,
  TemplateKindSchema,
  TemplatePropFieldSchema,
} from '../templates/template-system.js';

const personalTemplate = {
  id: TemplateIdSchema.optional(),
  name: z.string().trim().min(1).max(40),
  tagline: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(240),
  tags: z.array(z.string().trim().min(1).max(24)).max(12).optional(),
};

/** 渲染层只提交模板标识和编辑意图，不接收路径、源码或任意领域命令。 */
export const TEMPLATE_REQUESTS = [
  z.strictObject({
    type: z.literal('save_creative_guide'),
    guide: LibraryGuideSchema.omit({ previewRevision: true, builtin: true }),
    // 省略保留已有预览，null 显式移除，只有选择新文件时才传字节。
    preview: z
      .instanceof(Uint8Array)
      .refine(
        (bytes) => bytes.byteLength <= GUIDE_PREVIEW_LIMIT && isMp4Header(bytes),
        '请选择 32 MB 以内的 MP4 预览',
      )
      .nullish(),
    create: z.boolean(),
  }),
  z.strictObject({ type: z.literal('delete_creative_guide'), id: TemplateIdSchema }),
  z.strictObject({ type: z.literal('set_creative_guide'), id: TemplateIdSchema.nullable() }),
  z.strictObject({
    type: z.literal('apply_style_kit'),
    styleKitId: TemplateIdSchema,
    applyTransitions: z.boolean().optional(),
    applyAudioMix: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('insert_component_template'),
    templateId: TemplateIdSchema,
    trackId: IdSchema.optional(),
    /** 为 true 时在轨道区顶部新建独立叠加轨，供左栏拖拽到新建轨道使用。 */
    newTrack: z.boolean().optional(),
    startTick: TickSchema.nonnegative().optional(),
    /** 投放素材容器时显式绑定的下层媒体片段 ID（按槽位顺序）。 */
    mediaClipIds: z.array(IdSchema).min(1).max(2).optional(),
    props: z.record(z.string(), z.json()).optional(),
  }),
  z.strictObject({
    type: z.literal('refresh_template_catalog'),
    guidesOnly: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('save_clip_as_component_template'),
    ...personalTemplate,
    clipId: IdSchema,
    takeId: IdSchema.optional(),
    category: ComponentTemplateMetaSchema.shape.category.optional(),
    genres: z.array(TemplateGenreSchema).min(1).max(6).optional(),
    propsFields: z.array(TemplatePropFieldSchema).max(24).optional(),
  }),
  z.strictObject({
    type: z.literal('save_work_as_style_kit'),
    ...personalTemplate,
    genre: TemplateGenreSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('delete_user_template'),
    kind: TemplateKindSchema,
    id: TemplateIdSchema,
  }),
  // 文件选择仅由宿主的原生对话框完成，窄桥只传选中的目录项。
  z
    .strictObject({
      type: z.literal('export_template_pack'),
      name: z.string().trim().min(1).max(60),
      version: ComponentTemplateMetaSchema.shape.version.optional(),
      author: z.string().trim().min(1).max(60).optional(),
      description: z.string().trim().max(240).optional(),
      componentIds: z.array(TemplateIdSchema).max(64).default([]),
      styleKitIds: z.array(TemplateIdSchema).max(32).default([]),
    })
    .refine(
      ({ componentIds, styleKitIds }) => componentIds.length + styleKitIds.length > 0,
      '请至少选择一项个人模板',
    ),
  z.strictObject({ type: z.literal('import_template_pack') }),
] as const;
