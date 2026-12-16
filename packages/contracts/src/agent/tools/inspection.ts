import { z } from 'zod';
import {
  AssetAnalysisStatusSchema,
  ShotCompositionSummarySchema,
  ShotQualitySummarySchema,
  ShotSchema,
  StoredAudioAnalysisSchema,
} from '../../media/analysis.js';
import { CaptureClickSchema } from '../../media/capture.js';
import { RecognitionEngineSchema, RecognitionWordSchema } from '../../media/recognition.js';
import { SpeechProfileSummarySchema } from '../../media/speech.js';
import { haveUniqueIds, IdSchema, WorkAssetPathSchema } from '../../shared/fields.js';
import { TickRangeSchema } from '../../shared/time.js';
import { AssetRecordSchema, ProvenanceSpecSchema } from '../../work/provenance.js';
import { PrimitiveSceneSchema } from '../../work/scene.js';
import { ClipSchema, TakeSchema } from '../../work/work.js';
import {
  customSceneSourcePath,
  externalFilename,
  MediaPluginPublicSummarySchema,
  originalAudio,
  publicAssetPath,
  publicLocation,
  sourceJpeg,
} from './shared.js';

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

/** 旧回执只有 range；新工具一律附上秒数。极短片段舍入后可为零，编辑始终使用整数 range。 */
export const clipSeconds = {
  startSeconds: z.number().nonnegative().optional(),
  endSeconds: z.number().nonnegative().optional(),
  durationSeconds: z.number().nonnegative().optional(),
};

/** 片段及当前采用候选的详情。 */
export const ClipDetails = {
  input: z.strictObject({
    clipId: IdSchema,
    includeAllTakes: z.boolean().default(false),
    includeWords: z.boolean().default(false),
  }),
  output: z.strictObject({
    clip: ClipSchema.safeExtend({
      ...clipSeconds,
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

export const clipInspectionInput = z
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

export const singleClipInspectionOutput = ClipDetails.output.extend({
  source: SceneSource.output.optional(),
  provenance: ProvenanceQuery.output.shape.matches.optional(),
});

export const inspectAssetTool = {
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
      image: sourceJpeg.optional(),
      imageSize: z
        .strictObject({ width: z.int().positive(), height: z.int().positive() })
        .optional(),
      contactSheet: sourceJpeg.optional(),
      sampling: z.string().optional(),
    })
    .extend({ sourceFrames: sourceFrames.optional() }),
};

export const searchAssetsTool = {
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
};
