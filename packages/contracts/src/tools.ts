import { z } from 'zod';
import {
  IdSchema,
  haveUniqueIds,
  NormalizedRectSchema,
  PublishedScenePathSchema,
  StagingScenePathSchema,
  WorkAssetPathSchema,
} from './fields.js';
import {
  AssetAnalysisStatusSchema,
  ShotCompositionSummarySchema,
  ShotQualitySummarySchema,
  ShotSchema,
  StoredAudioAnalysisSchema,
} from './analysis.js';
import { VlogMontageOptionsSchema, VlogMontagePreviewSchema } from './vlog-montage.js';
import { RecognitionEngineSchema, RecognitionWordSchema } from './recognition.js';
import { CaptureClickSchema } from './capture.js';
import { FrameImageSchema, UserRequestFields } from './acp.js';
import {
  TimelineEditInputSchema,
  PlanTitleSchema,
  ModificationCardSchema,
  VariableClipSchema,
} from './commands.js';
import { ExportPresetSchema } from './config.js';
import {
  ClipSchema,
  SilentReadingCpmSchema,
  TrackKindSchema,
  WorkAnnotationSchema,
  WorkAudioMixConfigSchema,
  WorkVisualThemeSchema,
  WorkVariableSchema,
  hasVariableReference,
  TakeSchema,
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
import { COMPOSITION_ISSUES, TransformFitSchema } from './composition.js';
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
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type SceneTemplateId,
  type SfxPresetId,
} from './director-packs.js';
import { isContainerTemplateId } from './scene-template-meta.js';
import { ContainerTemplateSchemas } from './overlay-templates.js';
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
  /** 同类授权提醒只给出可展开的文件名，禁止携带目录。 */
  fileNames: z.array(z.string().regex(/^[^/\\]+$/)).optional(),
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
const proposalOptions = {
  plan: PlanTitleSchema.optional(),
  supersedesCardId: IdSchema.optional().describe('返修自己的待审卡时传旧卡 ID，旧卡自动失效'),
};
const takeProposal = {
  summary: IdSchema,
  clipId: IdSchema,
  takeId: IdSchema,
  label: IdSchema,
  ...proposalOptions,
};
/** 抽帧得到的具体排版问题，供运行时和宿主共用。 */
export const LayoutIssueSchema = z.strictObject({
  kind: z.enum([
    'text_truncated',
    'overlap',
    'outside_safe_area',
    'font_too_small',
    ...COMPOSITION_ISSUES,
  ]),
  elementIds: z.array(IdSchema),
  message: IdSchema,
  region: NormalizedRectSchema.optional(),
});
// 只公开最终位置和提示，检测框、缓存路径不进入导演回执。
const overlayPlacementsResult = z
  .array(
    z.strictObject({
      clipId: IdSchema,
      placement: IdSchema,
      mode: z.enum(['auto', 'explicit', 'default']),
      warnings: z.array(z.string()),
    }),
  )
  .optional();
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
  plan: PlanTitleSchema.optional(),
  summary: IdSchema.optional(),
  clipId: IdSchema.optional(),
  trackId: IdSchema.optional(),
  startTick: TickSchema.nonnegative().optional(),
  durationTicks: TickSchema.positive().optional(),
  clipTitle: z.string().trim().min(1).optional(),
  takeId: IdSchema.optional(),
  takeLabel: z.string().trim().min(1).optional(),
};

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

/** 片段与来源可以联合过滤。 */
export const ProvenanceQuery = {
  input: z.strictObject({ clipId: IdSchema.optional(), source: IdSchema.optional() }),
  output: z.strictObject({
    matches: z.array(z.strictObject({ clipId: IdSchema, provenance: ProvenanceSpecSchema })),
  }),
};
/** 读取已发布或待审的源码。 */
export const SceneSource = {
  input: z.strictObject({ path: customSceneSourcePath }),
  output: z.strictObject({ path: customSceneSourcePath, source: z.string() }),
};
const originalAudio = z.enum(['on', 'off', 'none']).optional();
const clickZoomReceipt = {
  autoZoomClicks: z.int().nonnegative().optional(),
  autoZoomSkipped: z.literal('existing_clip').optional(),
};
const originalAudioWarnings = z
  .array(z.strictObject({ assetId: IdSchema, message: z.string() }))
  .optional();

/** 片段及当前采用候选的详情。 */
export const ClipDetails = {
  input: z.strictObject({
    clipId: IdSchema,
    includeAllTakes: z.boolean().default(false),
    includeWords: z.boolean().default(false),
  }),
  output: z.strictObject({
    clip: ClipSchema.safeExtend({
      originalAudio,
      takes: z
        .array(
          TakeSchema.extend({
            /** 保留原候选中的引用，额外提供实际参与绘制的值。 */
            resolvedProps: z.record(z.string(), z.json()).optional(),
            resolvedObjects: PrimitiveSceneSchema.shape.objects.optional(),
          }),
        )
        .min(1)
        .refine(haveUniqueIds),
    }),
    clicks: z.array(CaptureClickSchema),
    otherTakes: z
      .array(z.strictObject({ id: IdSchema, label: z.string(), kind: z.string() }))
      .optional(),
    wordCount: z.int().nonnegative().optional(),
  }),
};
// 导演输出与磁盘登记分开校验。外部原件仅允许单个文件名，不授予路径访问能力。
const externalFilename = z.string().regex(/^[^\\/]+$/);
const publicAssetPath = {
  path: z.union([WorkAssetPathSchema, externalFilename]),
  external: z.literal(true).optional(),
};
const publicLocation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('archived'), path: WorkAssetPathSchema }),
  z.strictObject({
    kind: z.literal('external'),
    path: externalFilename,
    external: z.literal(true),
  }),
]);

