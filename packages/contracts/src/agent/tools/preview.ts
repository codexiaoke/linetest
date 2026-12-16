import { z } from 'zod';
import { FrameImageSchema } from '../acp.js';
import { IdSchema } from '../../shared/fields.js';
import { AspectRatioSchema, FrameIndexSchema } from '../../shared/time.js';
import { LayoutIssueSchema } from './shared.js';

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
        clipId: IdSchema.optional().describe('仅storyboard/video'),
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
