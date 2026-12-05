import { z } from 'zod';
import { IdSchema, NormalizedRectSchema } from './fields.js';
import { FrameImageSchema } from './acp.js';
import { EditProposalSchema, ModificationCardSchema } from './commands.js';
import { ClipSchema, TrackKindSchema } from './work.js';
import { NarrationPayloadSchema } from './payload.js';
import { PrimitiveSceneSchema } from './scene.js';
import { EffectSpecSchema, TransitionSpecSchema } from './composition.js';
import { ProvenanceSpecSchema } from './provenance.js';
import { AspectRatioSchema, FrameIndexSchema, TickRangeSchema, TickSchema } from './time.js';

const takeProposal = { summary: IdSchema, clipId: IdSchema, takeId: IdSchema, label: IdSchema };
const layoutIssue = z.strictObject({
  kind: z.enum(['text_truncated', 'overlap', 'outside_safe_area', 'font_too_small']),
  elementIds: z.array(IdSchema),
  message: IdSchema,
  region: NormalizedRectSchema.optional(),
});
const proposedCard = z.strictObject({
  card: ModificationCardSchema.refine(
    (card) => card.status === 'pending' || card.status === 'blocked_by_lock',
    '工具只能产生待审或受锁阻挡的卡',
  ),
});

/** 随包 stdio 工具桥的八个固定工具。读取返回结构化结果，任何提案均只返回宿主生成的修改卡。 */
export const VideoToolSchemas = {
  get_work_outline: {
    input: z.strictObject({}),
    output: z.strictObject({
      workId: IdSchema,
      title: IdSchema,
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
              locked: z.boolean(),
            }),
          ),
        }),
      ),
    }),
  },
  inspect_clip: {
    input: z.strictObject({ clipId: IdSchema }),
    output: z.strictObject({
      clip: ClipSchema,
      clicks: z.array(
        z.strictObject({
          tick: TickSchema.nonnegative(),
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
        }),
      ),
    }),
  },
  query_provenance: {
    input: z.strictObject({ clipId: IdSchema.optional(), source: IdSchema.optional() }),
    output: z.strictObject({
      matches: z.array(z.strictObject({ clipId: IdSchema, provenance: ProvenanceSpecSchema })),
    }),
  },
  inspect_frames: {
    input: z.strictObject({
      frameIndices: z.array(FrameIndexSchema).min(1),
      aspectRatio: AspectRatioSchema,
    }),
    output: z.strictObject({
      frames: z
        .array(
          z.strictObject({
            frameIndex: FrameIndexSchema,
            image: FrameImageSchema,
            issues: z.array(layoutIssue),
          }),
        )
        .min(1),
    }),
  },
  propose_timeline_edit: { input: EditProposalSchema, output: proposedCard },
  propose_primitive_scene: {
    input: z.strictObject({ ...takeProposal, scene: PrimitiveSceneSchema }),
    output: proposedCard,
  },
  propose_effect: {
    input: z.strictObject({
      summary: IdSchema,
      edit: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('effect'), clipId: IdSchema, effect: EffectSpecSchema }),
        z.strictObject({ kind: z.literal('transition'), transition: TransitionSpecSchema }),
      ]),
    }),
    output: proposedCard,
  },
  propose_narration: {
    input: z.strictObject({ ...takeProposal, narration: NarrationPayloadSchema }),
    output: proposedCard,
  },
} as const;
/** 工具名称仅限随当前作品会话注入的清单。 */
export type VideoToolName = keyof typeof VideoToolSchemas;
/** 按工具名称取得校验后的入参。 */
export type VideoToolInput<Name extends VideoToolName> = z.infer<
  (typeof VideoToolSchemas)[Name]['input']
>;
/** 按工具名称取得校验后的出参。 */
export type VideoToolOutput<Name extends VideoToolName> = z.infer<
  (typeof VideoToolSchemas)[Name]['output']
>;
