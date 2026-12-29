import { z } from 'zod';
import { FrameImageSchema } from '../acp.js';
import { IdSchema } from '../../shared/fields.js';
import { AspectRatioSchema, FrameIndexSchema } from '../../shared/time.js';
import { LayoutIssueSchema, sec, durationSec } from './shared.js';

// 抽帧时由宿主汇总解码、转场和浏览器栅格化风险，避免影响导出预检。
const previewIssueSchema = LayoutIssueSchema.extend({
  kind: LayoutIssueSchema.shape.kind.or(
    z.enum(['media_decode_failed', 'transition_fallback', 'blurry_3d_scale']),
  ),
});

/** ACP 图片输入与模型能力必须同时可用；纯文本通道收到同一条明确说明。 */
export const IMAGE_INPUT_NOTICE =
  '当前模型看不了图片。请告诉用户，可以在「设置 → AI 导演」换一个支持看图的模型，或用文字描述界面。';

const previewPath = z.string().regex(/^\.linetest\/agent-preview\/[^\\/]+$/);
const motionEvent = z.strictObject({ atSec: sec, changedPct: z.number().min(0).max(100) });
const localFlashEvent = z.strictObject({
  atSec: sec,
  clipId: IdSchema,
  localSec: sec,
  region: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
});
const pacingWindow = z
  .strictObject({
    fromSec: sec,
    toSec: durationSec,
    meanChangedPct: z.number().min(0).max(100),
  })
  .refine(({ fromSec, toSec }) => fromSec < toSec);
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
      localFlashes: z
        .array(localFlashEvent)
        .max(12)
        .optional()
        .describe(
          '局部小区域单帧闪断（如按钮、角标或单行字闪跳 1 帧），region 为归一化中心坐标 [x, y]。',
        ),
      pacing: z
        .strictObject({
          medianChangedPct: z.number().min(0).max(100),
          quietFractionPct: z.number().min(0).max(100),
          lulls: z.array(pacingWindow).max(5),
          weakestWindows: z.array(pacingWindow).max(2),
          strongestWindow: pacingWindow.optional(),
        })
        .optional()
        .describe(
          '按约 200 ms 间隔统计的节奏冷场参考。lulls 为持续 1.2 秒以上的极低变化段，仅作复看提示，不惩罚有意的读字停顿。',
        ),
      truncated: z.boolean().optional(),
      layoutIssues: z
        .array(
          LayoutIssueSchema.omit({ region: true })
            .extend({ clipId: IdSchema, fromSec: sec, toSec: sec })
            .refine(({ fromSec, toSec }) => fromSec <= toSec),
        )
        .max(20)
        .optional()
        .describe(
          '逐帧排版检查，只查 HTML 画面。每条是连续出问题的一段，fromSec 到 toSec 按作品时间算。按 clipId 回到画面代码修正，改完对同一段再跑一次 motionCheck 确认。',
        ),
      layoutTruncated: z.literal(true).optional(),
    })
    .describe(
      '逐帧体检结果。jumps 是片段内或转场中一帧之内的大面积突变，按 clipId 和 localSec 回到画面代码修正；cuts 是没有转场的片段接口，changedPct 越大说明前后画面越接不上；localFlashes 是小区域单帧闪断；pacing 提示持续冷场与最弱节奏段。',
    ),
});

/** 事件秒数以变化后的首帧为准，变化面积按整幅画面的百分比表示。 */
export type MotionInspection = z.infer<typeof motionResult>['motion'];

