import { z } from 'zod';
import { IdSchema, NormalizedRectSchema } from '../shared/fields.js';
import { AnchorSpecSchema } from './scene.js';
import { TickRangeSchema, TickSchema } from '../shared/time.js';

/** 画幅和素材比例不同时使用的图层填充方式。 */
export const TransformFitSchema = z.enum(['contain', 'cover', 'blur_background']);
/** 位置、宽高按画幅比例表示；允许图层部分出画，裁切框限定在源素材内。 */
export const TransformSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  rotationDegrees: z.number(),
  opacity: z.number().min(0).max(1),
  blendMode: z.enum(['normal', 'multiply', 'screen', 'overlay']),
  fit: TransformFitSchema,
  crop: NormalizedRectSchema.optional(),
});
/** 布局覆盖只存发生变化的参数，竖版不会覆盖横版的基础摆放。 */
export const AspectOverridesSchema = z.strictObject({
  '9:16': TransformSchema.partial().optional(),
});
/** 宿主给自动选位卡追加的提示，界面回退到动作摘要时也要保留。 */
export const AUTO_PLACEMENT_NOTE = '（已避开人物）';
/** 包装压住的原片内容类别，逐帧检查和竖屏重排按类别独立去重。 */
export const COMPOSITION_ISSUES = ['face_occluded', 'subject_occluded', 'text_occluded'] as const;
/** 竖屏自动重排后需要人工复核的片段或元素（含主进程帧级排版抽检对齐的遮挡/溢出/字号告警）。 */
export const PortraitReflowWarningSchema = z.strictObject({
  clipId: IdSchema,
  elementId: IdSchema.optional(),
  reason: z.enum(['overflow', 'small_text', 'cropped_media', 'overlap', 'manual_check']),
  compositionKind: z.enum(COMPOSITION_ISSUES).optional(),
  message: z.string(),
});
/** 定稿可保护整段或其中的语义元素，解锁仅限创作者手动操作。 */
export const ClipLocksSchema = z.strictObject({
  locked: z.boolean(),
  elementIds: z.array(IdSchema).refine((ids) => new Set(ids).size === ids.length),
});
const effect = {
  id: IdSchema,
  range: TickRangeSchema,
  anchor: AnchorSpecSchema.optional(),
  targetElementId: IdSchema.optional(),
};
const hexColor = z.string().regex(/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i);
/** 特效进出场缓动曲线名称。 */
export const EffectEasingSchema = z.enum(['smooth', 'snappy', 'linear']);
/** 转场运动曲线（效果与节奏解耦：平滑、利落、弹性）。 */
export const TransitionEasingSchema = z.enum(['smooth', 'snappy', 'spring']);
/** 方向性转场（推进、滑入、甩镜、擦除）的运动方向。 */
export const TransitionDirectionSchema = z.enum(['left', 'right', 'up', 'down']);

/** 电影调色目录。曝光以档计，反差与饱和度以零为中性，色偏按 RGB 顺序调整暗部。 */
export const COLOR_GRADE_PRESETS = [
  {
    id: 'coastal_film',
    label: '海风胶片',
    description: '清透青蓝与暖金高光',
    exposure: 0.12,
    contrast: 0.06,
    saturation: 0.14,
    temperature: 0.08,
    tint: [-0.022, 0.014, 0.028],
    vignette: 0.04,
  },
  {
    id: 'golden_hour',
    label: '落日余晖',
    description: '琥珀橙金暖调',
    exposure: 0.09,
    contrast: 0.02,
    saturation: 0.14,
    temperature: 0.3,
    tint: [0.022, 0.008, -0.018],
    vignette: 0.12,
  },
  {
    id: 'fuji_fresh',
    label: '日系清新',
    description: '柔和低对比青绿',
    exposure: 0.12,
    contrast: -0.08,
    saturation: -0.06,
    temperature: -0.04,
    tint: [-0.012, 0.022, 0.008],
    vignette: 0.03,
  },
  {
    id: 'cinematic_teal',
    label: '电影青橙',
    description: '胶片反差与青橙分离',
    exposure: 0,
    contrast: 0.16,
    saturation: 0.1,
    temperature: 0.25,
    tint: [-0.064, 0.048, 0.075],
    vignette: 0.2,
  },
  {
    id: 'night_glow',
    label: '夜色流光',
    description: '偏冷夜色与通透高光',
    exposure: -0.02,
    contrast: 0.14,
    saturation: 0.24,
    temperature: -0.1,
    tint: [0.008, 0.01, 0.02],
    vignette: 0.08,
  },
] as const;
/** 作品仅保存目录中的预设 ID，使各渲染入口使用相同的基础参数。 */
export const ColorGradePresetIdSchema = z.enum(COLOR_GRADE_PRESETS.map(({ id }) => id));
/** 电影调色预设的稳定标识。 */
export type ColorGradePresetId = z.infer<typeof ColorGradePresetIdSchema>;

