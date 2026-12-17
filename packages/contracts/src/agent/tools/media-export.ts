import { z } from 'zod';
import { FrameImageSchema } from '../acp.js';
import { ExportPresetSchema } from '../config.js';
import { IdSchema } from '../../shared/fields.js';
import { AspectRatioSchema, TickSchema } from '../../shared/time.js';
import { AssetRecordSchema } from '../../work/provenance.js';
import {
  clickZoomReceipt,
  ExportPreflightSchema,
  optionalMediaPlacement,
  originalAudioWarnings,
  proposedCard,
  publicAssetPath,
} from './shared.js';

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
      aspectRatio: AspectRatioSchema.optional().describe(
        '顶层快捷画幅（16:9 / 9:16），无需手写完整 preset',
      ),
      resolution: z
        .enum(['720p', '1080p', '4k'])
        .optional()
        .describe('顶层快捷清晰度，缺省按作品默认 1080p'),
      fps: z
        .union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)])
        .optional()
        .describe('顶层快捷帧率，缺省沿用作品帧率'),
      normalizeLoudness: z.boolean().optional(),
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
