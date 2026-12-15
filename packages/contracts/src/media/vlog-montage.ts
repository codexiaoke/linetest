import { z } from 'zod';
import { ShotQualitySummarySchema } from './analysis.js';
import { ColorGradePresetIdSchema, TransitionSpecSchema } from '../work/composition.js';
import {
  OverlayCameraRecPropsSchema,
  OverlayChapterCardPropsSchema,
  OverlayLetterboxCaptionPropsSchema,
  OverlayPolaroidNotePropsSchema,
} from '../templates/overlay-templates.js';
import { IdSchema } from '../shared/fields.js';
import { BgmPresetIdSchema } from './speech.js';
import { TICKS_PER_SECOND, TickRangeSchema, TickSchema } from '../shared/time.js';

/** 节奏档决定无音乐时的拍速，以及各角色的默认拍数。 */
export const VlogMontagePaceSchema = z.enum(['relaxed', 'coastal_vlog', 'highlight_fast']);
/** 镜头叙事角色控制时长与入场转场，省略时按素材顺序推导。 */
export const VlogMontageRoleSchema = z.enum(['establish', 'detail', 'action', 'climax', 'closing']);
/** 转场风格只影响相邻镜头的连接方式。 */
export const VlogTransitionStyleSchema = z.enum(['clean', 'smooth', 'cinema']);

const label = (max: number) => z.string().trim().min(1).max(max);
const speed = z.number().min(0.5).max(2);
const grade = ColorGradePresetIdSchema.nullable();
// 摘要会离开宿主。除了拒绝额外字段，也拦截被误当成标题、标识或地点的本机路径。
const publicText = IdSchema.refine(
  (value) =>
    !/(?:^|\s)(?:file:\/\/|[A-Za-z]:[\\/]|[\\/]{1,2}\S|(?:\.{1,2}|~|assets|\.linetest)[\\/])/iu.test(
      value,
    ),
  '预览文字不能包含文件路径',
);

/** 地点邮戳只保存展示文字与预设位置。 */
export const VlogLocationStampSpecSchema = z.strictObject({
  location: label(20),
  timeLabel: label(16).optional(),
  caption: label(24).optional(),
  placement: z.enum(['top_left', 'top_right', 'bottom_left']).optional(),
});
/** 片名与副标题共享首镜的安全时间窗。 */
export const VlogOpeningTitleSpecSchema = z.strictObject({
  title: label(18),
  subtitle: label(36).optional(),
  meta: label(28).optional(),
  placement: z.enum(['center', 'bottom_left', 'top_left']).optional(),
});
/** 宽银幕上下黑边共用高度与透明度，覆盖整段蒙太奇。 */
export const VlogLetterboxSpecSchema = OverlayLetterboxCaptionPropsSchema.omit({
  accentColor: true,
});
/** 单镜取景框只保存显式覆盖，缺省值交给模板。 */
export const VlogCameraRecSpecSchema = OverlayCameraRecPropsSchema.omit({
  accentColor: true,
}).extend({
  timecodeOffsetSec: OverlayCameraRecPropsSchema.shape.timecodeOffsetSec.removeDefault().optional(),
  showCrosshair: OverlayCameraRecPropsSchema.shape.showCrosshair.removeDefault().optional(),
});
/** 拍立得便签的标题必填，位置和倾斜角按需覆盖。 */
export const VlogPolaroidNoteSpecSchema = OverlayPolaroidNotePropsSchema.omit({
  accentColor: true,
}).extend({
  placement: OverlayPolaroidNotePropsSchema.shape.placement.removeDefault().optional(),
  tiltDegrees: OverlayPolaroidNotePropsSchema.shape.tiltDegrees.removeDefault().optional(),
});
/** 章节卡由章节号与标题识别，单镜可覆盖展示位置。 */
export const VlogChapterCardSpecSchema = OverlayChapterCardPropsSchema.omit({
  accentColor: true,
}).extend({
  placement: OverlayChapterCardPropsSchema.shape.placement.removeDefault().optional(),
});
/** 源区间相对素材起点；调色缺省继承作品选项，显式 null 关闭。 */
export const VlogMontageClipInputSchema = z.strictObject({
  assetId: IdSchema,
  sourceRange: TickRangeSchema.optional(),
  role: VlogMontageRoleSchema.optional(),
  speed: speed.default(1),
  gentleZoom: z.boolean().optional(),
  colorGrade: grade.optional(),
  locationStamp: VlogLocationStampSpecSchema.optional(),
  cameraRec: VlogCameraRecSpecSchema.optional(),
  polaroidNote: VlogPolaroidNoteSpecSchema.optional(),
  chapterCard: VlogChapterCardSpecSchema.optional(),
  transitionKind: TransitionSpecSchema.shape.kind.optional(),
  title: label(40).optional(),
});
/** 拍点相对音乐起点，startTick 位于作品时间轴。外部音乐优先于缺省预设。 */
export const VlogMontageOptionsSchema = z
  .strictObject({
    clips: z
      .array(VlogMontageClipInputSchema)
      .min(1)
      .max(40)
      .describe('播放顺序：[{assetId,sourceRange:{startTick,endTick},role}]，单位 tick'),
    pace: VlogMontagePaceSchema.default('coastal_vlog'),
    targetDurationTicks: TickSchema.min(3 * TICKS_PER_SECOND)
      .max(180 * TICKS_PER_SECOND)
      .optional(),
    colorGrade: grade.default('coastal_film'),
    colorIntensity: z.number().min(0).max(1).default(0.85),
    transitionStyle: VlogTransitionStyleSchema.default('smooth'),
    gentleMotion: z.boolean().default(true),
    openingTitle: VlogOpeningTitleSpecSchema.optional(),
    letterbox: VlogLetterboxSpecSchema.optional(),
    bgmPresetId: BgmPresetIdSchema.nullable().optional(),
    bgmAssetId: IdSchema.optional(),
    includeOceanAmbience: z.boolean().default(true),
    includeTransitionSfx: z.boolean().default(true),
    bgmGainDb: z.number().min(-30).max(14).default(8),
    ambienceGainDb: z.number().min(-36).max(6).default(-2),
    startTick: TickSchema.nonnegative().optional(),
    mainTrackId: IdSchema.optional(),
    audioTrackId: IdSchema.optional(),
    ambienceTrackId: IdSchema.optional(),
    overlayTrackId: IdSchema.optional(),
  })
  .refine((o) => !(o.bgmAssetId && o.bgmPresetId), {
    path: ['bgmPresetId'],
    message: '外部音乐与底乐预设只能选择一项',
  })
  .overwrite((o) =>
    o.bgmPresetId === undefined && !o.bgmAssetId ? { ...o, bgmPresetId: 'coastal_breeze' } : o,
  );