/** 特效按数组顺序叠加，参数随种类校验，时间相对宿主片段。 */
export const EffectSpecSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...effect,
    kind: z.literal('color_grade'),
    preset: ColorGradePresetIdSchema,
    /** 强度缺省为 1，零强度保留原始像素。 */
    intensity: z.number().min(0).max(1).optional(),
    /** 微调叠加在预设参数之上，渲染前统一钳位。 */
    exposure: z.number().min(-0.5).max(0.5).optional(),
    contrast: z.number().min(-0.4).max(0.4).optional(),
    saturation: z.number().min(-0.6).max(0.6).optional(),
    temperature: z.number().min(-0.5).max(0.5).optional(),
    vignette: z.number().min(0).max(0.75).optional(),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('zoom'),
    region: NormalizedRectSchema,
    scale: z.number().positive(),
    /** 推近入场占比（0..0.5），缺省采用平滑三段式 In-Hold-Out 包络。 */
    enterFraction: z.number().min(0).max(0.5).optional(),
    /** 回拉出场占比（0..0.5），为 0 时保持推近直至片段末尾。 */
    exitFraction: z.number().min(0).max(0.5).optional(),
    easing: EffectEasingSchema.optional(),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('focus'),
    region: NormalizedRectSchema,
    dim: z.number().min(0).max(1),
    enterFraction: z.number().min(0).max(0.5).optional(),
    exitFraction: z.number().min(0).max(0.5).optional(),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('annotation'),
    shape: z.enum(['circle', 'underline', 'leader', 'highlighter', 'brace', 'stamp']),
    region: NormalizedRectSchema,
    /** 可选标注文字（适用于 stamp 印章、brace 花括号与 leader 指示线）。 */
    label: z.string().trim().min(1).max(32).optional(),
    /** 可选覆盖色（例如荧光笔暖黄或印章朱红）；缺省沿用作品成片强调色。 */
    color: hexColor.optional(),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('privacy'),
    region: NormalizedRectSchema,
    mode: z.enum(['blur', 'mask']),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('cursor'),
    smoothing: z.number().min(0).max(1),
    showClicks: z.boolean(),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('gain'),
    // 保留历史作品的有限分贝值范围，淡入淡出时长使用整数刻度。
    gainDb: z.number(),
    fadeInTicks: TickSchema.nonnegative().optional(),
    fadeOutTicks: TickSchema.nonnegative().optional(),
    /** 可选立体声声像位置（-1 全左、0 居中、1 全右），或起止过渡 `[fromPan, toPan]`。 */
    pan: z
      .union([
        z.number().min(-1).max(1),
        z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)]).readonly(),
      ])
      .optional(),
  }),
]);
/** 相邻镜头以稳定 ID 关联，独立的声音偏移刻度用于声画交错（J-cut / L-cut）。 */
export const TransitionSpecSchema = z
  .strictObject({
    id: IdSchema,
    fromClipId: IdSchema,
    toClipId: IdSchema,
    kind: z.enum([
      'cut',
      'fade',
      'push',
      'slide',
      'wipe',
      'semantic_morph',
      'zoom_dissolve',
      'dip_black',
      'dip_white',
      'light_leak',
      'whip_pan',
      'blur_dissolve',
      'film_flash',
      'zoom_through',
      'coarse_cut',
      'split_seam',
      'moving_bands',
    ]),
    durationTicks: TickSchema.nonnegative(),
    /** 定向转场方向（推进、滑入和甩镜缺省向左，擦除缺省自左向右）。 */
    direction: TransitionDirectionSchema.optional(),
    /** 可选转场节奏曲线（smooth/snappy/spring）；省略按转场默认手感。 */
    easing: TransitionEasingSchema.optional(),
    audioOffsetTicks: TickSchema.optional(),
    soundAssetId: IdSchema.optional(),
  })
  .refine((t) => t.fromClipId !== t.toClipId, '转场需要两个不同片段');
/** 画面图层基础变换。 */
export type Transform = z.infer<typeof TransformSchema>;
/** 片段层和元素层的锁。 */
export type ClipLocks = z.infer<typeof ClipLocksSchema>;
/** 可独立寻址的片段特效。 */
export type EffectSpec = z.infer<typeof EffectSpecSchema>;
/** 按语义 ID 连接的转场。 */
export type TransitionSpec = z.infer<typeof TransitionSpecSchema>;

/** 特效缓动名称。 */
export type EffectEasing = z.infer<typeof EffectEasingSchema>;
/** 转场节奏曲线名称。 */
export type TransitionEasing = z.infer<typeof TransitionEasingSchema>;
/** 方向性转场方向。 */
export type TransitionDirection = z.infer<typeof TransitionDirectionSchema>;
/** 仅保存在竖屏布局中的变换覆盖。 */
export type AspectOverrides = z.infer<typeof AspectOverridesSchema>;
/** 竖屏布局自动调整产生的复核提示。 */
export type PortraitReflowWarning = z.infer<typeof PortraitReflowWarningSchema>;
