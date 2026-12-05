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
    description:
      '先读取作品大纲，取得轨道、片段 ID、定稿状态及时间范围（60,000 ticks/s）。再用 inspect_clip 或 inspect_frames 核对目标，最后用 propose_* 提交待审修改卡。',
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
    description:
      '按大纲中的片段 ID 读取候选、当前画面、定稿锁及录制点击事件。片段范围和点击时刻均以 tick 表示（60,000 ticks/s）。',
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
    description: '按片段 ID 或来源查询出处绑定，核对有哪些镜头引用了指定代码、数据或素材。',
    input: z.strictObject({ clipId: IdSchema.optional(), source: IdSchema.optional() }),
    output: z.strictObject({
      matches: z.array(z.strictObject({ clipId: IdSchema, provenance: ProvenanceSpecSchema })),
    }),
  },
  inspect_frames: {
    description:
      '按画幅和从零开始的整数帧号抽取 PNG，返回每帧的布局问题，供提案前检查。frameIndices 填帧号，时间轴使用 60,000 ticks/s。',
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
  propose_timeline_edit: {
    description:
      '检查大纲、片段或画面后，按语义 ID 提交一组剪辑命令（60,000 ticks/s）。宿主生成待审修改卡，用户接受后才生效，定稿锁会阻挡提案。',
    input: EditProposalSchema,
    output: proposedCard,
  },
  propose_primitive_scene: {
    description: '为已有片段提议新的视觉原语候选，提交对象与动作。宿主生成待审修改卡。',
    input: z.strictObject({ ...takeProposal, scene: PrimitiveSceneSchema }),
    output: proposedCard,
  },
  propose_effect: {
    description:
      '为片段提议特效或为相邻片段提议转场，时间范围和时长以 tick 表示（60,000 ticks/s），结果进入待审修改卡。',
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
    description:
      '为已有片段提议新的旁白候选，提交文本和词级时间信息（60,000 ticks/s），由用户审阅修改卡。',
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
