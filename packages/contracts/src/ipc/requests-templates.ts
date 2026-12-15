import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';
import { TickSchema } from '../shared/time.js';
import { TemplateIdSchema } from '../templates/scene-template-meta.js';

/** 渲染层只提交模板标识和编辑意图，不接收路径、源码或任意领域命令。 */
export const TEMPLATE_REQUESTS = [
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
    startTick: TickSchema.nonnegative().optional(),
    props: z.record(z.string(), z.json()).optional(),
  }),
  z.strictObject({ type: z.literal('refresh_template_catalog') }),
] as const;