/** 作品素材及服务的公开摘要。 */
export const AssetInventory = {
  output: z.strictObject({
    assets: z.array(
      AssetRecordSchema.extend({
        location: publicLocation,
        sourceUrl: z.url({ protocol: /^https?$/ }).optional(),
        analysis: z
          .strictObject({
            status: AssetAnalysisStatusSchema.shape.status,
            shotCount: z.int().nonnegative(),
            transcriptStatus: AssetAnalysisStatusSchema.shape.transcriptStatus,
          })
          .optional(),
      }),
    ),
    /** 当前作品授权目录及全局素材库的可读文件列表，支持经 add_media(source: local) 直接入库或 inspect_asset 读文稿。 */
    authorizedFolders: z
      .array(
        z.strictObject({
          id: IdSchema,
          name: z.string(),
          files: z.array(
            z.strictObject({
              path: z.string(),
              kind: z.enum(['video', 'image', 'audio', 'document']),
              sizeBytes: z.int().nonnegative(),
            }),
          ),
          truncated: z.boolean().optional(),
        }),
      )
      .optional(),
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
};
/** 单句配音回执。 */
export const SingleNarration = {
  output: z.strictObject({
    card: proposedCard.shape.card,
    durationTicks: TickSchema.nonnegative(),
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
/** 原片 JPEG 与实际帧时刻。 */
const sourceFrames = z
  .array(
    z.strictObject({
      requestedSec: z.number().nonnegative(),
      ptsSec: z.number().nonnegative(),
      image: sourceJpeg,
    }),
  )
  .min(1)
  .max(8);

// 素材占位由宿主在解码后报告，不属于纯画面运行时的排版问题。
const previewIssueSchema = LayoutIssueSchema.extend({
  kind: LayoutIssueSchema.shape.kind.or(z.literal('media_decode_failed')),
});

/** ACP 图片输入与模型能力必须同时可用；纯文本通道收到同一条明确说明。 */
export const IMAGE_INPUT_NOTICE =
  '当前模型看不了图片。请告诉用户，可以在「设置 → AI 导演」换一个支持看图的模型，或用文字描述界面。';

/** 按帧号、分镜或时间范围预览画面。各分支共用宿主校验和结果契约。 */
export const PreviewBranches = {
  frames: {
    input: z.strictObject({
      frameIndices: z
        .array(FrameIndexSchema)
        .min(1)
        .describe('从 0 开始的帧号，多帧会合成一张拼图'),
      /** 省略时按被抽帧作品（含待审投影）的画幅，与分镜、视频预览一致。 */
      aspectRatio: AspectRatioSchema.optional(),
      /** 指定待审卡时抽取该卡的内存投影帧，正式作品保持原样。 */
      cardId: IdSchema.optional(),
      planId: IdSchema.optional(),
    }),
    output: z
      .strictObject({
        frames: z
          .array(
            z.strictObject({
              frameIndex: FrameIndexSchema,
              image: FrameImageSchema.optional(),
              issues: z.array(previewIssueSchema),
            }),
          )
          .min(1),
        imageNotice: z.literal(IMAGE_INPUT_NOTICE).optional(),
        /** 多帧抽检时合成的单张带 #帧号 网格拼图，避免多张全尺寸截图撑爆模型上下文。 */
        contactSheet: FrameImageSchema.optional(),
        /** 检测到作品存在落后运行时版本的模板片段时附带的温和提醒（非阻塞错误）。 */
        templateNotice: z.string().min(1).optional(),
      })
      .refine(
        (value) =>
          value.imageNotice
            ? !value.contactSheet && value.frames.every((frame) => !frame.image)
            : Boolean(value.contactSheet) ||
              value.frames.every((frame) => frame.image !== undefined),
        '抽帧结果必须包含拼图或逐帧图像',
      ),
  },
  storyboard: {
    input: z
      .strictObject({
        aspectRatio: AspectRatioSchema.optional(),
        clipId: IdSchema.optional(),
        startSec: z.number().nonnegative().optional(),
        endSec: z.number().positive().optional(),
        sampleCount: z.int().min(2).max(16).default(9),
        strategy: z.enum(['uniform', 'review']).optional(),
        cardId: IdSchema.optional(),
        planId: IdSchema.optional(),
        saveOnly: z.boolean().default(false),
      })
      .refine(
        (v) => v.startSec === undefined || v.endSec === undefined || v.startSec < v.endSec,
        'startSec 必须小于 endSec',
      ),
    output: z.strictObject({
      mode: z.enum(['storyboard', 'clip', 'range']),
      imageNotice: z.literal(IMAGE_INPUT_NOTICE).optional(),
      aspectRatio: AspectRatioSchema,
      previewPath: z
        .string()
        .regex(/^\.linetest\/agent-preview\/[^\\/]+$/)
        .optional(),
      frames: z
        .array(
          z.strictObject({
            frameIndex: FrameIndexSchema,
            timeSec: z.number().nonnegative(),
            clipId: IdSchema.optional(),
            clipTitle: z.string().optional(),
            sampleRole: z
              .enum(['uniform', 'settled', 'seam_before', 'seam_mid', 'seam_after'])
              .optional(),
            issues: z.array(previewIssueSchema),
          }),
        )
        .min(1),
      contactSheet: FrameImageSchema.optional(),
      review: z
        .strictObject({
          longestStaticSec: z.number().nonnegative(),
          transitionOverlapSec: z.number().nonnegative(),
          staticWarnings: z.array(z.string()),
          seamWarnings: z.array(z.string()),
          mobileLegibilityWarnings: z.array(z.string()),
        })
        .optional(),
    }),
  },
  video: {
    input: z
      .strictObject({
        aspectRatio: AspectRatioSchema.optional(),
        clipId: IdSchema.optional(),
        cutId: IdSchema.optional(),
        startSec: z.number().nonnegative().optional(),
        endSec: z.number().positive().optional(),
        cardId: IdSchema.optional(),
        planId: IdSchema.optional(),
        maxEdge: z.int().min(320).max(960).default(640),
        fps: z.int().min(10).max(30).default(15),
        includeAudio: z.boolean().default(true),
      })
      .refine((v) => !v.clipId || !v.cutId, '精华版预览请按时间选段，不可同时指定 clipId')
      .refine(
        (v) => v.startSec === undefined || v.endSec === undefined || v.startSec < v.endSec,
        'startSec 必须小于 endSec',
      ),
    output: z.strictObject({
      previewPath: z.string().regex(/^\.linetest\/agent-preview\/[^\\/]+$/),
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
} as const;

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
        /** 单槽为设备屏幕，双槽依次为左/右、上/下或主画面/小窗。 */
        media: z
          .array(z.strictObject({ clipId: IdSchema }))
          .min(1)
          .max(2)
          .optional(),
        /** 原位替换目标片段 ID（主画面轨或叠加轨均可）；与 startTick / trackId / clipTitle / durationTicks 互斥。 */
        clipId: IdSchema.optional(),
        /** 插入时可用采用候选中的词或具名节点定位。 */
        anchor: AnchorSpecSchema.optional().describe(
          '挂靠旁白词：{ targetClipId, cueId, offsetTicks }',
        ),
        /** 未指定词锚时以显式起点定位。 */
        startTick: TickSchema.nonnegative().optional(),
        /** 插入新片段的目标轨道 ID（主画面轨或叠加轨，缺省为首个主画面轨）；仅插入模式可用，与 clipId 互斥。 */
        trackId: IdSchema.optional(),
        /** 插入新片段的标题；仅插入模式可用，与 clipId 互斥。 */
        clipTitle: z.string().trim().min(1).optional(),
        /** 插入新片段的时长（tick，缺省使用模板默认时长）；仅插入模式可用，与 clipId 互斥。 */
        durationTicks: TickSchema.positive().optional(),
        /** 可选新候选 ID（缺省由宿主自动生成唯一标识，插入模式缺省为 original）。 */
        takeId: IdSchema.optional(),
        /** 可选新候选显示名（缺省使用模板名称）。 */
        takeLabel: z.string().trim().min(1).optional(),
        props: z
          .record(z.string(), z.json())
          .optional()
          .describe('模板参数，按 templateId 校验，见 packaging 技能 templates.md'),
        ...proposalOptions,
      })
      .superRefine((value, ctx) => {
        const hasClipId = value.clipId !== undefined;
        const hasStartTick = value.startTick !== undefined;
        if (!hasClipId && !hasStartTick && !value.anchor && !value.media) {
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
        const { templateId, media } = value;
        if (isContainerTemplateId(templateId)) {
          // 此时还没有作品变量表，有引用的参数留给主进程代入后按原契约完整校验。
          if (!hasVariableReference(value.props)) {
            const parsed = ContainerTemplateSchemas[templateId].safeParse(value.props ?? {}, {
              error: z.locales.zhCN().localeError,
            });
            if (!parsed.success) {
              for (const issue of parsed.error.issues)
                ctx.addIssue({
                  code: 'custom',
                  path: ['props', ...issue.path],
                  message: issue.message,
                });
            }
          }
          if (!media) return;
          const count =
            templateId === 'overlay_split_screen' || templateId === 'overlay_picture_in_picture'
              ? 2
              : 1;
          if (media.length !== count || new Set(media.map((slot) => slot.clipId)).size !== count)
            ctx.addIssue({
              code: 'custom',
              path: ['media'],
              message: '该容器需要 ' + count + ' 个独立素材片段',
            });
          return;
        }
        if (media)
          ctx.addIssue({ code: 'custom', path: ['media'], message: '只有素材容器模板支持 media' });
        if (!isPrincipleTemplateId(value.templateId) || hasVariableReference(value.props)) return;
        const checked = validatePrincipleTemplateProps(value.templateId, value.props);
        if (checked.ok) return;
        for (const issue of checked.issues) {
          ctx.addIssue({
            code: 'custom',
            path: ['props', ...issue.path],
            message: `原理模板 ${value.templateId} 参数校验失败：${issue.message}`,
          });
        }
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
          path: customSceneSourcePath,
          message: z.string().min(1),
        }),
      ),
      stagingScenePaths: z.array(StagingScenePathSchema),
      message: z.string().min(1),
    }),
  },
} as const;

/** 按所选类型生成剪辑修改卡。各分支共用宿主校验和结果契约。 */
export const AutoEditBranches = {
  talking_head_cut: {
    input: z
      .strictObject({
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
        replaceClipId: IdSchema.optional().describe(
          '原片在主画面轨上的片段 ID。传入后精剪版放在原片位置，原片与原声移除，后面内容前移接上',
        ),
        mainTrackId: IdSchema.optional(),
        voiceTrackId: IdSchema.optional(),
        ...proposalOptions,
      })
      .refine((input) => input.replaceClipId === undefined || input.startTick === undefined, {
        path: ['startTick'],
        message: '替换原片时不能再指定 startTick',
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
      replacedClipIds: z.array(IdSchema).optional(),
      shiftedClipCount: z.int().nonnegative().optional(),
      shiftDeltaTicks: TickSchema.optional(),
      misalignedClipIds: z.array(IdSchema).optional(),
      removedTransitionIds: z.array(IdSchema).optional(),
      annotationIdsToCheck: z.array(IdSchema).optional(),
    }),
  },
  /** 多段实拍按拍点剪成 Vlog，合并调色、底乐、环境音与可选片名、邮戳、宽银幕黑边为一张卡。 */
  vlog_montage: {
    input: VlogMontageOptionsSchema.safeExtend({
      summary: z.string().trim().min(1).max(200),
      ...proposalOptions,
    }),
    output: VlogMontagePreviewSchema.safeExtend({
      card: proposedCard.shape.card,
      placements: overlayPlacementsResult,
    }),
  },
  portrait_reflow: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipIds: z.array(IdSchema).min(1).optional(),
      defaultFit: TransformFitSchema.optional(),
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      warningCount: z.int().nonnegative(),
      compositionWarnings: z.array(z.string()).optional(),
    }),
  },
  silent_pacing: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      cpm: SilentReadingCpmSchema.optional(),
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      updatedClipCount: z.int().nonnegative(),
    }),
  },
  trim_capture_idles: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipId: IdSchema,
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      trimmedSpanCount: z.int().nonnegative(),
    }),
  },
  audio_package: {
    input: (() => {
      const gainDb = z.number().min(-48).max(12).optional();
      const music = {
        presetId: BgmPresetIdSchema.optional(),
        assetId: IdSchema.optional(),
        trackId: IdSchema.optional(),
        gainDb,
        fadeInTicks: TickSchema.nonnegative().optional(),
        fadeOutTicks: TickSchema.nonnegative().optional(),
      };
      const oneSource = (v: { presetId?: string | undefined; assetId?: string | undefined }) =>
        (v.presetId === undefined) !== (v.assetId === undefined);
      const sourceError = '底乐必须在 presetId 和 assetId 中二选一';
      const segment = TickRangeSchema.safeExtend({
        ...music,
        loop: z.boolean().default(true),
      }).refine(oneSource, sourceError);
      return z
        .strictObject({
          summary: IdSchema,
          bgm: z
            .strictObject({ ...music, loopToEnd: z.boolean().default(true) })
            .refine(oneSource, sourceError)
            .optional()
            .describe(
              '底乐 {presetId 或音频 assetId,trackId?,loopToEnd?,gainDb?,fadeInTicks?,fadeOutTicks?}。叙事可用 pulse_investigation、editorial_groove，更多见 voice-audio 的 audio.md',
            ),
          bgmSegments: z
            .array(segment)
            .min(1)
            .max(16)
            .refine((segments) => {
              // 半开区间允许首尾相接或留白，输入顺序与轨道均不改变重叠判定。
              const sorted = [...segments].sort((a, b) => a.startTick - b.startTick);
              return sorted.every((part, i) => part.startTick >= (sorted[i - 1]?.endTick ?? 0));
            }, '底乐段落不能重叠，可在段间留白')
            .optional()
            .describe(
              '与 bgm 互斥，≤16 段不重叠，可留白。每段同 bgm，必填 startTick,endTick，loop 替代 loopToEnd，默认循环',
            ),
          sfx: z
            .array(
              z.strictObject({
                sfxId: SfxPresetIdSchema,
                startTick: TickSchema.nonnegative(),
                trackId: IdSchema.optional(),
                gainDb,
              }),
            )
            .max(64)
            .optional()
            .describe(
              '音效 ≤64 条 [{sfxId,startTick,trackId?,gainDb?}]，如 marker、paper_flip、impact、riser、alert、glitch、bubble、shutter',
            ),
          audioMix: WorkAudioMixConfigSchema.optional().describe(
            '人声闪避 { duckingEnabled, duckingGainDb }',
          ),
          ...proposalOptions,
        })
        .refine((v) => !(v.bgm && v.bgmSegments), 'bgm 与 bgmSegments 互斥，只能指定一项')
        .refine(
          (v) => Boolean(v.bgm || v.bgmSegments?.length || v.sfx?.length || v.audioMix),
          '音频包装至少需要指定底乐、微音效或混音配置之一',
        );
    })(),
    output: proposedCard,
  },
  storyboard_draft: {
    input: z.strictObject({
      summary: IdSchema,
      packId: DirectorPackIdSchema.describe('风格套件，先读 style-packs 技能'),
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
                  if (
                    !isPrincipleTemplateId(visual.templateId) ||
                    hasVariableReference(visual.props)
                  )
                    return;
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
              z.strictObject({
                kind: z.literal('media'),
                assetId: IdSchema,
                sourceRange: TickRangeSchema.optional(),
                autoZoom: z.boolean().optional(),
              }),
            ]),
          }),
        )
        .min(1)
        .max(8)
        .describe(
          '1–8 幕：{ title, durationSec, narration, visual }；visual 为 { kind: "template", templateId, props }（beats 写在 props 里）、{ kind: "primitive", scene }（须含 objects 和 actions）或视频 { kind: "media", assetId }',
        ),
      ...proposalOptions,
    }),
    output: z.strictObject({
      packId: DirectorPackIdSchema,
      card: proposedCard.shape.card,
      createdMainClipIds: z.array(IdSchema),
      originalAudioWarnings,
      ...clickZoomReceipt,
      createdVoiceClipIds: z.array(IdSchema),
      totalDurationTicks: TickSchema.positive(),
      stagingScenePaths: z.array(StagingScenePathSchema),
    }),
  },
} as const;

