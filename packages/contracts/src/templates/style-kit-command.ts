import { z } from 'zod';
import { WorkAudioMixConfigSchema, WorkVisualThemeSchema } from '../work/work.js';
import { StyleKitSchema, TemplateIdSchema } from './template-system.js';

/** 制卡时固化应用值，目录变更不能改变待审卡或重放时的结果。 */
export const ApplyStyleKitCommandSchema = z.strictObject({
  type: z.literal('apply_style_kit'),
  styleKitId: TemplateIdSchema,
  styleKitName: z.string().trim().min(1).optional(),
  visualTheme: WorkVisualThemeSchema,
  audioMix: WorkAudioMixConfigSchema.optional(),
  preferredTransition: StyleKitSchema.shape.preferredTransition.optional(),
  /** 仅显式开启才跳过任一端定稿的转场，主题与闪避的定稿冲突始终拦截。 */
  skipLockedTransitions: z.boolean().optional(),
});
export type ApplyStyleKitCommand = z.infer<typeof ApplyStyleKitCommandSchema>;
