import { z } from 'zod';
import {
  IdSchema,
  NormalizedRectSchema,
  PublishedScenePathSchema,
  StagingScenePathSchema,
} from './fields.js';
import { AssetAnalysisStatusSchema, ShotSchema, StoredAudioAnalysisSchema } from './analysis.js';
import { VlogMontageOptionsSchema, VlogMontagePreviewSchema } from './vlog-montage.js';
import { RecognitionEngineSchema, RecognitionWordSchema } from './recognition.js';
import { CaptureClickSchema } from './capture.js';
import { FrameImageSchema } from './acp.js';
import { EditProposalSchema, ModificationCardSchema } from './commands.js';
import { ExportPresetSchema } from './config.js';
import {
  ClipSchema,
  SilentReadingCpmSchema,
  TrackKindSchema,
  WorkAudioMixConfigSchema,
  WorkVisualThemeSchema,
} from './work.js';
import { CustomSceneRuntimeSchema, NarrationPayloadSchema } from './payload.js';
import { AnchorSpecSchema, PrimitiveSceneSchema } from './scene.js';
import {
  BgmPresetIdSchema,
  NarrationRetimeStrategySchema,
  PronunciationRuleSchema,
  SpeechProfileSchema,
  SpeechProfileSummarySchema,
} from './speech.js';
import { EffectSpecSchema, TransformFitSchema, TransitionSpecSchema } from './composition.js';
import { AssetRecordSchema, ProvenanceSpecSchema } from './provenance.js';
import {
  AspectRatioSchema,
  FrameIndexSchema,
  RationalFpsSchema,
  TickRangeSchema,
  TickSchema,
} from './time.js';
import {
  DirectorPackIdSchema,
  DirectorPackSchema,
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type SceneTemplateId,
  type SfxPresetId,
} from './director-packs.js';
import { isPrincipleTemplateId, validatePrincipleTemplateProps } from './principle-templates.js';

export { SceneTemplateIdSchema, SfxPresetIdSchema, type SceneTemplateId, type SfxPresetId };

const sourceJpeg = FrameImageSchema.extend({ mimeType: z.literal('image/jpeg') });

/** 导出前预检返回的单条阻塞错误或提醒项。 */
export const ExportPreflightIssueSchema = z.strictObject({
  severity: z.enum(['error', 'warning']),
  category: z.enum([
    'missing_asset',
    'unconfirmed_license',
    'layout',
    'custom_scene',
    'outdated_template',
  ]),
  message: z.string(),
  targetId: IdSchema.optional(),
});
/** 导出前统一检查结果；存在 error 时阻止直接提交，warning 仅作显式提醒。 */
export const ExportPreflightSchema = z.strictObject({
  ok: z.boolean(),
  issues: z.array(ExportPreflightIssueSchema),
});
/** 导出前预检条目类型。 */
export type ExportPreflightIssue = z.infer<typeof ExportPreflightIssueSchema>;
/** 导出前统一预检结果。 */
export type ExportPreflight = z.infer<typeof ExportPreflightSchema>;

/** 可选参数：以本次新卡取代当前会话中一张仍待审的旧卡（支持完整 cardId 或 8 位短 ID）。 */
const optionalSupersedes = {
  supersedesCardId: IdSchema.optional(),
};
const takeProposal = {
  summary: IdSchema,
  clipId: IdSchema,
  takeId: IdSchema,
  label: IdSchema,
  ...optionalSupersedes,
};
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

/** 面向智能体的素材源或图片生成插件公开状态摘要（严禁包含任何密钥或私密参数）。 */
export const MediaPluginPublicSummarySchema = z.strictObject({
  id: IdSchema,
  name: z.string(),
  kind: z.enum(['media_source', 'generative_media']),
  enabled: z.boolean(),
  configured: z.boolean(),
  tools: z.array(z.string()).default([]),
});
export type MediaPluginPublicSummary = z.infer<typeof MediaPluginPublicSummarySchema>;

const optionalMediaPlacement = {
  summary: IdSchema.optional(),
  clipId: IdSchema.optional(),
  trackId: IdSchema.optional(),
  startTick: TickSchema.nonnegative().optional(),
  durationTicks: TickSchema.positive().optional(),
  clipTitle: z.string().trim().min(1).optional(),
  takeId: IdSchema.optional(),
  takeLabel: z.string().trim().min(1).optional(),
};

