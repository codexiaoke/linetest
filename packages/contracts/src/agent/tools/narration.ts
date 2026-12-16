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

/** 缺省片段列表时自动补配。单个 clipIds 且省略 syncVisualTrack 走单句回执；传 syncVisualTrack、多句或 textsByClip 走批量回执。 */
export const NarrationSynthesisInput = z
  .strictObject({
    mode: z.literal('synthesize'),
    summary: IdSchema.optional(),
    clipIds: z.array(IdSchema).min(1).optional(),
    voice: z.string().trim().min(1).optional(),
    profileId: IdSchema.optional(),
    speed: SpeechProfileSchema.shape.speed,
    emotion: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .optional()
      .describe(
        '情感语气（如 MiniMax 支持 happy/surprised/angry/fearful/sad/calm；不支持的驱动忽略）',
      ),
    emotionsByClip: z
      .record(IdSchema, z.string().trim().min(1).max(40))
      .optional()
      .describe('按片段 ID 指定情感语气，如 {"vo-1":"surprised","vo-2":"happy"}'),
    speedsByClip: z
      .record(IdSchema, z.number().min(0.5).max(2))
      .optional()
      .describe('按片段 ID 指定倍速（0.5–2.0），如 {"vo-1":1.2,"vo-4":1.1}'),
    pitch: z
      .int()
      .min(-12)
      .max(12)
      .optional()
      .describe('音调微调（-12 到 12，仅支持音调的驱动如 MiniMax 生效）'),
    retimeStrategy: NarrationRetimeStrategySchema.optional(),
    syncVisualTrack: z.boolean().optional(),
    text: z.string().trim().min(1).optional().describe('单句改稿，仅一个 clipIds 时可用'),
    takeLabel: z.string().trim().min(1).optional().describe('单句候选名，仅一个 clipIds 时可用'),
    textsByClip: z
      .record(IdSchema, z.string().trim().min(1))
      .optional()
      .describe('批量按片段 ID 改稿并合成，如 {"vo-2":"新台词"}'),
    ...proposalOptions,
  })
  .refine(
    (p) =>
      (p.text === undefined && p.takeLabel === undefined) ||
      (p.clipIds?.length === 1 && p.textsByClip === undefined),
    'text 和 takeLabel 仅适用于单句配音（请传一个 clipIds；批量改稿请改用 textsByClip）',
  );
