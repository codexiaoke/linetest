import { z } from 'zod';
import { IdSchema, StagingScenePathSchema } from '../../shared/fields.js';
import { hasVariableReference } from '../../shared/variables-schema.js';
import { ContainerTemplateSchemas } from '../../templates/overlay-templates.js';
import {
  isPrincipleTemplateId,
  validatePrincipleTemplateProps,
} from '../../templates/principle-templates.js';
import { isContainerTemplateId, TemplateIdSchema } from '../../templates/scene-template-meta.js';
import { CustomSceneRuntimeSchema } from '../../work/payload.js';
import {
  durationSec,
  InlineTransitionSpecSchema,
  nonblank,
  proposalOptions,
  proposedCard,
  safeSceneFileName,
  sec,
} from './shared.js';

const sceneInput = z.object({
  summary: nonblank.optional(),
  runtime: CustomSceneRuntimeSchema.default('html'),
  code: z.string().min(1).optional(),
  templateId: TemplateIdSchema.optional(),
  props: z.record(z.string(), z.json()).optional().describe('只有模板支持作品变量对象 {$var:"id"}'),
  clipId: IdSchema.optional(),
  track: nonblank.optional(),
  atSec: sec.optional(),
  durationSec: durationSec.optional(),
  title: nonblank.optional(),
  fileName: safeSceneFileName.optional(),
  takeId: IdSchema.optional(),
  label: nonblank.optional(),
  clickSound: z.boolean().default(true),
  transitionIn: InlineTransitionSpecSchema.optional(),
  ...proposalOptions,
});

function validateSceneProps(
  { templateId, props }: z.infer<typeof sceneInput>,
  ctx: z.RefinementCtx,
) {
  // 模板变量要到宿主绑定作品后才能校验类型。普通字符串中的花括号仍是字面量。
  if (hasVariableReference(props)) {
    if (!templateId)
      ctx.addIssue({
        code: 'custom',
        path: ['props'],
        message: '只有模板画面的 props 可以引用作品变量',
      });
    return;
  }
  if (!templateId) return;
  if (isContainerTemplateId(templateId)) {
    const parsed = ContainerTemplateSchemas[templateId].safeParse(props ?? {}, {
      error: z.locales.zhCN().localeError,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        ctx.addIssue({ code: 'custom', path: ['props', ...issue.path], message: issue.message });
    }
    return;
  }
  if (!isPrincipleTemplateId(templateId)) return;
  const checked = validatePrincipleTemplateProps(templateId, props);
  if (checked.ok) return;
  for (const issue of checked.issues) {
    ctx.addIssue({
      code: 'custom',
      path: ['props', ...issue.path],
      message: `原理模板 ${templateId} 参数校验失败：${issue.message}`,
    });
  }
}

/** 片段可在写入新候选时同时调整时间。缺省位置与时长由宿主按新建或更新分别解释。 */
export const writeSceneTool = {
  description:
    '传 code（导出 renderFrame(ctx) 的 JS/TS 模块：html 返回 {html,css}，svg 返回 SVG 串，canvas2d 用 ctx.ctx2d 绘帧，three 配 setup(env)）或传 templateId 套画件。clipId 更新片段，新建默认顺接 main 轨 4 秒。',
  input: sceneInput
    .refine(
      (v) => (v.code === undefined) !== (v.templateId === undefined),
      'code 与 templateId 必须二选一',
    )
    .superRefine(validateSceneProps),
  output: proposedCard.extend({
    clipId: IdSchema,
    trackId: IdSchema,
    startSec: sec,
    endSec: durationSec,
    stagingPath: StagingScenePathSchema,
    diagnostics: z.array(z.strictObject({ code: z.string(), message: z.string() })).optional(),
  }),
};
