import { z } from 'zod';
import { haveUniqueIds, IdSchema } from '../shared/fields.js';
import { hasVariableReference } from '../shared/variables-schema.js';

// 无字段契约的插件参数、动作参数不参与作品绑定。
export const literalParams = z
  .record(z.string(), z.json())
  .refine((p) => !hasVariableReference(p), '此处不支持变量引用')
  .default({});

/** 扩展包元素以包和组件 ID 寻址，落盘参数仅允许 JSON。 */
export const PackWidgetSchema = z.strictObject({
  id: IdSchema,
  label: z.string().optional(),
  morphId: IdSchema.optional(),
  kind: z.literal('pack_widget'),
  packId: IdSchema,
  widgetId: IdSchema,
  params: literalParams,
});

/** 交给原语包加载的扩展元素及其已校验参数。 */
export type PackWidget = z.infer<typeof PackWidgetSchema>;

function corePrimitiveVariants<R extends z.ZodType>(ref: R) {
  const text = z.union([z.string(), ref]);
  const cell = z.union([z.string(), z.number(), ref]);
  const element = { id: IdSchema, label: text.optional(), morphId: IdSchema.optional() };
  const node = z.strictObject({ id: IdSchema, label: text });
  const edge = z.strictObject({
    id: IdSchema,
    from: IdSchema,
    to: IdSchema,
    label: text.optional(),
  });
  return [
    z.strictObject({
      ...element,
      kind: z.literal('code_stepper'),
      language: IdSchema,
      steps: z.array(text).min(1),
    }),
    z.strictObject({ ...element, kind: z.literal('terminal_box'), lines: z.array(text) }),
    z
      .strictObject({
        ...element,
        kind: z.literal('diagram_graph'),
        nodes: z.array(node).refine(haveUniqueIds),
        edges: z.array(edge).refine(haveUniqueIds),
      })
      .refine((graph) => {
        const ids = new Set(graph.nodes.map((n) => n.id));
        return graph.edges.every((e) => ids.has(e.from) && ids.has(e.to));
      }, '连线端点必须引用本图节点'),
    z.strictObject({ ...element, kind: z.literal('matrix_grid'), cells: z.array(z.array(cell)) }),
    z.strictObject({
      ...element,
      kind: z.literal('queue_track'),
      items: z.array(node).refine(haveUniqueIds),
    }),
    z.strictObject({ ...element, kind: z.literal('callout_card'), title: text, body: text }),
    z.strictObject({ ...element, kind: z.literal('math_formula'), latex: text }),
  ] as const;
}

function dataPrimitiveVariants<R extends z.ZodType>(ref: R) {
  const text = z.union([z.string(), ref]);
  const amount = z.union([z.number(), ref]);
  const cell = z.union([z.string(), z.number(), ref]);
  const element = { id: IdSchema, label: text.optional(), morphId: IdSchema.optional() };
  return [
    z.strictObject({
      ...element,
      kind: z.literal('data_chart'),
      chartType: z.enum(['bar', 'line', 'scatter', 'waffle']),
      title: text,
      unit: text.optional(),
      items: z
        .array(
          z.strictObject({
            id: IdSchema,
            label: text,
            value: amount,
            secondaryValue: amount.optional(),
            badge: text.optional(),
            highlight: z.boolean().optional(),
          }),
        )
        .min(1)
        .refine(haveUniqueIds),
    }),
    z.strictObject({
      ...element,
      kind: z.literal('quote_card'),
      source: text,
      author: text.optional(),
      quote: text,
      highlights: z.array(text).default([]),
      badge: text.optional(),
    }),
    z.strictObject({
      ...element,
      kind: z.literal('compare_table'),
      title: text.optional(),
      columns: z.array(text).min(2),
      rows: z
        .array(
          z.strictObject({
            id: IdSchema,
            cells: z.array(cell).min(2),
            highlight: z.boolean().optional(),
          }),
        )
        .min(1)
        .refine(haveUniqueIds),
      highlightColumn: z.union([z.int().nonnegative(), ref]).optional(),
    }),
    z.strictObject({
      ...element,
      kind: z.literal('metric_hud'),
      layout: z.enum(['counter', 'kpi_row', 'timeline']).default('counter'),
      title: text,
      metrics: z
        .array(
          z.strictObject({
            id: IdSchema,
            label: text,
            value: cell,
            fromValue: amount.optional(),
            unit: text.optional(),
            accent: z.boolean().optional(),
          }),
        )
        .min(1)
        .refine(haveUniqueIds),
    }),
  ] as const;
}

function editorialPrimitiveVariants<R extends z.ZodType>(ref: R) {
  const text = z.union([z.string(), ref]);
  const element = { id: IdSchema, label: text.optional(), morphId: IdSchema.optional() };
  return [
    z.strictObject({
      ...element,
      kind: z.literal('pip_frame'),
      style: z.enum(['circle', 'rounded', 'browser_window', 'device_card']).default('rounded'),
      title: text.optional(),
      subtitle: text.optional(),
      speaker: text.optional(),
      badge: text.optional(),
    }),
    z.strictObject({
      ...element,
      kind: z.literal('mascot_badge'),
      mood: z
        .enum(['happy', 'thinking', 'confused', 'sweat', 'idea', 'pray', 'confident', 'surprised'])
        .default('happy'),
      style: z.enum(['monocle', 'classic', 'minimal']).default('monocle'),
      name: text.optional(),
      speech: text.optional(),
      accentColor: z
        .string()
        .regex(/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i)
        .optional(),
    }),
    z.strictObject({
      ...element,
      kind: z.literal('kanban_board'),
      layout: z.enum(['story_card', 'columns']).default('story_card'),
      title: text,
      badge: text.optional(),
      columns: z
        .array(
          z.strictObject({
            id: IdSchema,
            title: text,
            tag: text.optional(),
            tone: z.enum(['accent', 'warm', 'cool', 'muted']).default('accent'),
            cards: z
              .array(
                z.strictObject({
                  id: IdSchema,
                  label: text,
                  body: text.optional(),
                  highlight: z.boolean().optional(),
                }),
              )
              .min(1)
              .refine(haveUniqueIds),
          }),
        )
        .min(1)
        .refine(haveUniqueIds),
    }),
    PackWidgetSchema.extend(element),
  ] as const;
}

/** 构造原语对象判别联合：支持带变量引用的持久态与纯字面量的绘制态。 */
export function buildPrimitiveObjectSchema<R extends z.ZodType>(ref: R) {
  return z.discriminatedUnion('kind', [
    ...corePrimitiveVariants(ref),
    ...dataPrimitiveVariants(ref),
    ...editorialPrimitiveVariants(ref),
  ]);
}
