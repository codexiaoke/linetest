import { z } from 'zod';
import { IdSchema } from '../../shared/fields.js';
import { AspectRatioSchema } from '../../shared/time.js';
import {
  ComponentTemplateMetaSchema,
  DirectorBlueprintSchema,
  StyleKitSchema,
  TemplateGenreSchema,
  TemplateIdSchema,
  TemplateKindSchema,
  TemplateSourceSchema,
} from '../../templates/template-system.js';
import { proposalOptions, proposedCard } from './shared.js';

// 搜索只给选择所需的摘要，避免把每套画件的参数表与默认值都带进上下文。
const summary = z.strictObject({
  kind: TemplateKindSchema,
  id: TemplateIdSchema,
  name: IdSchema,
  tagline: IdSchema,
  source: TemplateSourceSchema,
  userPriority: z.boolean(),
  genres: z.array(TemplateGenreSchema).optional(),
  tags: z.array(z.string().min(1)).optional(),
  supportedAspectRatios: z.array(AspectRatioSchema).optional(),
});

/** 仅供接入方复用契约，待宿主有真实处理器再注册到会话。 */
export const TemplateToolSchemas = {
  search_templates: {
    description: '按关键词、层级、题材、画幅和来源检索模板，返回来源及用户优先标记。',
    input: z.strictObject({
      query: z.string().optional(),
      kind: TemplateKindSchema.optional(),
      genre: TemplateGenreSchema.optional(),
      aspectRatio: AspectRatioSchema.optional(),
      source: TemplateSourceSchema.optional(),
      limit: z.int().min(1).max(12).default(5),
    }),
    output: z.strictObject({ items: z.array(summary).max(12), total: z.int().nonnegative() }),
  },
  inspect_template: {
    description: '按层级与标识查看画件参数、风格包配置或成片配方的完整元数据。',
    input: z.strictObject({ kind: TemplateKindSchema, id: TemplateIdSchema }),
    output: z.union([ComponentTemplateMetaSchema, StyleKitSchema, DirectorBlueprintSchema]),
  },
  apply_style_kit: {
    description: '提交整片换肤修改卡，可同时调整已有转场与人声闪避。',
    input: z.strictObject({
      styleKitId: TemplateIdSchema,
      summary: IdSchema.optional(),
      applyTransitions: z.boolean().optional(),
      applyAudioMix: z.boolean().optional(),
      ...proposalOptions,
    }),
    output: proposedCard,
  },
} as const;