const previewRegion = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .refine(
    ([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1 && y + h <= 1,
    'region 要落在画面内：[左, 上, 宽, 高]，宽高为正，左加宽、上加高都不超过 1。',
  );

/** 预览和增量复查都以投影后的作品时间为准。 */
export const previewRangeSec = z
  .tuple([sec, durationSec])
  .refine(([start, end]) => start < end, '预览起点必须早于终点');
const batchGroup = z.union([
  z.strictObject({
    rangeSec: previewRangeSec,
    sampleCount: z.int().min(2).max(16).default(5),
    region: previewRegion.optional(),
  }),
  z.strictObject({ atSec: z.array(sec).min(1).max(16), region: previewRegion.optional() }),
]);
const batch = z
  .array(batchGroup)
  .min(2)
  .max(4)
  .refine(
    (groups) =>
      groups.reduce((n, g) => n + ('atSec' in g ? g.atSec.length : g.sampleCount), 0) <= 16,
    '批量预览各组共用 16 帧，超出请拆批。',
  );

// 与实际样本一一对应，偶数个样本取中间靠后的一帧为原点。
const offsets = z.array(z.int().nullable()).min(3).max(16);
const pct = z.int().min(0).max(100);
const motionTrace = z.strictObject({
  stepPx: z.int().positive(),
  tracks: z
    .array(
      z.strictObject({
        atPct: z.tuple([pct, pct]),
        dxPx: offsets,
        dyPx: offsets,
      }),
    )
    .min(1)
    .max(2),
});

/** 选区内纹理相对中间样本的屏幕位移，右下为正。不能推断骨骼或接触状态。 */
export type MotionTrace = z.infer<typeof motionTrace>;

function aligned(trace: MotionTrace, count: number) {
  const mid = Math.floor(count / 2);
  return trace.tracks.every(({ dxPx, dyPx }) => {
    if (dxPx.length !== count || dyPx.length !== count || dxPx[mid] !== 0 || dyPx[mid] !== 0)
      return false;
    // 只允许在两端留空，不能把遮挡前后的不同目标接成同一条轨迹。
    const first = dxPx.findIndex((v) => v !== null);
    const last = dxPx.findLastIndex((v) => v !== null);
    if (first >= mid || last <= mid) return false;
    return dxPx.every(
      (x, i) => (x === null) === (dyPx[i] === null) && (x !== null || i < first || i > last),
    );
  });
}

// 每张拼图对应 frames 中连续的一段，按实际采样量切分，不能用请求数量推断短片末尾的帧数。
const sheet = z
  .strictObject({
    frameCount: z.int().positive().max(16),
    region: previewRegion.optional(),
    image: FrameImageSchema.optional(),
    motionTrace: motionTrace.optional(),
  })
  .refine(
    (g) => !g.motionTrace || Boolean(g.region && g.image && aligned(g.motionTrace, g.frameCount)),
  );

const framesResult = z
  .strictObject({
    mode: z.enum(['frames', 'storyboard', 'clip', 'range', 'batch']).optional(),
    sheets: z.array(sheet).min(2).max(4).optional(),
    imageNotice: z.literal(IMAGE_INPUT_NOTICE).optional(),
    sampleNotice: z.string().min(1).optional(),
    // 只在抽帧时回传实际投影目标。缺省为正式时间轴，不能拿正式大纲解释待审画面。
    cardId: IdSchema.optional(),
    planId: IdSchema.optional(),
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
    motionTrace: motionTrace.optional(),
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
  .refine((v) => {
    if (v.mode !== 'batch')
      return (
        !v.sheets &&
        (!v.motionTrace || Boolean(v.contactSheet && aligned(v.motionTrace, v.frames.length)))
      );
    if (v.motionTrace) return false;
    return Boolean(
      v.sheets &&
      !v.contactSheet &&
      !v.previewPath &&
      v.frames.length <= 16 &&
      v.frames.every((f) => !f.image) &&
      v.sheets.reduce((n, g) => n + g.frameCount, 0) === v.frames.length &&
      v.sheets.every((g) => Boolean(g.image) !== Boolean(v.imageNotice)),
    );
  }, '批量预览每组须对应一张图，且分组帧数要与实际帧数一致')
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
  assetId: IdSchema.describe('要对照的截图，填已导入的图片素材 ID。'),
  region: previewRegion
    .optional()
    .describe('界面在整帧的位置比例 [左,上,宽,高]，对照截图按此缩放。'),
  ignoreCamera: z.boolean().optional().describe('true 时这次对照不推镜头，看界面全貌。'),
});

/** 预览时间相对作品。待审投影只接受一种身份，避免误把单卡和整片方案叠加。 */
export const previewCanvasTool = {
  description:
    'atSec 按秒抽帧，只抽一帧时可加 compareWith 和截图对照。也可选 clipId、rangeSec [起秒,止秒] 看分镜。strategy=review 查切点，video=true 渲染最多 30 秒的 MP4 小样。motionCheck=true 配合 clipId 或 rangeSec 逐帧查跳变，HTML 画面还会查叠字、出画和光标丢失，需单独调用。',
  input: z
    .object({
      batch: batch
        .optional()
        .describe(
          '一次看 2–4 组，合计最多 16 帧。每组独立 region，选 atSec 或 rangeSec（默认 5 帧），按顺序各返回一张图。',
        ),
      motionCheck: z
        .boolean()
        .optional()
        .describe(
          '逐帧检查画面是否在一帧之内突然出现、消失或跳变。配合 clipId 或 rangeSec，按 clipId 检查时包含它和前后片段的两个接口，单次最多 30 秒，不与抽帧、分镜或视频参数同用。',
        ),
      atSec: z.array(sec).min(1).optional(),
      region: previewRegion
        .optional()
        .describe(
          '按整帧比例 [左,上,宽,高] 局部放大，先裁后缩。短时间密集取样可随图返回局部纹理位移 motionTrace。',
        ),
      compareWith: compareWith
        .optional()
        .describe(
          '和截图对照，atSec 只传一个秒数。返回一张图：左上是作品画面，右上是截图，下方是两者半透明叠在一起，用来找错位。',
        ),
      clipId: IdSchema.optional(),
      rangeSec: previewRangeSec.optional(),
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
      (v) =>
        !v.batch ||
        (v.sampleCount === defaults.sampleCount &&
          v.includeAudio &&
          v.maxEdge === defaults.maxEdge &&
          v.fps === defaults.fps &&
          ![
            v.region,
            v.clipId,
            v.atSec,
            v.rangeSec,
            v.strategy,
            v.cutId,
            v.motionCheck,
            v.video,
            v.saveOnly,
            v.compareWith,
          ].some(Boolean)),
      'batch 只与画幅和投影目标同用，时间、选区和帧数填在各组内。',
    )
    .refine(
      (v) => !v.region || !(v.video || v.motionCheck || v.compareWith),
      'region 仅用于抽帧或分镜，不能与视频、体检或截图对照混用。',
    )
    .refine(
      (v) => !v.compareWith || v.atSec?.length === 1,
      '截图对照一次只看一个时刻，atSec 只传一个秒数，例如 [1.5]。',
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
      '截图对照只能单独抽一帧，不要和 clipId、rangeSec、strategy、video、motionCheck、saveOnly、cutId 一起传。',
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
