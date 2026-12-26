import { z } from 'zod';
import { AbsolutePathSchema } from '../config.js';
import {
  AssetAnalysisStatusSchema,
  AssetUnderstandingSchema,
  VisualNoteSchema,
  ShotCompositionSummarySchema,
  ShotQualitySummarySchema,
  ShotSchema,
  StoredAudioAnalysisSchema,
} from '../../media/analysis.js';
import { FrameImageSchema } from '../acp.js';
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
  sec,
  durationSec,
  nonblank,
  publicLocation,
  sourceJpeg,
} from './shared.js';

/** 全局出处和片段内出处使用相同投影，避免联合检索时丢失片段身份。 */
export const provenanceMatches = z.array(
  z.strictObject({ clipId: IdSchema, provenance: ProvenanceSpecSchema }),
);
/** 仅返回作品中的已发布或待审画面源码。 */
export const sceneSource = z.strictObject({ path: customSceneSourcePath, source: z.string() });

/** 旧回执只有 range；新工具一律附上秒数。极短片段舍入后可为零，编辑始终使用整数 range。 */
export const clipSeconds = {
  startSeconds: z.number().nonnegative().optional(),
  endSeconds: z.number().nonnegative().optional(),
  durationSeconds: z.number().nonnegative().optional(),
};

/** 片段及当前采用候选的详情。 */
export const singleClipInspectionOutput = z.strictObject({
  source: sceneSource.optional(),
  provenance: provenanceMatches.optional(),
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
});

