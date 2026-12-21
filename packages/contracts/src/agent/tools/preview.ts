import { z } from 'zod';
import { FrameImageSchema } from '../acp.js';
import { IdSchema } from '../../shared/fields.js';
import { AspectRatioSchema, FrameIndexSchema } from '../../shared/time.js';
import { LayoutIssueSchema, sec, durationSec } from './shared.js';

// 素材占位由宿主在解码后报告，不属于纯画面运行时的排版问题。
const previewIssueSchema = LayoutIssueSchema.extend({
  kind: LayoutIssueSchema.shape.kind.or(z.enum(['media_decode_failed', 'transition_fallback'])),
});

/** ACP 图片输入与模型能力必须同时可用；纯文本通道收到同一条明确说明。 */
export const IMAGE_INPUT_NOTICE =
  '当前模型看不了图片。请告诉用户，可以在「设置 → AI 导演」换一个支持看图的模型，或用文字描述界面。';

const previewPath = z.string().regex(/^\.linetest\/agent-preview\/[^\\/]+$/);
const motionEvent = z.strictObject({ atSec: sec, changedPct: z.number().min(0).max(100) });
// 体检独占低分辨率窗口，不能把检测用的小图当作高清分镜返回。
const motionResult = z.strictObject({
  motion: z
    .strictObject({
      rangeSec: z.tuple([sec, durationSec]).refine(([start, end]) => start < end),
      fps: z.number().positive(),
      checkedFrames: z.int().positive(),
      elapsedMs: z.number().nonnegative(),
      jumps: z.array(motionEvent.extend({ clipId: IdSchema, localSec: sec })),
      cuts: z.array(motionEvent.extend({ fromClipId: IdSchema, toClipId: IdSchema })),
      truncated: z.boolean().optional(),
    })
    .describe(
      '逐帧体检结果。jumps 是片段内或转场中一帧之内的大面积突变，按 clipId 和 localSec 回到画面代码修正；cuts 是没有转场的片段接口，changedPct 越大说明前后画面越接不上；除非两帧本来就是同一个镜头，否则给后一段加 transitionIn。',
    ),
});

/** 事件秒数以变化后的首帧为准，变化面积按整幅画面的百分比表示。 */
export type MotionInspection = z.infer<typeof motionResult>['motion'];

const framesResult = z
  .strictObject({
    mode: z.enum(['frames', 'storyboard', 'clip', 'range']).optional(),
    imageNotice: z.literal(IMAGE_INPUT_NOTICE).optional(),
    sampleNotice: z.string().min(1).optional(),
    templateNotice: z.string().min(1).optional(),
    aspectRatio: AspectRatioSchema.optional(),
    previewPath: previewPath.optional(),
    frames: z
      .array(
        z.strictObject({
          frameIndex: FrameIndexSchema,
          timeSec: z.number().nonnegative(),
          image: FrameImageSchema.optional(),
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
  })
  .refine(
    (v) =>
      v.imageNotice
        ? !v.contactSheet && v.frames.every((f) => !f.image)
        : Boolean(v.previewPath || v.contactSheet || (v.mode && v.mode !== 'frames')) ||
          v.frames.every((f) => f.image !== undefined),
    '抽帧结果必须包含拼图、逐帧图像或预览路径',
  );

const videoResult = z.strictObject({
  previewPath,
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
});

// ACP 桥与宿主会重复解析同一请求，第二次解析可见第一次补齐的默认值。
const defaults = { sampleCount: 9, maxEdge: 640, fps: 15 };

const compareWith = z.strictObject({
  assetId: IdSchema.describe('已登记的截图图片素材 ID。'),
  region: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .refine(
      ([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1 && y + h <= 1,
      'region 必须在画布内，宽高须大于 0。',
    )
    .optional()
    .describe(
      '界面窗口 [左, 上, 宽, 高]，按画布比例填写。截图缩放至窗口，叠加图只看窗口。省略时按整帧等比适配并留边。',
    ),
  ignoreCamera: z.boolean().optional().describe('仅本次对照忽略 HTML 画面的 camera，显示全景。'),
});

/** 预览时间相对作品。待审投影只接受一种身份，避免误把单卡和整片方案叠加。 */
export const previewCanvasTool = {
  description:
    'atSec 按秒抽帧，单帧可用 compareWith 对照截图。也可选 clipId、rangeSec [起秒,止秒] 看分镜。strategy=review 查切点，video=true 渲染最多 30 秒的 MP4 小样。motionCheck=true 配合 clipId 或 rangeSec 逐帧查跳变，需单独调用。',
  input: z
    .object({
      motionCheck: z
        .boolean()
        .optional()
        .describe(
          '逐帧检查画面是否在一帧之内突然出现、消失或跳变。配合 clipId 或 rangeSec，按 clipId 检查时包含它和前后片段的两个接口，单次最多 30 秒，不与抽帧、分镜或视频参数同用。',
        ),
      atSec: z.array(sec).min(1).optional(),
      compareWith: compareWith
        .optional()
        .describe('配合 atSec: [秒数] 返回一张图。左上为作品帧，右上为截图，下方为 50% 叠加。'),
      clipId: IdSchema.optional(),
      rangeSec: z
        .tuple([sec, durationSec])
        .refine(([start, end]) => start < end, '预览起点必须早于终点')
        .optional(),
      sampleCount: z.int().min(2).default(defaults.sampleCount),
      strategy: z.enum(['uniform', 'review']).optional(),
      video: z.boolean().default(false),
      maxEdge: z.int().min(320).max(960).default(defaults.maxEdge),
      fps: z.int().min(10).max(30).default(defaults.fps),
      includeAudio: z.boolean().default(true),
      cutId: IdSchema.optional(),
      saveOnly: z.boolean().default(false),
      aspectRatio: AspectRatioSchema.optional(),
      cardId: IdSchema.optional(),
      planId: IdSchema.optional(),
    })
    .refine(
      (v) => !v.compareWith || v.atSec?.length === 1,
      '截图对照请用 atSec 指定一个时刻，如 [1.5]。',
    )
    .refine(
      (v) =>
        !v.compareWith ||
        !(
          v.motionCheck ||
          v.video ||
          v.clipId ||
          v.rangeSec ||
          v.strategy ||
          v.saveOnly ||
          v.cutId
        ),
      '截图对照只能用于单帧抽检，请与分镜、体检和视频预览分开调用。',
    )
    .refine(
      (v) => !v.motionCheck || Boolean(v.clipId) !== Boolean(v.rangeSec),
      '体检请选择 clipId 或 rangeSec 其中一项',
    )
    .refine(
      (v) =>
        !v.motionCheck ||
        (!v.atSec &&
          !v.video &&
          !v.strategy &&
          !v.cutId &&
          !v.saveOnly &&
          v.includeAudio &&
          v.sampleCount === defaults.sampleCount &&
          v.maxEdge === defaults.maxEdge &&
          v.fps === defaults.fps),
      '体检与抽帧、分镜或视频预览需要分两次调用',
    )
    .refine((v) => !v.cardId || !v.planId, 'cardId 与 planId 只能指定一个')
    .refine(
      (v) => !v.video || !v.rangeSec || v.rangeSec[1] - v.rangeSec[0] <= 30,
      '视频小样最多 30 秒',
    ),
  output: z.union([framesResult, videoResult, motionResult]),
};
