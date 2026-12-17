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
  TemplateTrackPreferenceSchema,
} from '../../templates/template-system.js';
import { CustomSceneRuntimeSchema } from '../../work/payload.js';
import { proposalOptions, proposedCard } from './shared.js';

// 搜索只给选择所需的摘要，避免把每套画件的参数表与默认值都带进上下文。
const summary = z.strictObject({
  kind: TemplateKindSchema,
  id: TemplateIdSchema,
  name: IdSchema,
  tagline: IdSchema,
  source: TemplateSourceSchema,
  userPriority: z.boolean(),
  category: ComponentTemplateMetaSchema.shape.category.optional(),
  runtime: CustomSceneRuntimeSchema.optional(),
  trackPreference: TemplateTrackPreferenceSchema.optional(),
  genres: z.array(TemplateGenreSchema).optional(),
  tags: z.array(z.string().min(1)).optional(),
  supportedAspectRatios: z.array(AspectRatioSchema).optional(),
});

/** 模板域内部复用的契约，导演经 inspect_work 检索，经 edit_timeline 应用风格。 */
export const TemplateToolSchemas = {
  search_templates: {
    description: '检索画件、风格包与配方，按返回的 kind 和 id 查看。',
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
    description: '按检索结果查看模板详情（kind 可省略自动识别），禁止传旧粗剪 packId。',
    input: z.strictObject({
      kind: TemplateKindSchema.optional(),
      id: TemplateIdSchema,
    }),
    output: z.union([ComponentTemplateMetaSchema, StyleKitSchema, DirectorBlueprintSchema]),
  },
  apply_style_kit: {
    description: '提交整片换肤修改卡，可同时调整已有转场与人声闪避。',
    input: z.strictObject({
      styleKitId: TemplateIdSchema,
      blueprintId: TemplateIdSchema.optional(),
      summary: IdSchema.optional(),
      applyTransitions: z.boolean().optional(),
      preserveTransitionKinds: z.boolean().optional(),
      applyAudioMix: z.boolean().optional(),
      ...proposalOptions,
    }),
    output: proposedCard,
  },
} as const;