/** 作品素材及服务的公开摘要。 */
export const assetInventory = z.strictObject({
  assets: z.array(
    AssetRecordSchema.extend({
      location: publicLocation,
      /** 仅面向本机外接 ACP 暴露的经核验磁盘绝对路径，供模型自有分析工具只读访问。 */
      localPath: AbsolutePathSchema.optional(),
      durationSec: sec.optional(),
      imageSize: AssetUnderstandingSchema.shape.imageSize,
      visualNote: VisualNoteSchema.optional(),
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
  /** 当前作品授权目录及全局素材库的可读文件列表，可按相对路径导入或读文稿。 */
  authorizedFolders: z
    .array(
      z.strictObject({
        id: IdSchema,
        name: z.string(),
        /** 仅面向本机外接 ACP 暴露的已授权目录或单文稿真实绝对路径。 */
        path: AbsolutePathSchema.optional(),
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
    /** 仅按可用配置档的公开摘要给导演提供配音建议。 */
    hint: z.string().optional(),
  }),
  /** ACP 仅能获取严格脱敏的语音配置摘要，凭据与自定义请求参数一律拒绝。 */
  speechProfiles: z.array(SpeechProfileSummarySchema).default([]),
  activeSpeechProfileId: IdSchema.nullable().default(null),
  /** 已登记的素材源插件（本地素材库、Pexels 等）公开状态摘要，不含任何密钥。 */
  mediaSources: z.array(MediaPluginPublicSummarySchema).default([]),
  /** 已登记的生成式媒体插件（图片生成等）公开状态摘要，不含任何密钥。 */
  generativePlugins: z.array(MediaPluginPublicSummarySchema).default([]),
});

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

const rangeSec = z
  .strictObject({ inSec: sec, outSec: durationSec })
  .refine((r) => r.inSec < r.outSec, '素材入点必须早于出点');
const mediaDetails = z.strictObject({
  assetId: IdSchema.optional(),
  kind: AssetRecordSchema.shape.kind.optional(),
  folderId: IdSchema.optional(),
  relativePath: z.string().optional(),
  documentText: z.string().optional(),
  truncated: z.boolean().optional(),
  path: z.union([WorkAssetPathSchema, externalFilename]).optional(),
  external: z.literal(true).optional(),
  /** 仅面向本机外接 ACP 暴露的经核验原件磁盘绝对路径。 */
  localPath: AbsolutePathSchema.optional(),
  analysis: AssetAnalysisStatusSchema,
  message: z.string().min(1).optional(),
  durationTicks: z.int().positive().optional(),
  durationSec: sec.optional(),
  composition: ShotCompositionSummarySchema.optional(),
  visualNote: VisualNoteSchema.optional(),
  cleanSegments: z.array(rangeSec.safeExtend({ text: z.string() })).optional(),
  shots: z
    .array(
      ShotSchema.safeExtend({
        usableRangesSec: z.array(rangeSec).optional(),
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
  imageSize: z.strictObject({ width: z.int().positive(), height: z.int().positive() }).optional(),
  contactSheet: sourceJpeg.optional(),
  sampling: z.string().optional(),
  sourceFrames: sourceFrames.optional(),
});

const mediaLocation = {
  assetId: IdSchema,
  path: WorkAssetPathSchema.optional(),
  externalFileName: externalFilename.optional(),
  localPath: AbsolutePathSchema.optional(),
};
const mediaMatches = z.strictObject({
  transcribed: z.int().nonnegative(),
  total: z.int().nonnegative(),
  coverage: z.string(),
  matches: z.array(
    z.strictObject({
      ...mediaLocation,
      matchKind: z.enum(['transcript', 'visual_note']).default('transcript'),
      shotIndex: z.int().nonnegative().optional(),
      segmentIndex: z.int().nonnegative().optional(),
      inSec: sec,
      outSec: sec,
      text: z.string(),
      before: z.string().optional(),
      after: z.string().optional(),
    }),
  ),
});

const importedMedia = z.strictObject({
  ...mediaLocation,
  kind: AssetRecordSchema.shape.kind.optional(),
  durationSec: durationSec.optional(),
  deduplicated: z.boolean(),
  thumbnail: FrameImageSchema.optional(),
});

const noteInput = VisualNoteSchema.strip();
const importItemSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('local'),
    folderId: IdSchema.describe(
      '授权素材文件夹的 ID，或参考图文件夹 referenceFolder 的 folderId。',
    ),
    relativePath: nonblank,
  }),
  z.object({ source: z.literal('plugin'), pluginId: IdSchema, itemId: IdSchema }),
  z.object({ source: z.literal('generate'), prompt: nonblank, pluginId: IdSchema.optional() }),
]);
const importBatch = z.array(importItemSchema).min(1).max(8);

/** 素材时间均相对原件。导入只登记素材，投放到时间轴另走修改卡。 */
export const inspectMediaTool = {
  description:
    'assetId 查素材、抽原片帧、取 localPath 或写场记；folderId + relativePath 读授权文稿或查文件 localPath；query 搜台词和场记；importFrom 导入本地/referenceFolder 图视音频或生图入库（数组支持 1–8 项）。',
  input: z
    .object({
      assetId: IdSchema.optional(),
      folderId: IdSchema.optional(),
      relativePath: nonblank.optional(),
      framesAtSec: z.array(sec).min(1).max(8).optional().describe('原片秒数，1–8 个'),
      includeWords: z.boolean().optional(),
      includeContactSheet: z.boolean().optional(),
      retryAnalysis: z.boolean().optional(),
      visualNote: noteInput.optional(),
      shotNotes: z.record(z.string(), noteInput).optional(),
      query: nonblank.optional(),
      assetIds: z.array(IdSchema).optional(),
      limit: z.int().min(1).max(100).default(20),
      importFrom: z
        .union([
          importItemSchema,
          importBatch,
          z.object({ source: z.literal('batch'), items: importBatch }),
        ])
        .optional(),
    })
    .refine(
      (v) => v.assetId || (v.folderId && v.relativePath) || v.query || v.importFrom,
      '请指定素材、授权目录和相对路径、搜索词或导入来源',
    ),
  output: z.union([
    mediaDetails,
    mediaMatches,
    importedMedia,
    z.strictObject({ items: z.array(importedMedia).min(1).max(8) }),
  ]),
};
