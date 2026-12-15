import { z } from 'zod';
import { haveUniqueIds, IdSchema } from '../shared/fields.js';
import { TickSchema } from '../shared/time.js';
import {
  hasVariableReference,
  resolveVariableFields,
  VariableReferenceSchema,
  type WorkVariable,
} from '../shared/variables-schema.js';
import {
  buildPrimitiveObjectSchema,
  literalParams,
  PackWidgetSchema,
  type PackWidget,
} from './scene-objects.js';

export { PackWidgetSchema, type PackWidget };

/** 动作、特效或片段挂靠到具名节点或旁白词，负偏移表示提前进入。 */
export const AnchorSpecSchema = z.strictObject({
  targetClipId: IdSchema,
  cueId: IdSchema,
  offsetTicks: TickSchema,
});
/** 稳定的词或节点引用。 */
export type AnchorSpec = z.infer<typeof AnchorSpecSchema>;

const boundObject = buildPrimitiveObjectSchema(VariableReferenceSchema);
/** 带作品变量引用的可持久化原语对象。明确输入输出类型，避免工具声明重复展开全部原语。 */
export interface PrimitiveObjectContract extends z.ZodDiscriminatedUnion<
  typeof boundObject.options,
  'kind'
> {
  readonly options: typeof boundObject.options;
}
/** 按 kind 校验作品原语对象。 */
export const PrimitiveObjectSchema: PrimitiveObjectContract = boundObject;
const literalObjects = z.array(buildPrimitiveObjectSchema(z.never()));
/** 经过整字段替换和原类型校验的画面对象，可直接准备布局。 */
export type ResolvedPrimitiveObject = z.infer<typeof literalObjects>[number];

/** 按当前作品快照固化原语字段，不将引用传给布局、分词或绘制代码。 */
export function resolvePrimitiveObjects(
  objects: readonly unknown[],
  variables: readonly WorkVariable[] | undefined,
): ResolvedPrimitiveObject[] {
  const input = hasVariableReference(objects)
    ? resolveVariableFields(objects, variables, 'objects')
    : objects;
  const result = literalObjects.safeParse(input, { error: z.locales.zhCN().localeError });
  if (!result.success) {
    throw new Error(
      result.error.issues
        .map(
          (issue) =>
            'objects' +
            issue.path
              .map((k) => (typeof k === 'number' ? '[' + k + ']' : '.' + String(k)))
              .join('') +
            '：' +
            issue.message,
        )
        .join('；'),
    );
  }
  return result.data;
}

/** 一个带语义 ID 的技术图形或文字组件。 */
export type PrimitiveObject = z.infer<typeof boundObject>;

/** 定时动作的起点可以是本片段内的刻度，也可以是跨片段语义锚点。 */
export const ActionTimingSchema = z.union([
  z.strictObject({ atTick: TickSchema.nonnegative() }),
  z.strictObject({ anchor: AnchorSpecSchema }),
]);

/** 语义动作作用于稳定元素 ID，允许以词或节点驱动。 */
export const SemanticActionSchema = z.strictObject({
  id: IdSchema,
  targetId: IdSchema,
  kind: z.enum([
    'enqueue',
    'fill',
    'highlight',
    'connect',
    'compare',
    'step',
    'count',
    'decompose',
  ]),
  timing: ActionTimingSchema,
  durationTicks: TickSchema.nonnegative(),
  params: literalParams,
});

/** 内置及扩展原语候选的完整描述，同一场景内动作必须能找到目标元素。 */
export const PrimitiveSceneSchema = z
  .strictObject({
    kind: z.literal('primitive_scene'),
    objects: z.array(PrimitiveObjectSchema).refine(haveUniqueIds),
    actions: z.array(SemanticActionSchema).refine(haveUniqueIds),
  })
  .refine((scene) => {
    const ids = new Set(scene.objects.map((obj) => obj.id));
    return scene.actions.every((action) => ids.has(action.targetId));
  }, '动作目标必须引用本场景元素');

/** 待准备的场景描述，可序列化为作品 JSON。 */
export type PrimitiveScene = z.infer<typeof PrimitiveSceneSchema>;
/** 原语的具名动作及起止时机。 */
export type SemanticAction = z.infer<typeof SemanticActionSchema>;
/** 动作的相对刻度或语义锚点。 */
export type ActionTiming = z.infer<typeof ActionTimingSchema>;
