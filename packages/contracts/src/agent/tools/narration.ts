import { z } from 'zod';
import { NarrationRetimeStrategySchema, SpeechProfileSchema } from '../../media/speech.js';
import { IdSchema } from '../../shared/fields.js';
import { TickRangeSchema, TickSchema } from '../../shared/time.js';
import { TemplateIdSchema } from '../../templates/scene-template-meta.js';
import { NarrationPayloadSchema } from '../../work/payload.js';
import { proposalOptions, proposedCard, takeProposal } from './shared.js';

/** 单句配音回执。 */
export const SingleNarration = {
  output: z.strictObject({
    card: proposedCard.shape.card,
    clipId: IdSchema.optional(),
    message: z.string().min(1).optional(),
    durationTicks: TickSchema.nonnegative(),
    workDurationTicks: TickSchema.nonnegative().optional(),
    wordCount: z.int().nonnegative(),
    audioAssetId: IdSchema.optional(),
    range: TickRangeSchema.optional(),
    words: NarrationPayloadSchema.shape.words.optional(),
  }),
};

/** 批量配音回执。 */
export const BatchNarration = {
  output: z.strictObject({
    card: proposedCard.shape.card,
    synthesizedClipIds: z.array(IdSchema),
    durationByClip: z.record(IdSchema, TickSchema.nonnegative()),
    rangesByClip: z.record(IdSchema, TickRangeSchema).optional(),
    wordsByClip: z.record(IdSchema, NarrationPayloadSchema.shape.words).optional(),
    visualSynced: z.boolean(),
    clampedMainClips: z
      .array(
        z.strictObject({
          clipId: IdSchema,
          title: z.string().optional(),
          requestedTicks: TickSchema.positive(),
          appliedTicks: TickSchema.nonnegative(),
          unappliedSeconds: z.number().positive(),
          reason: z.string().min(1),
        }),
      )
      .optional(),
    beatsNeedRealign: z.array(IdSchema).optional(),
    beatsNeedRealignDetails: z
      .array(
        z.strictObject({
          clipId: IdSchema,
          title: z.string(),
          trackId: IdSchema,
          templateId: TemplateIdSchema.optional(),
          startSeconds: z.number().nonnegative(),
          endSeconds: z.number().nonnegative(),
        }),
      )
      .optional(),
    occlusionRelaxedMainClipIds: z.array(IdSchema).optional(),
    failedClips: z
      .array(z.strictObject({ clipId: IdSchema, reason: z.string().min(1) }))
      .optional(),
    remainingClipIds: z.array(IdSchema).optional(),
    message: z.string().min(1).optional(),
  }),
};

/** 旁白文本候选。 */
export const NarrationText = {
  input: z.strictObject({
    ...takeProposal,
    narration: NarrationPayloadSchema.describe(
      '{ kind: "narration", text, secondaryText, words }，text 中可用 **关键词** 标出强调',
    ),
  }),
  output: proposedCard,
};

/** 缺省片段列表时自动补配。仅一个 ID 且省略 syncVisualTrack 时走单句；显式 true/false、多句或省略 ID 均走批量。 */
export const NarrationSynthesisInput = z
  .strictObject({
    mode: z.literal('synthesize'),
    summary: IdSchema.optional(),
    clipIds: z.array(IdSchema).min(1).optional(),
    voice: z.string().trim().min(1).optional(),
    profileId: IdSchema.optional(),
    speed: SpeechProfileSchema.shape.speed,
    retimeStrategy: NarrationRetimeStrategySchema.optional(),
    syncVisualTrack: z.boolean().optional(),
    text: z.string().trim().min(1).optional().describe('仅一个 clipIds 且省略 syncVisualTrack'),
    takeLabel: z.string().trim().min(1).optional().describe('与 text 同限，批量勿传'),
    ...proposalOptions,
  })
  .refine(
    (p) =>
      (p.clipIds?.length === 1 && p.syncVisualTrack === undefined) ||
      (p.text === undefined && p.takeLabel === undefined),
    'text 和 takeLabel 仅适用于单句配音，批量请删除这两个字段。单句请传 clipIds: [片段ID] 并省略 syncVisualTrack（包括 false）',
  );
