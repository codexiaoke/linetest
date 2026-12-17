import { z } from 'zod';
import { NarrationRetimeStrategySchema, SpeechProfileSchema } from '../../media/speech.js';
import { IdSchema } from '../../shared/fields.js';
import { TickSchema } from '../../shared/time.js';
import { durationSec, nonblank, proposalOptions, proposedCard, sec } from './shared.js';

const voiceOptions = {
  voice: nonblank.optional(),
  speed: SpeechProfileSchema.shape.speed,
  emotion: nonblank.max(40).optional(),
  pitch: z.int().min(-12).max(12).optional(),
};

/** 单句可覆盖整批的声音设置。是否自动合成由宿主根据当前语音配置决定。 */
export const speakNarrationTool = {
  description:
    'items 建改旁白，clipIds 选已有旁白。默认按配置配音，synthesize=false 仅改稿，alignOnly 对齐录音，syncVisualTrack 同步主画。',
  input: z.object({
    summary: nonblank.optional(),
    items: z
      .array(
        z.object({
          clipId: IdSchema.optional(),
          atSec: sec.optional(),
          durationSec: durationSec.optional(),
          text: nonblank,
          secondaryText: nonblank.optional(),
          title: nonblank.optional(),
          ...voiceOptions,
        }),
      )
      .min(1)
      .optional(),
    clipIds: z.array(IdSchema).min(1).optional(),
    ...voiceOptions,
    profileId: IdSchema.optional(),
    synthesize: z.boolean().optional(),
    alignOnly: z.boolean().optional(),
    detectSilences: z.boolean().optional(),
    syncVisualTrack: z.boolean().optional(),
    retimeStrategy: NarrationRetimeStrategySchema.optional(),
    ...proposalOptions,
  }),
  output: proposedCard.extend({
    clipIds: z.array(IdSchema),
    synthesizedClipIds: z.array(IdSchema).optional(),
    durationSecByClip: z.record(IdSchema, sec).optional(),
    visualSynced: z.boolean().optional(),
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
    failedClips: z
      .array(z.strictObject({ clipId: IdSchema, reason: z.string().min(1) }))
      .optional(),
    message: z.string().min(1).optional(),
  }),
};