/** 从插件导入素材或生成图片。各分支共用宿主校验和结果契约。 */
export const MediaBranches = {
  plugin: {
    input: z.strictObject({
      pluginId: IdSchema,
      itemId: IdSchema,
      autoZoom: z.boolean().optional(),
      ...optionalMediaPlacement,
    }),
    output: z.strictObject({
      assetId: IdSchema,
      kind: AssetRecordSchema.shape.kind,
      originalAudioWarnings,
      ...clickZoomReceipt,
      ...publicAssetPath,
      durationTicks: TickSchema.positive().optional(),
      deduplicated: z.boolean(),
      card: proposedCard.shape.card.optional(),
    }),
  },
  local: {
    input: z.strictObject({
      folderId: IdSchema,
      relativePath: z.string().trim().min(1),
      autoZoom: z.boolean().optional(),
      ...optionalMediaPlacement,
    }),
    output: z.strictObject({
      assetId: IdSchema,
      kind: AssetRecordSchema.shape.kind,
      originalAudioWarnings,
      ...clickZoomReceipt,
      ...publicAssetPath,
      durationTicks: TickSchema.positive().optional(),
      deduplicated: z.boolean(),
      card: proposedCard.shape.card.optional(),
    }),
  },
  generate: {
    input: z.strictObject({
      prompt: z.string().trim().min(1),
      pluginId: IdSchema.optional(),
      ...optionalMediaPlacement,
    }),
    output: z.strictObject({
      assetId: IdSchema,
      ...publicAssetPath,
      deduplicated: z.boolean(),
      thumbnail: FrameImageSchema.optional(),
      card: proposedCard.shape.card.optional(),
    }),
  },
} as const;

