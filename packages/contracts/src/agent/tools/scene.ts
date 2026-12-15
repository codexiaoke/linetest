import { z } from 'zod';
import { IdSchema, StagingScenePathSchema } from '../../shared/fields.js';
import { TickSchema } from '../../shared/time.js';
import { hasVariableReference } from '../../shared/variables-schema.js';
import { SceneTemplateIdSchema, type SceneTemplateId } from '../../templates/director-packs.js';
import { ContainerTemplateSchemas } from '../../templates/overlay-templates.js';
import {
  isPrincipleTemplateId,
  validatePrincipleTemplateProps,
} from '../../templates/principle-templates.js';
import { isContainerTemplateId } from '../../templates/scene-template-meta.js';
import { AnchorSpecSchema, PrimitiveSceneSchema } from '../../work/scene.js';
import {
  customSceneSourcePath,
  overlayPlacementsResult,
  proposalOptions,
  proposedCard,
  takeProposal,
} from './shared.js';

interface TemplateTargetFields {
  clipId?: string | undefined;
  startTick?: number | undefined;
  anchor?: unknown;
  media?: readonly { clipId: string }[] | undefined;
  trackId?: string | undefined;
  clipTitle?: string | undefined;
  durationTicks?: number | undefined;
  templateId: SceneTemplateId;
  props?: Record<string, unknown> | undefined;
}

function validateTemplateTarget(value: TemplateTargetFields, ctx: z.RefinementCtx): void {
  const hasClipId = value.clipId !== undefined;
  if (!hasClipId && value.startTick === undefined && !value.anchor && !value.media) {
    ctx.addIssue({
      code: 'custom',
      path: ['startTick'],
      message:
        '缺少投放目标：插入新片段请传 startTick 或 anchor（可选 trackId），原位替换已有片段请传 clipId',
    });
  }
  if (!hasClipId) return;
  const insertOnlyKeys = ['anchor', 'startTick', 'trackId', 'clipTitle', 'durationTicks'] as const;
  const conflicting = insertOnlyKeys.filter((key) => value[key] !== undefined);
  const first = conflicting[0];
  if (first !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: [first],
      message: `原位替换已指定 clipId，不能同时传入 ${conflicting.join(' / ')}；原位替换会保持片段原有轨道、标题与时间范围，请去掉 ${conflicting.join(' / ')} 后重试`,
    });
  }
}

function validateContainerTemplateInput(
  templateId: keyof typeof ContainerTemplateSchemas,
  props: Record<string, unknown> | undefined,
  media: readonly { clipId: string }[] | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!hasVariableReference(props)) {
    const parsed = ContainerTemplateSchemas[templateId].safeParse(props ?? {}, {
      error: z.locales.zhCN().localeError,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: 'custom', path: ['props', ...issue.path], message: issue.message });
      }
    }
  }
  if (!media) return;
  const count =
    templateId === 'overlay_split_screen' || templateId === 'overlay_picture_in_picture' ? 2 : 1;
  if (media.length !== count || new Set(media.map((slot) => slot.clipId)).size !== count) {
    ctx.addIssue({
      code: 'custom',
      path: ['media'],
      message: '该容器需要 ' + count + ' 个独立素材片段',
    });
  }
}

function validateTemplatePropsInput(value: TemplateTargetFields, ctx: z.RefinementCtx): void {
  const { templateId, media } = value;
  if (isContainerTemplateId(templateId)) {
    validateContainerTemplateInput(templateId, value.props, media, ctx);
    return;
  }
  if (media) {
    ctx.addIssue({ code: 'custom', path: ['media'], message: '只有素材容器模板支持 media' });
  }
  if (!isPrincipleTemplateId(templateId) || hasVariableReference(value.props)) return;
  const checked = validatePrincipleTemplateProps(templateId, value.props);
  if (checked.ok) return;
  for (const issue of checked.issues) {
    ctx.addIssue({
      code: 'custom',
      path: ['props', ...issue.path],
      message: `原理模板 ${templateId} 参数校验失败：${issue.message}`,
    });
  }
}

/** 提交原语画面、套用模板或刷新模板。各分支共用宿主校验和结果契约。 */
export const SceneBranches = {
  primitive: {
    input: z.strictObject({
      ...takeProposal,
      scene: PrimitiveSceneSchema.describe(
        '{ kind: "primitive_scene", objects, actions }，见 packaging 技能 primitives.md',
      ),
    }),
    output: proposedCard,
  },
  template: {
    input: z
      .strictObject({
        summary: IdSchema,
        templateId: SceneTemplateIdSchema,
        media: z
          .array(z.strictObject({ clipId: IdSchema }))
          .min(1)
          .max(2)
          .optional(),
        clipId: IdSchema.optional(),
        anchor: AnchorSpecSchema.optional().describe(
          '挂靠旁白词：{ targetClipId, cueId, offsetTicks }',
        ),
        startTick: TickSchema.nonnegative().optional(),
        trackId: IdSchema.optional(),
        clipTitle: z.string().trim().min(1).optional(),
        durationTicks: TickSchema.positive().optional(),
        takeId: IdSchema.optional(),
        takeLabel: z.string().trim().min(1).optional(),
        props: z
          .record(z.string(), z.json())
          .optional()
          .describe('模板参数，按 templateId 校验，见 packaging 技能 templates.md'),
        ...proposalOptions,
      })
      .superRefine((value, ctx) => {
        validateTemplateTarget(value, ctx);
        validateTemplatePropsInput(value, ctx);
      }),
    output: z.strictObject({
      stagingPath: StagingScenePathSchema,
      card: proposedCard.shape.card,
      placements: overlayPlacementsResult,
    }),
  },
  refresh_templates: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipIds: z.array(IdSchema).min(1).optional(),
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card.optional(),
      currentRuntimeVersion: z.int().positive(),
      refreshedClips: z.array(
        z.strictObject({
          clipId: IdSchema,
          clipTitle: z.string(),
          templateId: SceneTemplateIdSchema,
          fromVersion: z.int().positive().nullable(),
          toVersion: z.int().positive(),
          takeId: IdSchema,
          stagingPath: StagingScenePathSchema,
        }),
      ),
      skippedClips: z.array(
        z.strictObject({
          clipId: IdSchema,
          clipTitle: z.string(),
          templateId: SceneTemplateIdSchema.optional(),
          reason: z.enum([
            'up_to_date',
            'locked',
            'invalid_props',
            'not_template',
            'missing_source',
          ]),
          message: z.string().min(1),
        }),
      ),
      unidentifiedClips: z.array(
        z.strictObject({
          clipId: IdSchema,
          clipTitle: z.string(),
          path: customSceneSourcePath,
          message: z.string().min(1),
        }),
      ),
      stagingScenePaths: z.array(StagingScenePathSchema),
      message: z.string().min(1),
    }),
  },
} as const;
