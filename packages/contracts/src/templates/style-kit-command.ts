import { z } from 'zod';
import { WorkAudioMixConfigSchema, WorkVisualThemeSchema } from '../work/work.js';
import { StyleKitSchema, TemplateIdSchema } from './template-system.js';

/** 制卡时固化应用值，目录变更不能改变待审卡或重放时的结果。 */
export const ApplyStyleKitCommandSchema = z.strictObject({
  type: z.literal('apply_style_kit'),
  styleKitId: TemplateIdSchema,
  styleKitName: z.string().trim().min(1).optional(),
  /** 可选同步写入成片配方来源，用于分镜粗剪或一键套用配方时保持上下文一致。 */
  blueprintId: TemplateIdSchema.optional(),
  visualTheme: WorkVisualThemeSchema,
  audioMix: WorkAudioMixConfigSchema.optional(),
  preferredTransition: StyleKitSchema.shape.preferredTransition.optional(),
  /** 多转场换肤时按序轮换的风格转场调色板，避免把精心设计的多种转场压扁为单一效果。 */
  transitionPalette: StyleKitSchema.shape.transitionPalette,
  /** 仅同步转场节奏时长而保留各切点已有转场种类（硬切 cut 保持零时长）。 */
  preserveTransitionKinds: z.boolean().optional(),
  /** 仅显式开启才跳过任一端定稿的转场，主题与闪避的定稿冲突始终拦截。 */
  skipLockedTransitions: z.boolean().optional(),
});
export type ApplyStyleKitCommand = z.infer<typeof ApplyStyleKitCommandSchema>;