const exportPath = z.string().regex(/^exports\/[^\\/]+$/);
const singleLine = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, '请使用单行文本');
const coverLine = (limit: number) =>
  singleLine.refine((s) => Array.from(s).length <= limit, '最多 ' + limit + ' 字');

/** 预检作品或导出成片、字幕、封面和发布文案。各分支共用宿主校验和结果契约。 */
export const ExportBranches = {
  preflight: {
    input: z.strictObject({
      cutId: IdSchema.optional(),
      aspectRatios: z.array(AspectRatioSchema).min(1).optional(),
    }),
    output: ExportPreflightSchema,
  },
  subtitles: {
    input: z.strictObject({
      aspectRatio: AspectRatioSchema.optional(),
      cutId: IdSchema.optional(),
      format: z.enum(['srt', 'vtt']).default('srt'),
      outputPath: z.string().trim().min(1).optional(),
      bilingual: z.boolean().optional(),
    }),
    output: z.strictObject({
      outputPath: exportPath,
      format: z.enum(['srt', 'vtt']),
      cueCount: z.int().nonnegative(),
    }),
  },
  video: {
    input: z.strictObject({
      preset: ExportPresetSchema.optional(),
      cutId: IdSchema.optional(),
      /** 仅包装层使用透明 ProRes 4444；字幕默认关闭。 */
      layer: z.enum(['overlay']).optional(),
      includeSubtitles: z.boolean().optional(),
      outputPath: z.string().trim().min(1).optional(),
    }),
    output: z.strictObject({
      outputPath: exportPath,
      preflight: ExportPreflightSchema,
      verification: z
        .strictObject({
          ok: z.boolean(),
          widthPx: z.int().positive().optional(),
          heightPx: z.int().positive().optional(),
          fps: z.number().positive().optional(),
          durationSec: z.number().nonnegative().optional(),
          audioDurationSec: z.number().nonnegative().optional(),
          durationDriftMs: z.number().nonnegative().optional(),
          lufs: z.number().optional(),
          truePeakDb: z.number().optional(),
          blackSegments: z.int().nonnegative(),
          sizeBytes: z.int().positive(),
          warnings: z.array(z.string()),
        })
        .optional(),
      overlay: z
        .strictObject({
          format: z.literal('ProRes 4444 MOV'),
          encoder: z.literal('FFmpeg prores_ks'),
          alpha: z.literal('straight'),
          includeSubtitles: z.boolean(),
          estimatedBytes: z.int().positive(),
          warnings: z.array(z.string()),
        })
        .optional(),
    }),
  },
  cover: {
    input: z
      .strictObject({
        atTick: TickSchema.nonnegative().optional(),
        title: coverLine(16).optional(),
        subtitle: coverLine(24).optional(),
        aspectRatios: z
          .array(AspectRatioSchema)
          .min(1)
          .max(2)
          .refine((a) => new Set(a).size === a.length, '封面画幅不能重复')
          .default(['16:9', '9:16']),
      })
      .refine((v) => v.atTick === undefined || !!v.title, '出图时请填写封面标题'),
    output: z.union([
      z.strictObject({
        candidates: z
          .array(z.strictObject({ atTick: TickSchema.nonnegative(), reason: IdSchema }))
          .max(5),
      }),
      z.strictObject({ outputPaths: z.array(exportPath).min(1).max(2) }),
    ]),
  },
  publish_text: {
    input: z.strictObject({
      title: singleLine,
      description: z.string().trim().min(1),
      tags: z.array(singleLine),
      chapters: z
        .array(z.strictObject({ atTick: TickSchema.nonnegative(), title: singleLine }))
        .min(1, '请提供从 00:00 开始的章节'),
      cutId: IdSchema.optional(),
    }),
    output: z.strictObject({ outputPath: exportPath }),
  },
} as const;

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
    text: z.string().trim().min(1).optional(),
    takeLabel: z.string().trim().min(1).optional(),
    ...proposalOptions,
  })
  .refine(
    (p) =>
      (p.clipIds?.length === 1 && p.syncVisualTrack === undefined) ||
      (p.text === undefined && p.takeLabel === undefined),
    'text 和 takeLabel 仅适用于单句配音，请传一个 clipIds 并省略 syncVisualTrack',
  );
