import { z } from 'zod';
import { UserRequestFields } from '../acp.js';
import { PronunciationRuleSchema } from '../../media/speech.js';
import { IdSchema } from '../../shared/fields.js';
import {
  AspectRatioSchema,
  RationalFpsSchema,
  TickRangeSchema,
  TickSchema,
} from '../../shared/time.js';
import { WorkVariableSchema } from '../../shared/variables-schema.js';
import { ModificationCardSchema } from '../../work/modification-card.js';
import {
  TrackKindSchema,
  WorkAnnotationSchema,
  WorkAudioMixConfigSchema,
  WorkDocumentSchema,
  WorkVisualThemeSchema,
} from '../../work/work.js';
import { AssetInventory, clipSeconds } from './inspection.js';
import { originalAudio } from './shared.js';

export const requestFromUserTool = {
  description:
    '右侧出请求卡：pick_files 选素材入库；transcribe_consent 同意云识别；record_voice 录口播；form 一次收齐多选偏好（可附选素材）。发出后结束本轮，用户完成后自动回执。',
  input: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('pick_files'),
      reason: UserRequestFields.reason,
      accept: UserRequestFields.accept.optional(),
      multiple: z.boolean().optional(),
    }),
    z.strictObject({
      kind: z.literal('transcribe_consent'),
      reason: UserRequestFields.reason,
      assetIds: UserRequestFields.assetIds,
    }),
    z.strictObject({
      kind: z.literal('record_voice'),
      reason: UserRequestFields.reason,
      script: UserRequestFields.script,
    }),
    z.strictObject({
      kind: z.literal('form'),
      reason: UserRequestFields.reason,
      fields: UserRequestFields.fields,
      accept: UserRequestFields.accept.optional(),
      multiple: z.boolean().optional(),
    }),
  ]),
  output: z.strictObject({ requestId: IdSchema, status: z.literal('pending') }),
};

export const getWorkOutlineTool = {
  description:
    '读取作品概况：画幅、帧率、成片主题、轨道与片段 ID、定稿锁、读音词典、待审卡数量和用户未处理的批注。includeAssets 为 true 时附上素材、配音配置与插件。开工前先调用。',
  input: z.strictObject({ includeAssets: z.boolean().optional() }),
  output: z
    .strictObject({
      workId: IdSchema,
      title: IdSchema,
      aspectRatio: AspectRatioSchema,
      fps: RationalFpsSchema,
      totalDurationTicks: TickSchema.nonnegative(),
      cuts: z
        .array(
          z.strictObject({
            id: IdSchema,
            title: IdSchema,
            segmentCount: z.int().positive(),
            totalDurationTicks: TickSchema.positive(),
            aspectRatio: AspectRatioSchema.optional(),
          }),
        )
        .default([]),
      visualTheme: WorkVisualThemeSchema,
      templateContext: WorkDocumentSchema.shape.templateContext,
      audioMix: WorkAudioMixConfigSchema.optional(),
      pronunciationDict: z.array(PronunciationRuleSchema).default([]),
      variables: z.array(WorkVariableSchema.extend({ clipIds: z.array(IdSchema) })).default([]),
      pendingCardCount: z.int().nonnegative().default(0),
      planCards: z
        .array(
          z.strictObject({
            shortId: IdSchema,
            plan: ModificationCardSchema.shape.plan.unwrap(),
            status: ModificationCardSchema.shape.status,
            reason: z.string().optional(),
          }),
        )
        .optional(),
      annotations: z
        .array(
          WorkAnnotationSchema.pick({
            id: true,
            atTick: true,
            durationTicks: true,
            clipId: true,
            text: true,
          }),
        )
        .max(50)
        .optional(),
      annotationsTruncated: z.literal(true).optional(),
      tracks: z.array(
        z.strictObject({
          id: IdSchema,
          kind: TrackKindSchema,
          title: z.string(),
          clips: z.array(
            z.strictObject({
              id: IdSchema,
              title: z.string(),
              range: TickRangeSchema,
              ...clipSeconds,
              locked: z.boolean(),
              kind: z.enum(['media', 'primitive_scene', 'custom_scene', 'narration']).optional(),
              activeTakeLabel: z.string().optional(),
              originalAudio,
              takeCount: z.int().nonnegative().optional(),
              preview: z.string().optional(),
            }),
          ),
        }),
      ),
    })
    .extend({ inventory: AssetInventory.output.optional() }),
};