/** 预览只公开标识、展示名与剪辑参数；转场属于进入该镜头的切点。 */
export const VlogMontagePreviewClipSchema = z.strictObject({
  index: z.int().nonnegative(),
  assetId: publicText,
  title: publicText,
  role: VlogMontageRoleSchema,
  sourceRange: TickRangeSchema,
  timelineRange: TickRangeSchema,
  speed,
  colorGrade: grade,
  gentleZoom: z.boolean(),
  transitionKind: TransitionSpecSchema.shape.kind.nullable(),
  locationLabel: publicText.optional(),
});
/** 主画首尾为作品绝对刻度；没有音乐拍速证据时 bpm 为 null。 */
export const VlogMontagePreviewSchema = z.strictObject({
  clipCount: z.int().min(1).max(40),
  totalDurationTicks: TickSchema.positive(),
  startTick: TickSchema.nonnegative(),
  endTick: TickSchema.positive(),
  bpm: z.number().positive().nullable(),
  beatSynced: z.boolean(),
  colorGrade: grade,
  transitionCount: z.int().nonnegative(),
  overlayCount: z.int().nonnegative(),
  bgmLabel: publicText.nullable(),
  ambienceEnabled: z.boolean(),
  clips: z.array(VlogMontagePreviewClipSchema).min(1).max(40),
  // 只列出显式入出点与疑似废片的交集，仍按素材本地刻度表示。
  qualityWarnings: z
    .array(
      z.strictObject({
        assetId: publicText,
        sourceRange: TickRangeSchema,
        issues: ShotQualitySummarySchema.shape.issues,
      }),
    )
    .optional(),
});

/** 规划使用的节奏档。 */
export type VlogMontagePace = z.infer<typeof VlogMontagePaceSchema>;
/** 规划使用的镜头角色。 */
export type VlogMontageRole = z.infer<typeof VlogMontageRoleSchema>;
/** 相邻两镜的转场风格。 */
export type VlogTransitionStyle = z.infer<typeof VlogTransitionStyleSchema>;
/** 地点邮戳的展示文字与位置。 */
export type VlogLocationStampSpec = z.infer<typeof VlogLocationStampSpecSchema>;
/** 开场片名的展示文字与位置。 */
export type VlogOpeningTitleSpec = z.infer<typeof VlogOpeningTitleSpecSchema>;
/** 全段宽银幕黑边与可选题注。 */
export type VlogLetterboxSpec = z.infer<typeof VlogLetterboxSpecSchema>;
/** 单镜输入可省略倍速，按正常速度播放。 */
export type VlogMontageClipInput = z.input<typeof VlogMontageClipInputSchema>;
/** 已归一化的蒙太奇选项，区分未指定预设与显式关闭底乐。 */
export type VlogMontageOptions = z.infer<typeof VlogMontageOptionsSchema>;
/** 单镜的只读预览摘要。 */
export type VlogMontagePreviewClip = z.infer<typeof VlogMontagePreviewClipSchema>;
/** 整段蒙太奇的只读预览摘要。 */
export type VlogMontagePreview = z.infer<typeof VlogMontagePreviewSchema>;