const clipInspection = z
  .strictObject({
    clipId: IdSchema.optional(),
    clipIds: z.array(IdSchema).min(1).max(32).optional(),
    includeAllTakes: z.boolean().default(false),
    includeWords: z.boolean().default(false),
    includeSource: z.boolean().optional(),
    includeProvenance: z.boolean().optional(),
    source: IdSchema.optional(),
  })
  .refine((p) => Boolean(p.clipId) !== Boolean(p.clipIds), '请传 clipId 或 clipIds（二选一）')
  .refine((p) => !p.source || p.includeProvenance, '按片段过滤出处请同时传 includeProvenance: true')
  .refine(
    (p) => !(p.includeSource && p.includeProvenance),
    '请分别传 includeSource: true 读采用候选源码，或 includeProvenance: true 查出处',
  );
const singleClipInspectionOutput = ClipDetails.output.extend({
  source: SceneSource.output.optional(),
  provenance: ProvenanceQuery.output.shape.matches.optional(),
});
const skillFile = z.string().regex(/^[^/\\\0]+\.md$/u, '请传 references 目录中的 Markdown 文件名');
const skillRequest = z
  .strictObject({ name: IdSchema.optional(), file: skillFile.optional() })
  .refine((p) => !p.file || p.name, '读取参考文件时请同时传 name 和 file');