/** 渐进式披露的制作规范主题，供智能体按需读取详细 Schema 与剪辑配方。 */
export const EditingGuideTopicSchema = z.enum([
  'workflow',
  'visual_direction',
  'primitives',
  'custom_scene',
  'timing_audio',
  'layout_qa',
  'capture_packaging',
  'portrait_short',
]);
export type EditingGuideTopic = z.infer<typeof EditingGuideTopicSchema>;

const safeSceneFileName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]+\.tsx?$/, '文件名仅限安全字符与 .ts/.tsx 后缀')
  .refine(
    (fileName) => StagingScenePathSchema.safeParse(`scenes/.staging/${fileName}`).success,
    '暂存画面文件名不合法',
  );
// 源码工具只接受作品内的正式或暂存画面路径，宿主读取前仍须校验真实路径。
const customSceneSourcePath = z.union([PublishedScenePathSchema, StagingScenePathSchema]);

/**
 * 随包 stdio 工具桥的完整视频创作工具集：
 * - 读取与引导类返回结构化只读数据；
 * - 一切时间轴、画面、旁白与配音改动只产出宿主校验后的待审修改卡；
 * - 导出字幕与导出 MP4 严格限定在作品 exports/ 目录并先经预检门禁。
 */
export const VideoToolSchemas = {
  get_editing_guide: {
    description: `按主题查阅 Linetest 视频导演与剪辑规范（${EditingGuideTopicSchema.options.join(' / ')}）。`,
    input: z.strictObject({
      topic: EditingGuideTopicSchema.default('workflow'),
    }),
    output: z.strictObject({
      topic: EditingGuideTopicSchema,
      title: z.string(),
      markdown: z.string(),
    }),
  },
  list_director_packs: {
    description:
      '列出内置标准化 AI 导演风格套件（Director Packs），包含成片视觉主题、底乐/微音效/闪避、推荐动效模板、转场偏好与节拍规范；搭配 propose_storyboard_draft 可在单轮内完成高颜值全片粗剪。',
    input: z.strictObject({}),
    output: z.strictObject({
      packs: z.array(DirectorPackSchema),
    }),
  },
  get_work_outline: {
    description:
      '先读取作品大纲，取得轨道、片段 ID、定稿状态及时间范围（60,000 ticks/s）。再用 inspect_clip 或 inspect_frames 核对目标，最后用 propose_* 提交待审修改卡。',
    input: z.strictObject({}),
    output: z.strictObject({
      workId: IdSchema,
      title: IdSchema,
      aspectRatio: AspectRatioSchema,
      fps: RationalFpsSchema,
      /** 全片时长取解析后最晚的片段结束刻度，空时间轴为零。 */
      totalDurationTicks: TickSchema.nonnegative(),
      visualTheme: WorkVisualThemeSchema,
      audioMix: WorkAudioMixConfigSchema.optional(),
      pronunciationDict: z.array(PronunciationRuleSchema).default([]),
      /** 当前对话中仍处于待审状态的修改卡数量。 */
      pendingCardCount: z.int().nonnegative().default(0),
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
              kind: z.enum(['media', 'primitive_scene', 'custom_scene', 'narration']).optional(),
              activeTakeLabel: z.string().optional(),
              takeCount: z.int().nonnegative().optional(),
              preview: z.string().optional(),
            }),
          ),
        }),
      ),
    }),
  },
  list_assets: {
    description:
      '列出当前作品已登记的全部视频、图片、音频资产（含 ID、时长、路径与授权状态）、配音引擎、语音配置档及素材源/图片生成插件公开摘要。',
    input: z.strictObject({}),
    output: z.strictObject({
      assets: z.array(
        AssetRecordSchema.extend({
          analysis: z
            .strictObject({
              status: AssetAnalysisStatusSchema.shape.status,
              shotCount: z.int().nonnegative(),
              transcriptStatus: AssetAnalysisStatusSchema.shape.transcriptStatus,
            })
            .optional(),
        }),
      ),
      speechEngine: z.strictObject({
        provider: z.string(),
        label: z.string(),
        configured: z.boolean(),
      }),
      /** ACP 仅能获取严格脱敏的语音配置摘要，凭据与自定义请求参数一律拒绝。 */
      speechProfiles: z.array(SpeechProfileSummarySchema).default([]),
      activeSpeechProfileId: IdSchema.nullable().default(null),
      /** 已登记的素材源插件（本地素材库、Pexels 等）公开状态摘要，不含任何密钥。 */
      mediaSources: z.array(MediaPluginPublicSummarySchema).default([]),
      /** 已登记的生成式媒体插件（图片生成等）公开状态摘要，不含任何密钥。 */
      generativePlugins: z.array(MediaPluginPublicSummarySchema).default([]),
    }),
  },
  inspect_asset: {
    description:
      '按素材 ID 查看后台理解进度、镜头、关键帧拼图、静音响度和台词。逐词时间可按需打开。',
    input: z.strictObject({
      assetId: IdSchema,
      include: z
        .strictObject({ words: z.boolean().optional(), keyframes: z.boolean().optional() })
        .optional(),
    }),
    output: z.strictObject({
      assetId: IdSchema,
      analysis: AssetAnalysisStatusSchema,
      durationTicks: z.int().positive().optional(),
      shots: z
        .array(
          ShotSchema.safeExtend({
            startSec: z.number().nonnegative(),
            endSec: z.number().positive(),
          }),
        )
        .optional(),
      audio: StoredAudioAnalysisSchema.optional(),
      transcript: z
        .strictObject({
          status: AssetAnalysisStatusSchema.shape.transcriptStatus.unwrap(),
          error: z.string().optional(),
          engine: RecognitionEngineSchema.optional(),
          segments: z
            .array(
              TickRangeSchema.safeExtend({
                text: z.string(),
                words: z.array(RecognitionWordSchema).optional(),
              }),
            )
            .optional(),
        })
        .optional(),
      contactSheet: sourceJpeg.optional(),
      sampling: z.string().optional(),
    }),
  },
  inspect_source_frames: {
    description: '按素材自身时间（秒）查看已登记视频原片，返回 1–8 张 JPEG 及实际帧 PTS。',
    input: z.strictObject({
      assetId: IdSchema,
      times: z.array(z.number().nonnegative()).min(1).max(8),
    }),
    output: z.strictObject({
      assetId: IdSchema,
      sourceFrames: z
        .array(
          z.strictObject({
            requestedSec: z.number().nonnegative(),
            ptsSec: z.number().nonnegative(),
            image: sourceJpeg,
          }),
        )
        .min(1)
        .max(8),
    }),
  },
  search_assets: {
    description: '在已转写素材中按台词搜索，返回素材顺序、段落时间和相邻上下文，附识别覆盖范围。',
    input: z.strictObject({
      query: z.string().trim().min(1),
      assetIds: z.array(IdSchema).optional(),
      limit: z.int().min(1).max(100).default(20),
    }),
    output: z.strictObject({
      transcribed: z.int().nonnegative(),
      total: z.int().nonnegative(),
      coverage: z.string(),
      matches: z.array(
        TickRangeSchema.safeExtend({
          assetId: IdSchema,
          segmentIndex: z.int().nonnegative(),
          text: z.string(),
          before: z.string().optional(),
          after: z.string().optional(),
        }),
      ),
    }),
  },
  inspect_clip: {
    description:
      '按大纲中的片段 ID 读取当前采用候选、定稿锁及录制点击事件（60,000 ticks/s）。默认仅返回采用候选并省略逐词时间表以节省上下文；如需查看历史版本或逐词锚点可传 includeAllTakes / includeWords。',
    input: z.strictObject({
      clipId: IdSchema,
      includeAllTakes: z.boolean().default(false),
      includeWords: z.boolean().default(false),
    }),
    output: z.strictObject({
      clip: ClipSchema,
      clicks: z.array(CaptureClickSchema),
      otherTakes: z
        .array(z.strictObject({ id: IdSchema, label: z.string(), kind: z.string() }))
        .optional(),
      wordCount: z.int().nonnegative().optional(),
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
      '按画幅和从零开始的整数帧号抽取画面并返回每帧布局问题，供提案前检查；请求多帧时自动合成为单张带 #帧号 角标的网格拼图以节省上下文。frameIndices 填帧号，时间轴使用 60,000 ticks/s。',
    input: z.strictObject({
      frameIndices: z.array(FrameIndexSchema).min(1),
      aspectRatio: AspectRatioSchema,
      /** 指定待审卡时抽取该卡的内存投影帧，正式作品保持原样。 */
      cardId: IdSchema.optional(),
    }),
    output: z
      .strictObject({
        frames: z
          .array(
            z.strictObject({
              frameIndex: FrameIndexSchema,
              image: FrameImageSchema.optional(),
              issues: z.array(layoutIssue),
            }),
          )
          .min(1),
        /** 多帧抽检时合成的单张带 #帧号 网格拼图，避免多张全尺寸截图撑爆模型上下文。 */
        contactSheet: FrameImageSchema.optional(),
        /** 检测到作品存在落后运行时版本的模板片段时附带的温和提醒（非阻塞错误）。 */
        templateNotice: z.string().min(1).optional(),
      })
      .refine(
        (value) =>
          Boolean(value.contactSheet) || value.frames.every((frame) => frame.image !== undefined),
        '抽帧结果必须包含拼图或逐帧图像',
      ),
  },
  inspect_storyboard: {
    description:
      '一键采样全片分镜、指定片段或连续时间段（startSec–endSec）的多帧画面，合成为单张带时间码与 #帧号 角标的动态胶片大图并落盘到 .linetest/agent-preview/，让模型一次看懂动效演变与转场衔接；支持传 cardId 检查待审卡，或 saveOnly: true 仅生成临时文件。',
    input: z
      .strictObject({
        aspectRatio: AspectRatioSchema.optional(),
        clipId: IdSchema.optional(),
        startSec: z.number().nonnegative().optional(),
        endSec: z.number().positive().optional(),
        sampleCount: z.int().min(2).max(16).default(9),
        cardId: IdSchema.optional(),
        saveOnly: z.boolean().default(false),
      })
      .refine(
        (v) => v.startSec === undefined || v.endSec === undefined || v.startSec < v.endSec,
        'startSec 必须小于 endSec',
      ),
    output: z.strictObject({
      mode: z.enum(['storyboard', 'clip', 'range']),
      aspectRatio: AspectRatioSchema,
      previewPath: z.string().optional(),
      frames: z
        .array(
          z.strictObject({
            frameIndex: FrameIndexSchema,
            timeSec: z.number().nonnegative(),
            clipId: IdSchema.optional(),
            clipTitle: z.string().optional(),
            issues: z.array(layoutIssue),
          }),
        )
        .min(1),
      contactSheet: FrameImageSchema.optional(),
    }),
  },
  render_preview_clip: {
    description:
      '将指定片段、时间段（startSec–endSec）或全片（上限 30 秒）快速渲染为轻量临时 MP4（含可选混音音轨）并写入作品内只读目录 .linetest/agent-preview/，供原生支持视频理解的模型或本地工具直接审看真实动态画面与音画同步；支持传 cardId 预览待审卡。',
    input: z
      .strictObject({
        aspectRatio: AspectRatioSchema.optional(),
        clipId: IdSchema.optional(),
        startSec: z.number().nonnegative().optional(),
        endSec: z.number().positive().optional(),
        cardId: IdSchema.optional(),
        maxEdge: z.int().min(320).max(960).default(640),
        fps: z.int().min(10).max(30).default(15),
        includeAudio: z.boolean().default(true),
      })
      .refine(
        (v) => v.startSec === undefined || v.endSec === undefined || v.startSec < v.endSec,
        'startSec 必须小于 endSec',
      ),
    output: z.strictObject({
      previewPath: z.string().min(1),
      mimeType: z.literal('video/mp4'),
      aspectRatio: AspectRatioSchema,
      startSec: z.number().nonnegative(),
      endSec: z.number().positive(),
      durationSec: z.number().positive(),
      widthPx: z.int().positive(),
      heightPx: z.int().positive(),
      fps: z.int().positive(),
      hasAudio: z.boolean(),
      sizeBytes: z.int().positive(),
    }),
  },
  read_custom_scene_source: {
    description: '读取当前作品 scenes/ 内的正式或暂存自定义画面源码。',
    input: z.strictObject({ path: customSceneSourcePath }),
    output: z.strictObject({ path: customSceneSourcePath, source: z.string() }),
  },
  propose_timeline_edit: {
    description:
      '检查大纲、片段或画面后，按语义 ID 提交一组剪辑命令（60,000 ticks/s，支持增删移裁拆片段、新增轨道、切换画幅/候选、特效与转场等）。宿主生成待审修改卡，用户接受后才生效；返修旧待审卡时传 supersedesCardId 取代旧卡。',
    input: EditProposalSchema.safeExtend(optionalSupersedes),
    output: proposedCard,
  },
  propose_primitive_scene: {
    description:
      '为已有片段提议新的视觉原语候选，提交对象与动作。宿主生成待审修改卡；返修旧待审卡时传 supersedesCardId 取代旧卡。',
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
      ...optionalSupersedes,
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
      ...optionalSupersedes,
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
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      durationTicks: TickSchema.nonnegative(),
      wordCount: z.int().nonnegative(),
      audioAssetId: IdSchema.optional(),
    }),
  },
  batch_synthesize_narration: {
    description:
      '批量合成旁白，按需同步主画、叠加轨、点状音效与铺满全片底乐时间，生成一张待审修改卡。缺省片段列表时由宿主选择旁白片段；主画受最小时长安全边界钳位时保留镜尾停顿并同步回退后续旁白防整片错位，返回 clampedMainClips 与待重对齐节拍的 beatsNeedRealign；中途单句超时或失败时保留已完成句子并生成修改卡，同时返回失败句子、原因与未处理片段列表。',
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipIds: z.array(IdSchema).min(1).optional(),
      profileId: IdSchema.optional(),
      voice: z.string().trim().min(1).optional(),
      speed: SpeechProfileSchema.shape.speed,
      retimeStrategy: NarrationRetimeStrategySchema.default('ripple'),
      syncVisualTrack: z.boolean().default(true),
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      synthesizedClipIds: z.array(IdSchema),
      durationByClip: z.record(IdSchema, TickSchema.nonnegative()),
      /** 是否生成了画面/叠加/音效/底乐或旁白钳位回退等联动调整命令；若 clampedMainClips 非空，说明部分主画因安全最小时长未能完全收缩，差值已保留为镜尾停顿以保持全片声画对齐。 */
      visualSynced: z.boolean(),
      /** 因最小时长安全边界被钳位、未能完全随旁白收缩的主画列表；未发生钳位时省略。 */
      clampedMainClips: z
        .array(
          z.strictObject({
            clipId: IdSchema,
            /** 被钳位主画的片段标题；旧调用方缺省兼容。 */
            title: z.string().optional(),
            requestedTicks: TickSchema.positive(),
            appliedTicks: TickSchema.nonnegative(),
            unappliedSeconds: z.number().positive(),
            reason: z.string().min(1),
          }),
        )
        .optional(),
      /** 时长或覆盖主画已变化且含显式 beats/stages 的模板/自定义画面片段 ID，建议按新配音词时间戳重新对齐节拍；无此类片段时省略。 */
      beatsNeedRealign: z.array(IdSchema).optional(),
      /** 与 beatsNeedRealign 一一对应的片段标题、轨道、模板与同步后起止秒数明细，便于向创作者点名汇报；无此类片段时省略。 */
      beatsNeedRealignDetails: z
        .array(
          z.strictObject({
            clipId: IdSchema,
            title: z.string(),
            trackId: IdSchema,
            templateId: SceneTemplateIdSchema.optional(),
            startSeconds: z.number().nonnegative(),
            endSeconds: z.number().nonnegative(),
          }),
        )
        .optional(),
      /** 因变更前被满幅不透明原理模板叠加完全遮挡而放开动画时长钳位、且实际因此多收缩的主画片段 ID；无此类片段时省略。 */
      occlusionRelaxedMainClipIds: z.array(IdSchema).optional(),
      /** 中途失败或超时的片段及脱敏原因；全部成功时省略。 */
      failedClips: z
        .array(
          z.strictObject({
            clipId: IdSchema,
            reason: z.string().min(1),
          }),
        )
        .optional(),
      /** 因前置失败或超时而停止、尚未合成的剩余片段 ID，便于直接传入 clipIds 续配。 */
      remainingClipIds: z.array(IdSchema).optional(),
      /** 面向导演的中文摘要（部分失败、主画发生钳位或存在待重对齐 beats/stages 片段时给出明确说明）。 */
      message: z.string().min(1).optional(),
    }),
  },
  propose_talking_head_cut: {
    description:
      '从已转写的视频生成口播精剪修改卡，主画与原声逐段同步，可选去长气口、独立语气词、重复词和跳剪轻推近。',
    input: z.strictObject({
      summary: IdSchema,
      assetId: IdSchema,
      selectedSegmentIndices: z.array(z.int().nonnegative()).optional(),
      trimLongPauses: z.boolean().optional(),
      maxPauseSeconds: z.number().nonnegative().optional(),
      keepPauseSeconds: z.number().nonnegative().optional(),
      removeFillers: z.boolean().optional(),
      jumpCutPunchIn: z.boolean().optional(),
      punchInScale: z.number().min(1.03).max(1.2).optional(),
      subtitleStyle: z.enum(['cinema', 'bar', 'pill']).optional(),
      startTick: TickSchema.nonnegative().optional(),
      mainTrackId: IdSchema.optional(),
      voiceTrackId: IdSchema.optional(),
      ...optionalSupersedes,
    }),
    output: proposedCard.extend({
      keptSegmentCount: z.int().positive(),
      removedPauseCount: z.int().nonnegative(),
      removedFillerCount: z.int().nonnegative(),
      removedRepeatCount: z.int().nonnegative().optional(),
      punchInCount: z.int().nonnegative(),
      originalDurationTicks: TickSchema.positive(),
      editedDurationTicks: TickSchema.positive(),
      savedDurationTicks: TickSchema.nonnegative(),
      createdMainClipIds: z.array(IdSchema),
      createdVoiceClipIds: z.array(IdSchema),
      wordLevelAvailable: z.boolean(),
    }),
  },
  propose_vlog_montage: {
    description:
      '将多段旅行、海边或生活实拍素材剪成踩点 Vlog，加入电影调色、海风底乐与海浪环境音，可选开场片名、地点邮戳和宽银幕黑边，生成一张修改卡。',
    input: VlogMontageOptionsSchema.safeExtend({
      summary: z.string().trim().min(1).max(200),
      ...optionalSupersedes,
    }),
    output: VlogMontagePreviewSchema.safeExtend({ card: proposedCard.shape.card }),
  },
  propose_audio_package: {
    description: '用内置底乐、微音效或作品混音配置生成一张音频包装修改卡。',
    input: z
      .strictObject({
        summary: IdSchema,
        bgm: z
          .strictObject({
            presetId: BgmPresetIdSchema,
            trackId: IdSchema.optional(),
            loopToEnd: z.boolean().default(true),
            gainDb: z.number().min(-48).max(12).optional(),
          })
          .optional(),
        sfx: z
          .array(
            z.strictObject({
              sfxId: SfxPresetIdSchema,
              startTick: TickSchema.nonnegative(),
              trackId: IdSchema.optional(),
              gainDb: z.number().min(-48).max(12).optional(),
            }),
          )
          .max(32)
          .optional(),
        audioMix: WorkAudioMixConfigSchema.optional(),
        ...optionalSupersedes,
      })
      .refine(
        (v) => Boolean(v.bgm || v.sfx?.length || v.audioMix),
        '音频包装至少需要指定底乐、微音效或混音配置之一',
      ),
    output: proposedCard,
  },
  propose_scene_template: {
    description:
      '暂存一个内置舞台或原理画面模板并生成待审修改卡（原理模板按注册表严格校验 props，舞台模板行为不变）。支持两种目标：1）插入新片段：传 startTick 或 anchor 词锚（可选 trackId 指向主画面轨或叠加轨，以及 clipTitle / durationTicks）；2）原位替换已有片段：传 clipId（主画面轨或叠加轨均可，可选 takeId / takeLabel），为该片段新增模板 take 并切换为当前 take，时间范围不变且保留原 take。clipId 与 anchor / startTick / trackId / clipTitle / durationTicks 互斥。',
    input: z
      .strictObject({
        summary: IdSchema,
        templateId: SceneTemplateIdSchema,
        /** 原位替换目标片段 ID（主画面轨或叠加轨均可）；与 startTick / trackId / clipTitle / durationTicks 互斥。 */
        clipId: IdSchema.describe(
          '原位替换已有片段 ID（主画面轨或叠加轨均可，保留时间范围与原 take）；与 startTick / trackId / clipTitle / durationTicks 互斥',
        ).optional(),
        /** 插入时可用采用候选中的词或具名节点定位。 */
        anchor: AnchorSpecSchema.optional(),
        /** 未指定词锚时以显式起点定位。 */
        startTick: TickSchema.nonnegative()
          .describe('插入新片段的起始刻度（60,000 ticks/s）；与 clipId 互斥')
          .optional(),
        /** 插入新片段的目标轨道 ID（主画面轨或叠加轨，缺省为首个主画面轨）；仅插入模式可用，与 clipId 互斥。 */
        trackId: IdSchema.describe(
          '插入新片段的目标轨道 ID（支持主画面轨或叠加轨，缺省首个主画面轨）；与 clipId 互斥',
        ).optional(),
        /** 插入新片段的标题；仅插入模式可用，与 clipId 互斥。 */
        clipTitle: z.string().trim().min(1).describe('插入新片段的标题；与 clipId 互斥').optional(),
        /** 插入新片段的时长（tick，缺省使用模板默认时长）；仅插入模式可用，与 clipId 互斥。 */
        durationTicks: TickSchema.positive()
          .describe('插入新片段的时长（tick，缺省使用模板默认时长）；与 clipId 互斥')
          .optional(),
        /** 可选新候选 ID（缺省由宿主自动生成唯一标识，插入模式缺省为 original）。 */
        takeId: IdSchema.describe('可选新候选 ID（缺省由宿主自动生成）').optional(),
        /** 可选新候选显示名（缺省使用模板名称）。 */
        takeLabel: z
          .string()
          .trim()
          .min(1)
          .describe('可选新候选显示名（缺省使用模板名称）')
          .optional(),
        props: z.record(z.string(), z.json()).optional(),
        ...optionalSupersedes,
      })
      .superRefine((value, ctx) => {
        const hasClipId = value.clipId !== undefined;
        const hasStartTick = value.startTick !== undefined;
        if (!hasClipId && !hasStartTick && !value.anchor) {
          ctx.addIssue({
            code: 'custom',
            path: ['startTick'],
            message:
              '缺少投放目标：插入新片段请传 startTick 或 anchor（可选 trackId），原位替换已有片段请传 clipId',
          });
        }
        if (hasClipId) {
          const conflicting: (
            'startTick' | 'trackId' | 'clipTitle' | 'durationTicks' | 'anchor'
          )[] = [];
          if (value.anchor !== undefined) conflicting.push('anchor');
          if (value.startTick !== undefined) conflicting.push('startTick');
          if (value.trackId !== undefined) conflicting.push('trackId');
          if (value.clipTitle !== undefined) conflicting.push('clipTitle');
          if (value.durationTicks !== undefined) conflicting.push('durationTicks');
          const firstConflict = conflicting[0];
          if (firstConflict !== undefined) {
            ctx.addIssue({
              code: 'custom',
              path: [firstConflict],
              message: `原位替换已指定 clipId，不能同时传入 ${conflicting.join(' / ')}；原位替换会保持片段原有轨道、标题与时间范围，请去掉 ${conflicting.join(' / ')} 后重试`,
            });
          }
        }
        if (!isPrincipleTemplateId(value.templateId)) return;
        const checked = validatePrincipleTemplateProps(value.templateId, value.props);
        if (checked.ok) return;
        for (const issue of checked.issues) {
          ctx.addIssue({
            code: 'custom',
            path: ['props', ...issue.path],
            message: issue.message,
          });
        }
      }),
    output: z.strictObject({
      stagingPath: StagingScenePathSchema,
      card: proposedCard.shape.card,
    }),
  },
  propose_refresh_scene_templates: {
    description:
      '扫描作品中模板运行时版本落后的片段（含旧版无版本标记但可可靠识别的模板源码），沿用各片段原 props（含多阶段 stages）按当前模板底座重新生成源码，并打包为一张待审修改卡（每个片段新增 take 并切换，保留旧 take 可切回）。已定稿锁定、props 不再通过当前 Schema 或无法可靠识别模板的片段会自动跳过并在结果中写明中文原因；支持传 clipIds 限定范围与 supersedesCardId 取代旧待审卡。',
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipIds: z.array(IdSchema).min(1).optional(),
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      /** 存在可刷新片段时生成的单张待审修改卡；无任何可刷新片段时省略（不产生空卡）。 */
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
          path: z.string(),
          message: z.string().min(1),
        }),
      ),
      stagingScenePaths: z.array(StagingScenePathSchema),
      message: z.string().min(1),
    }),
  },
  propose_storyboard_draft: {
    description:
      '按选定导演风格套件（packId）一步生成完整多幕粗剪修改卡：自动应用套件成片主题与混音、依次排布 1–8 幕动效模板或可编辑原语画面、同步挂载对应旁白字幕轨、按需附带套件循环底乐与转场，显著缩短从构思到可看粗剪的时间。',
    input: z.strictObject({
      summary: IdSchema,
      packId: DirectorPackIdSchema,
      aspectRatio: AspectRatioSchema.optional(),
      includeBgm: z.boolean().default(true),
      pronunciationDict: z.array(PronunciationRuleSchema).optional(),
      scenes: z
        .array(
          z.strictObject({
            title: z.string().trim().min(1),
            durationSec: z.number().min(1.5).max(20).optional(),
            narration: z.string().trim().min(1).optional(),
            secondaryNarration: z.string().trim().min(1).optional(),
            visual: z.discriminatedUnion('kind', [
              z
                .strictObject({
                  kind: z.literal('template'),
                  templateId: SceneTemplateIdSchema,
                  props: z.record(z.string(), z.json()).optional(),
                })
                .superRefine((visual, ctx) => {
                  if (!isPrincipleTemplateId(visual.templateId)) return;
                  const checked = validatePrincipleTemplateProps(visual.templateId, visual.props);
                  if (checked.ok) return;
                  for (const issue of checked.issues) {
                    ctx.addIssue({
                      code: 'custom',
                      path: ['props', ...issue.path],
                      message: issue.message,
                    });
                  }
                }),
              z.strictObject({
                kind: z.literal('primitive'),
                scene: PrimitiveSceneSchema,
              }),
            ]),
          }),
        )
        .min(1)
        .max(8),
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      packId: DirectorPackIdSchema,
      card: proposedCard.shape.card,
      createdMainClipIds: z.array(IdSchema),
      createdVoiceClipIds: z.array(IdSchema),
      totalDurationTicks: TickSchema.positive(),
      stagingScenePaths: z.array(StagingScenePathSchema),
    }),
  },
  import_media_asset: {
    description:
      '从已启用的素材源插件（如 local_media_library、pexels_stock_media）拉取检索项原件并原子归档到作品 assets/generated/（按 SHA-256 去重）；传入 clipId 或 trackId/startTick 时同步生成待审时间轴修改卡（受定稿锁保护）。',
    input: z.strictObject({
      pluginId: IdSchema,
      itemId: IdSchema,
      ...optionalMediaPlacement,
    }),
    output: z.strictObject({
      assetId: IdSchema,
      kind: AssetRecordSchema.shape.kind,
      path: z.string(),
      durationTicks: TickSchema.positive().optional(),
      deduplicated: z.boolean(),
      card: proposedCard.shape.card.optional(),
    }),
  },
  generate_image_asset: {
    description:
      '调用已启用的图片生成插件（默认使用当前已配置的生成插件，如 openai_image_gen）按提示词生成图片，原子归档到作品 assets/generated/ 并返回压缩预览缩略图；传入 clipId 或 trackId/startTick 时同步生成待审时间轴修改卡（受定稿锁保护）。',
    input: z.strictObject({
      prompt: z.string().trim().min(1),
      pluginId: IdSchema.optional(),
      ...optionalMediaPlacement,
    }),
    output: z.strictObject({
      assetId: IdSchema,
      path: z.string(),
      deduplicated: z.boolean(),
      thumbnail: FrameImageSchema.optional(),
      card: proposedCard.shape.card.optional(),
    }),
  },
  propose_portrait_reflow: {
    description: '为指定片段或全片生成竖屏重排修改卡，并返回需要复核的布局提醒数量。',
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipIds: z.array(IdSchema).min(1).optional(),
      defaultFit: TransformFitSchema.optional(),
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      warningCount: z.int().nonnegative(),
    }),
  },
  propose_silent_pacing: {
    description: '按每分钟阅读字数为静音内容排时，生成一张待审修改卡。',
    input: z.strictObject({
      summary: IdSchema.optional(),
      cpm: SilentReadingCpmSchema.optional(),
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      updatedClipCount: z.int().nonnegative(),
    }),
  },
  propose_trim_capture_idles: {
    description: '为指定录屏片段生成等待区间粗剪修改卡，保留原始录屏。',
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipId: IdSchema,
      ...optionalSupersedes,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      trimmedSpanCount: z.int().nonnegative(),
    }),
  },
  withdraw_change_card: {
    description:
      '主动撤回当前会话中仍处于待审状态的修改卡（支持完整 cardId 或 8 位短 ID）并记录原因。撤回只令待审卡失效，绝不会让任何改动生效。',
    input: z.strictObject({
      cardId: IdSchema,
      reason: z.string().trim().min(1, '撤回原因不能为空').max(400),
    }),
    output: z.strictObject({
      cardId: IdSchema,
      shortId: z.string().min(1),
      status: z.literal('withdrawn'),
      reason: z.string().min(1),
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
      bilingual: z.boolean().optional(),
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
