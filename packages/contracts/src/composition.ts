import { z } from 'zod';
import { IdSchema, NormalizedRectSchema } from './fields.js';
import { AnchorSpecSchema } from './scene.js';
import { TickRangeSchema, TickSchema } from './time.js';

/** 位置、宽高按画幅比例表示；允许图层部分出画，裁切框限定在源素材内。 */
export const TransformSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  rotationDegrees: z.number(),
  opacity: z.number().min(0).max(1),
  blendMode: z.enum(['normal', 'multiply', 'screen', 'overlay']),
  fit: z.enum(['contain', 'cover', 'blur_background']),
  crop: NormalizedRectSchema.optional(),
});
/** 布局覆盖只存发生变化的参数，竖版不会覆盖横版的基础摆放。 */
export const AspectOverridesSchema = z.strictObject({
  '9:16': TransformSchema.partial().optional(),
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
/** 特效按数组顺序叠加，参数随种类校验，时间相对宿主片段。 */
export const EffectSpecSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...effect,
    kind: z.literal('zoom'),
    region: NormalizedRectSchema,
    scale: z.number().positive(),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('focus'),
    region: NormalizedRectSchema,
    dim: z.number().min(0).max(1),
  }),
  z.strictObject({
    ...effect,
    kind: z.literal('annotation'),
    shape: z.enum(['circle', 'underline', 'leader']),
    region: NormalizedRectSchema,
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
  z.strictObject({ ...effect, kind: z.literal('gain'), gainDb: z.number() }),
]);
/** 相邻镜头以稳定 ID 关联，独立的声音偏移刻度用于声画交错。 */
export const TransitionSpecSchema = z
  .strictObject({
    id: IdSchema,
    fromClipId: IdSchema,
    toClipId: IdSchema,
    kind: z.enum(['cut', 'fade', 'push', 'slide', 'wipe', 'semantic_morph']),
    durationTicks: TickSchema.nonnegative(),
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

/** 仅保存在竖屏布局中的变换覆盖。 */
export type AspectOverrides = z.infer<typeof AspectOverridesSchema>;