/** 当前会话注册的全部核心工具。联合分支在宿主执行前严格校验。 */
export const VideoToolSchemas = {
  request_from_user: {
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
  },
  get_work_outline: {
    description:
      '读取作品概况：画幅、帧率、成片主题、轨道与片段 ID、定稿锁、读音词典、待审卡数量和用户未处理的批注。includeAssets 为 true 时附上素材、配音配置与插件。开工前先调用。',
    input: z.strictObject({ includeAssets: z.boolean().optional() }),
    output: z
      .strictObject({
        workId: IdSchema,
        title: IdSchema,
        aspectRatio: AspectRatioSchema,
        fps: RationalFpsSchema,
        /** 全片时长取解析后最晚的片段结束刻度，空时间轴为零。 */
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
        audioMix: WorkAudioMixConfigSchema.optional(),
        pronunciationDict: z.array(PronunciationRuleSchema).default([]),
        variables: z.array(WorkVariableSchema.extend({ clipIds: z.array(IdSchema) })).default([]),
        /** 当前对话中仍处于待审状态的修改卡数量。 */
        pendingCardCount: z.int().nonnegative().default(0),
        /** 仅返回本会话方案卡的简要状态，便于导演定位依赖失效和重做目标。 */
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
        /** 只公开按时间排列的前 50 条待办，圈选区域由宿主在更新时保留。 */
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
  },
  inspect_clip: {
    description:
      '查片段细节（三选一）：传 clipId/clipIds(≤32) 看候选、锁与点击（可选 includeWords/AllTakes/Source/Provenance）；传 path 读 scenes/ 源码；否则按 source 查出处。',
    input: z.union(
      [SceneSource.input, clipInspection, z.strictObject({ source: IdSchema.optional() })],
      {
        error:
          '请单独传 path 读源码，传 clipId/clipIds 查看片段，或只传 source（可省略）查出处；按片段过滤来源请传 includeProvenance: true',
      },
    ),
    output: z.union([
      SceneSource.output,
      singleClipInspectionOutput,
      z.strictObject({ clips: z.array(singleClipInspectionOutput) }),
      ProvenanceQuery.output,
    ]),
  },
  preview: {
    description:
      '看画面：frames 抽帧查排版；storyboard 抽胶片（sampleCount 2-16，strategy=review 抓每幕落点+切点+静止/PPT体检）；video 渲染≤30秒小样。传 cardId 看待审效果。',
    input: z
      .discriminatedUnion('mode', [
        PreviewBranches.frames.input.safeExtend({ mode: z.literal('frames') }),
        PreviewBranches.storyboard.input.safeExtend({ mode: z.literal('storyboard') }),
        PreviewBranches.video.input.safeExtend({ mode: z.literal('video') }),
      ])
      .refine((v) => !v.cardId || !v.planId, 'cardId 与 planId 只能指定一个'),
    output: z.union([
      PreviewBranches.frames.output,
      PreviewBranches.storyboard.output,
      PreviewBranches.video.output,
    ]),
  },
  inspect_asset: {
    description:
      '查看素材或授权目录文件：传 assetId 看图片原图或视频镜头、拼图、响度与转写；传 folderId+relativePath 读授权目录文稿或预览图片。',
    input: z
      .strictObject({
        assetId: IdSchema.optional(),
        folderId: IdSchema.optional(),
        relativePath: z.string().trim().min(1).optional(),
        retryAnalysis: z.boolean().optional(),
        frameAtSec: z
          .array(z.number().nonnegative())
          .min(1)
          .max(8)
          .optional()
          .describe('原片秒数，1–8 个'),
        include: z
          .strictObject({ words: z.boolean().optional(), keyframes: z.boolean().optional() })
          .optional()
          .describe('words（逐词时间）或 keyframes（关键帧拼图）'),
      })
      .refine(
        (v) => Boolean(v.assetId) !== Boolean(v.folderId && v.relativePath),
        '请传 assetId，或同时传 folderId 与 relativePath',
      ),
    output: z
      .strictObject({
        assetId: IdSchema.optional(),
        folderId: IdSchema.optional(),
        relativePath: z.string().optional(),
        documentText: z.string().optional(),
        truncated: z.boolean().optional(),
        path: z.union([WorkAssetPathSchema, externalFilename]).optional(),
        external: z.literal(true).optional(),
        analysis: AssetAnalysisStatusSchema,
        message: z.string().min(1).optional(),
        durationTicks: z.int().positive().optional(),
        shots: z
          .array(
            ShotSchema.safeExtend({
              quality: ShotQualitySummarySchema.optional(),
              composition: ShotCompositionSummarySchema.optional(),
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
        // 图片按原图像素报告尺寸，供导演从缩放后的 JPEG 还原布局坐标。
        image: sourceJpeg.optional(),
        imageSize: z
          .strictObject({ width: z.int().positive(), height: z.int().positive() })
          .optional(),
        contactSheet: sourceJpeg.optional(),
        sampling: z.string().optional(),
      })
      .extend({ sourceFrames: sourceFrames.optional() }),
  },
  search_assets: {
    description: '在已转写的素材里按台词搜索，返回所在素材、时间和上下文。',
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
          ...publicAssetPath,
          segmentIndex: z.int().nonnegative(),
          text: z.string(),
          before: z.string().optional(),
          after: z.string().optional(),
        }),
      ),
    }),
  },
  read_skill: {
    description:
      '读取导演技能。不传参数列出技能目录；传 name 读技能正文；同时传 file 读该技能的参考文件。',
    input: skillRequest,
    output: z.strictObject({ markdown: z.string() }),
  },
  propose_timeline_edit: {
    description:
      '用结构化命令修改时间轴：片段增删移裁拆、轨道、候选、挂靠、位置、特效、转场、成片主题、混音和读音词典，生成待审修改卡。',
    input: TimelineEditInputSchema.safeExtend(proposalOptions),
    output: proposedCard.extend({
      originalAudioWarnings,
      audioWarnings: z.array(z.string()).optional(),
      variableClips: z.array(VariableClipSchema).optional(),
      anchorWarnings: z.array(z.string()).optional(),
      ...clickZoomReceipt,
    }),
  },
  propose_scene: {
    description:
      '画面修改卡：primitive 原语加候选；template 套用舞台/原理/实拍包装（clipId 原位替换或 startTick/anchor 插入）；refresh_templates 刷新旧版模板。',
    input: z.discriminatedUnion('kind', [
      SceneBranches.primitive.input.safeExtend({ kind: z.literal('primitive') }),
      SceneBranches.template.input.safeExtend({ kind: z.literal('template') }),
      SceneBranches.refresh_templates.input.safeExtend({ kind: z.literal('refresh_templates') }),
    ]),
    output: z.union([
      SceneBranches.primitive.output,
      SceneBranches.template.output,
      SceneBranches.refresh_templates.output,
    ]),
  },
  propose_custom_scene: {
    description:
      '提交确定性画面代码并生成修改卡。runtime：html（纸卡/文档/界面首选）、canvas2d、three、svg；fileName 填纯文件名如 scene-01.ts（勿含目录）；传 clipId 加候选或 trackId+startTick 新建。',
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
      clickSound: z.boolean().default(true).describe('html 按点击自动配音效'),
      code: z.string().min(1),
      props: z
        .record(z.string(), z.json())
        .refine((p) => !hasVariableReference(p), '只有内置模板的 props 可以引用作品变量')
        .default({}),
      ...proposalOptions,
    }),
    output: z.strictObject({
      stagingPath: StagingScenePathSchema,
      card: proposedCard.shape.card,
      diagnostics: z.array(z.strictObject({ code: z.string(), message: z.string() })).optional(),
    }),
  },
  propose_narration: {
    description:
      '旁白修改卡：text 改文案/双语/词时间；align 用识别给已有音频对词时间与停顿；synthesize 合成配音（单 clipId 可带新 text；多句或 syncVisualTrack 批量合成并同步伸缩画面）。',
    input: z.discriminatedUnion('mode', [
      NarrationText.input.extend({ mode: z.literal('text') }),
      z.strictObject({
        mode: z.literal('align'),
        clipId: IdSchema,
        detectSilences: z.boolean().optional(),
        ...proposalOptions,
      }),
      NarrationSynthesisInput,
    ]),
    output: z.union([NarrationText.output, SingleNarration.output, BatchNarration.output]),
  },
  propose_auto_edit: {
    description:
      '一键剪辑：talking_head_cut 口播精剪，vlog_montage 实拍踩点 Vlog，portrait_reflow 竖屏重排，silent_pacing 静音排时，trim_capture_idles 录屏去停顿，audio_package 底乐音效闪避，storyboard_draft 风格套件粗剪。',
    input: z.discriminatedUnion('kind', [
      AutoEditBranches.talking_head_cut.input.safeExtend({ kind: z.literal('talking_head_cut') }),
      AutoEditBranches.vlog_montage.input.safeExtend({ kind: z.literal('vlog_montage') }),
      AutoEditBranches.portrait_reflow.input.safeExtend({ kind: z.literal('portrait_reflow') }),
      AutoEditBranches.silent_pacing.input.safeExtend({ kind: z.literal('silent_pacing') }),
      AutoEditBranches.trim_capture_idles.input.safeExtend({
        kind: z.literal('trim_capture_idles'),
      }),
      AutoEditBranches.audio_package.input.safeExtend({ kind: z.literal('audio_package') }),
      AutoEditBranches.storyboard_draft.input.safeExtend({ kind: z.literal('storyboard_draft') }),
    ]),
    output: z.union([
      AutoEditBranches.talking_head_cut.output,
      AutoEditBranches.vlog_montage.output,
      AutoEditBranches.portrait_reflow.output,
      AutoEditBranches.silent_pacing.output,
      AutoEditBranches.trim_capture_idles.output,
      AutoEditBranches.audio_package.output,
      AutoEditBranches.storyboard_draft.output,
    ]),
  },
  add_media: {
    description:
      '加素材进作品：source=local 从授权目录或本地库直取，plugin 从插件导入，generate 按 prompt 生图；传 clipId 或 trackId+startTick 同步入轨。',
    input: z.discriminatedUnion('source', [
      MediaBranches.local.input.safeExtend({ source: z.literal('local') }),
      MediaBranches.plugin.input.safeExtend({ source: z.literal('plugin') }),
      MediaBranches.generate.input.safeExtend({ source: z.literal('generate') }),
    ]),
    output: z.union([
      MediaBranches.local.output,
      MediaBranches.plugin.output,
      MediaBranches.generate.output,
    ]),
  },
  withdraw_change_card: {
    description:
      '撤回修改卡并写明原因。对待审卡直接撤回（status=withdrawn），不会生效；对已接受的卡生成一张待审的撤销卡（status=pending），用户接受后才真正撤销。',
    input: z.strictObject({
      cardId: IdSchema,
      reason: z.string().trim().min(1, '撤回原因不能为空').max(400),
    }),
    output: z.strictObject({
      cardId: IdSchema,
      shortId: z.string().min(1),
      status: z.enum(['withdrawn', 'pending']),
      undoOfCardId: IdSchema.optional(),
      reason: z.string().min(1),
    }),
  },
  export: {
    description:
      'kind=preflight 做导出前预检；subtitles 导出 SRT 或 VTT 字幕；video 导出 MP4，加 layer=overlay 只导出透明包装层（ProRes 4444 MOV，无声，字幕默认不含）；video、subtitles 传 cutId 按精华版导出；cover 出封面图，不传 atTick 只返回候选时刻；publish_text 写发布文案文件。用户没有要求导出文件时不要导出。',
    input: z.discriminatedUnion('kind', [
      ExportBranches.preflight.input.safeExtend({ kind: z.literal('preflight') }),
      ExportBranches.subtitles.input.safeExtend({ kind: z.literal('subtitles') }),
      ExportBranches.video.input.safeExtend({ kind: z.literal('video') }),
      ExportBranches.cover.input.safeExtend({ kind: z.literal('cover') }),
      ExportBranches.publish_text.input.safeExtend({ kind: z.literal('publish_text') }),
    ]),
    output: z.union([
      ExportBranches.preflight.output,
      ExportBranches.subtitles.output,
      ExportBranches.video.output,
      ExportBranches.cover.output,
      ExportBranches.publish_text.output,
    ]),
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
