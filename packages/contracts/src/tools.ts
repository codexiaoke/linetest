import { z } from 'zod';
import { IdSchema, NormalizedRectSchema, StagingScenePathSchema } from './fields.js';
import { CaptureClickSchema } from './capture.js';
import { FrameImageSchema } from './acp.js';
import { EditProposalSchema, ModificationCardSchema } from './commands.js';
import { ExportPresetSchema } from './config.js';
import { ExportPreflightSchema } from './ipc.js';
import { ClipSchema, TrackKindSchema } from './work.js';
import { CustomSceneRuntimeSchema, NarrationPayloadSchema } from './payload.js';
import { PrimitiveSceneSchema } from './scene.js';
import { NarrationRetimeStrategySchema, SpeechProfileSchema } from './speech.js';
import { EffectSpecSchema, TransitionSpecSchema } from './composition.js';
import { AssetRecordSchema, ProvenanceSpecSchema } from './provenance.js';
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
    (card) =>
      card.status === 'pending' || card.status === 'blocked_by_lock' || card.status === 'accepted',
    '工具只能产生待审、受锁阻挡或按创作者权限档位自动接受的卡',
  ),
});

/** 渐进式披露的制作规范主题，供智能体按需读取详细 Schema 与剪辑配方。 */
export const EditingGuideTopicSchema = z.enum([
  'workflow',
  'primitives',
  'custom_scene',
  'timing_audio',
  'layout_qa',
]);
export type EditingGuideTopic = z.infer<typeof EditingGuideTopicSchema>;

const safeSceneFileName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]+\.(?:ts|tsx|js|mjs)$/, '文件名仅限安全字符与 .ts/.tsx/.js/.mjs 后缀');

/**
 * 随包 stdio 工具桥的完整视频创作工具集：
 * - 读取与引导类返回结构化只读数据；
 * - 一切时间轴、画面、旁白与配音改动只产出宿主校验后的待审修改卡；
 * - 导出字幕与导出 MP4 严格限定在作品 exports/ 目录并先经预检门禁。
 */
export const VideoToolSchemas = {
  get_editing_guide: {
    description:
      '按主题查阅 Linetest 视频导演与剪辑规范（workflow / primitives / custom_scene / timing_audio / layout_qa），获取准确参数模板与最佳实践。',
    input: z.strictObject({
      topic: EditingGuideTopicSchema.default('workflow'),
    }),
    output: z.strictObject({
      topic: EditingGuideTopicSchema,
      title: z.string(),
      markdown: z.string(),
    }),
  },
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
  list_assets: {
    description:
      '列出当前作品已登记的全部视频、图片、音频资产（含 ID、时长、路径与授权状态）以及当前可用的配音引擎状态。',
    input: z.strictObject({}),
    output: z.strictObject({
      assets: z.array(AssetRecordSchema),
      speechEngine: z.strictObject({
        provider: z.string(),
        label: z.string(),
        configured: z.boolean(),
      }),
    }),
  },
  inspect_clip: {
    description:
      '按大纲中的片段 ID 读取候选、当前画面、定稿锁及录制点击事件。片段范围和点击时刻均以 tick 表示（60,000 ticks/s）。',
    input: z.strictObject({ clipId: IdSchema }),
    output: z.strictObject({
      clip: ClipSchema,
      clicks: z.array(CaptureClickSchema),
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
      '检查大纲、片段或画面后，按语义 ID 提交一组剪辑命令（60,000 ticks/s，支持增删移裁拆片段、新增轨道、切换画幅/候选、特效与转场等）。宿主生成待审修改卡，用户接受后才生效。',
    input: EditProposalSchema,
    output: proposedCard,
  },
  propose_primitive_scene: {
    description: '为已有片段提议新的视觉原语候选，提交对象与动作。宿主生成待审修改卡。',
    input: z.strictObject({ ...takeProposal, scene: PrimitiveSceneSchema }),
    output: proposedCard,
  },
  propose_custom_scene: {
    description:
      '一步提交确定性自定义画面源码，支持三种运行时：svg（导出 evalFrame(ctx) 返回 SVG 字符串）、canvas2d（导出 renderFrame(ctx, state) 与可选 setup(env)/dispose(state) 绘制 Canvas 2D）、three（导出 setup(env) + renderFrame(ctx, state) + 可选 dispose(state) 渲染 Three.js 3D 场景）。禁用随机/挂钟/外部 import，内置 ctx.motion 与 env.rand 确定性工具。宿主先做沙箱编译校验，写入 scenes/.staging/ 并打包为待审修改卡；可挂为已有片段新候选，或新建主轨/叠加轨片段。',
    input: z.strictObject({
      summary: IdSchema,
      clipId: IdSchema.optional(),
      trackId: IdSchema.optional(),
      clipTitle: z.string().trim().min(1).optional(),
      startTick: TickSchema.nonnegative().optional(),
      durationTicks: TickSchema.positive().optional(),
      takeId: IdSchema,
      label: IdSchema,
      fileName: safeSceneFileName,
      runtime: CustomSceneRuntimeSchema.default('svg'),
      code: z.string().min(1),
      props: z.record(z.string(), z.json()).default({}),
    }),
    output: z.strictObject({
      stagingPath: StagingScenePathSchema,
      card: proposedCard.shape.card,
    }),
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
  synthesize_narration: {
    description:
      '调用当前已配置的配音服务（本地 MCP TTS / OpenAI TTS / 系统配音）为人声轨旁白片段合成真实 WAV 语音并计算精确词级时间与时长，打包为可试听的待审修改卡（受定稿锁保护）。',
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipId: IdSchema,
      text: z.string().trim().min(1).optional(),
      voice: z.string().trim().min(1).optional(),
      takeLabel: z.string().trim().min(1).optional(),
      profileId: IdSchema.optional(),
      speed: SpeechProfileSchema.shape.speed,
      retimeStrategy: NarrationRetimeStrategySchema.optional(),
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      durationTicks: TickSchema.nonnegative(),
      wordCount: z.int().nonnegative(),
      audioAssetId: IdSchema.optional(),
    }),
  },
  preflight_export: {
    description:
      '执行导出前全量预检（素材文件存在与指纹、授权状态、自定义画面沙箱编译、关键帧排版溢出/重叠告警），建议导出前先调用。',
    input: z.strictObject({
      aspectRatios: z.array(AspectRatioSchema).min(1).optional(),
    }),
    output: ExportPreflightSchema,
  },
  export_subtitles: {
    description:
      '将当前作品人声轨旁白导出为标准 SRT 或 WebVTT 字幕文件，默认写入作品 exports/ 目录。',
    input: z.strictObject({
      format: z.enum(['srt', 'vtt']).default('srt'),
      outputPath: z.string().trim().min(1).optional(),
    }),
    output: z.strictObject({
      outputPath: z.string(),
      format: z.enum(['srt', 'vtt']),
      cueCount: z.int().nonnegative(),
    }),
  },
  export_video: {
    description:
      '先执行导出预检，确认无阻断错误后通过主进程任务队列逐帧确定性渲染并导出 MP4 成片到作品 exports/ 目录。',
    input: z.strictObject({
      preset: ExportPresetSchema.optional(),
      outputPath: z.string().trim().min(1).optional(),
    }),
    output: z.strictObject({
      outputPath: z.string(),
      preflight: ExportPreflightSchema,
    }),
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
