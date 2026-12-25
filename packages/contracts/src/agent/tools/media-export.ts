import { z } from 'zod';
import { ExportPresetSchema } from '../config.js';
import { IdSchema } from '../../shared/fields.js';
import { AspectRatioSchema } from '../../shared/time.js';
import { ExportPreflightSchema, nonblank, sec } from './shared.js';

const exportPath = z.string().regex(/^exports\/[^\\/]+$/);
const singleLine = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, '请使用单行文本');
const coverSubtitle = singleLine.refine((s) => Array.from(s).length <= 24, '封面副标题最多 24 字');

const subtitleFormat = z.enum(['srt', 'vtt']);
const jobFields = { jobId: z.uuid(), durationSec: sec };
const videoResult = z.strictObject({
  ...jobFields,
  status: z.literal('completed'),
  outputPath: exportPath,
  preflight: ExportPreflightSchema,
  verification: z
    .strictObject({
      ok: z.boolean(),
      widthPx: z.int().positive().optional(),
      heightPx: z.int().positive().optional(),
      fps: z.number().positive().optional(),
      /** 主视频流的实际秒数。外层 durationSec 仍为任务计划时长。 */
      durationSec: z.number().nonnegative().optional(),
      /** 主音频流的实际秒数，无音轨或测量失败时省略。 */
      audioDurationSec: z.number().nonnegative().optional(),
      /** 音频流与视频流时长的绝对差（毫秒），任一未测得时省略。 */
      durationDriftMs: z.number().nonnegative().optional(),
      lufs: z.number().optional(),
      truePeakDb: z.number().optional(),
      /** 视频流色彩标记是否符合有限范围 Rec.709（仅 H.264 探测成功时上报）。 */
      colorTagsOk: z.boolean().optional(),
      /** 立体声折叠为单声道时的最大功率衰减（dB，越大越易在手机外放丢声）。 */
      monoFoldDropDb: z.number().nonnegative().optional(),
      /** 片尾最后 50 ms 的最大采样电平（dBFS），用于识别未淡出硬切。 */
      tailPeakDb: z.number().optional(),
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
});

/** 封面仅在选定秒数时出图。章节用作品秒数，宿主负责按成片范围校验。 */
export const exportWorkTool = {
  description:
    'kind=preflight 预检。video 成片在后台导出并立即返回 jobId，之后用 kind=status 加 jobId 反复查询，直到 completed 拿到文件或 failed、cancelled。subtitles 字幕、cover 封面（省略 atSec 只列候选）和 publish_text 文案（标题、描述、标签和章节）直接返回。',
  input: z
    .object({
      kind: z
        .enum(['video', 'status', 'preflight', 'subtitles', 'cover', 'publish_text'])
        .default('video'),
      jobId: z.uuid().optional(),
      waitSec: z.int().min(0).max(30).optional().describe('查询最多等待 30 秒，传 0 立即返回。'),
      preset: ExportPresetSchema.strip()
        .extend({ fps: ExportPresetSchema.shape.fps.strip() })
        .optional(),
      aspectRatio: AspectRatioSchema.optional(),
      resolution: z.enum(['720p', '1080p', '4k']).optional(),
      fps: z.literal([24, 25, 30, 60]).optional(),
      compact: z
        .boolean()
        .optional()
        .describe('用户需要小体积 MP4 时开启。保留所选分辨率和帧率，画面细节可能减少。'),
      motionBlur: z
        .boolean()
        .optional()
        .describe(
          '默认开启，快速移动、推拉和转场会带自然拖影。只有用户明确要求关闭运动模糊时才传 false。',
        ),
      normalizeLoudness: z
        .boolean()
        .optional()
        .describe('默认开启，按发布标准统一整片响度。只有用户明确要求保留原始响度时才传 false。'),
      cutId: IdSchema.optional(),
      layer: z.enum(['overlay']).optional(),
      includeSubtitles: z.boolean().optional(),
      outputPath: nonblank.optional(),
      aspectRatios: z.array(AspectRatioSchema).min(1).optional(),
      format: subtitleFormat.optional(),
      bilingual: z.boolean().optional(),
      atSec: sec.optional(),
      title: singleLine.optional(),
      subtitle: coverSubtitle.optional(),
      description: nonblank.optional(),
      tags: z.array(singleLine).optional(),
      chapters: z
        .array(z.object({ atSec: sec, title: singleLine }))
        .min(1)
        .optional(),
    })
    .superRefine((v, ctx) => {
      if (
        ((v.kind !== 'video' && v.kind !== 'preflight') || v.layer) &&
        (v.compact ?? v.preset?.compact)
      )
        ctx.addIssue({ code: 'custom', path: ['compact'], message: '小体积仅适用于 MP4 成片' });
      if (v.kind === 'status' && !v.jobId)
        ctx.addIssue({ code: 'custom', path: ['jobId'], message: '查询导出需要任务编号' });
      if (v.kind !== 'status' && (v.jobId !== undefined || v.waitSec !== undefined))
        ctx.addIssue({ code: 'custom', message: '只有查询导出可以传 jobId 和 waitSec' });
    })
    .superRefine((v, ctx) => {
      if (v.kind === 'cover') {
        if (v.atSec !== undefined && !v.title)
          ctx.addIssue({ code: 'custom', path: ['title'], message: '出图时请填写封面标题' });
        if (v.title && Array.from(v.title).length > 16)
          ctx.addIssue({ code: 'custom', path: ['title'], message: '封面标题最多 16 字' });
        if (v.aspectRatios && new Set(v.aspectRatios).size !== v.aspectRatios.length)
          ctx.addIssue({ code: 'custom', path: ['aspectRatios'], message: '封面画幅不能重复' });
      }
      if (v.kind === 'publish_text') {
        for (const key of ['title', 'description', 'tags', 'chapters'] as const) {
          if (v[key] === undefined)
            ctx.addIssue({ code: 'custom', path: [key], message: '缺少发布文案字段' });
        }
      }
    }),
  output: z.union([
    videoResult,
    ExportPreflightSchema,
    z.strictObject({
      outputPath: exportPath,
      format: subtitleFormat,
      cueCount: z.int().nonnegative(),
    }),
    z.strictObject({
      candidates: z.array(z.strictObject({ atSec: sec, reason: IdSchema })).max(5),
    }),
    z.strictObject({ outputPaths: z.array(exportPath).min(1).max(2) }),
    z.strictObject({ outputPath: exportPath }),
    z.strictObject({ ...jobFields, status: z.literal('queued') }),
    z.strictObject({
      ...jobFields,
      status: z.literal('running'),
      progress: z.number().min(0).max(1),
      estimatedRemainingSec: sec.optional(),
    }),
    z.strictObject({ ...jobFields, status: z.literal('failed'), message: z.string() }),
    z.strictObject({ ...jobFields, status: z.literal('cancelled') }),
  ]),
};
