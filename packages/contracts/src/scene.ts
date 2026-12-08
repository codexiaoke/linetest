import { z } from 'zod';
import { haveUniqueIds, IdSchema } from './fields.js';
import { TickSchema } from './time.js';

/** 动作、特效或片段挂靠到具名节点或旁白词，负偏移表示提前进入。 */
export const AnchorSpecSchema = z.strictObject({
  targetClipId: IdSchema,
  cueId: IdSchema,
  offsetTicks: TickSchema,
});
/** 稳定的词或节点引用。 */
export type AnchorSpec = z.infer<typeof AnchorSpecSchema>;

const element = { id: IdSchema, label: z.string().optional(), morphId: IdSchema.optional() };
const node = z.strictObject({ id: IdSchema, label: z.string() });
const edge = z.strictObject({
  id: IdSchema,
  from: IdSchema,
  to: IdSchema,
  label: z.string().optional(),
});

/** 扩展包元素以包和组件 ID 寻址，落盘参数仅允许 JSON。 */
export const PackWidgetSchema = z.strictObject({
  ...element,
  kind: z.literal('pack_widget'),
  packId: IdSchema,
  widgetId: IdSchema,
  params: z.record(z.string(), z.json()).default({}),
});
/** 交给原语包加载的扩展元素及其已校验参数。 */
export type PackWidget = z.infer<typeof PackWidgetSchema>;

/** 原语按种类验证可持久化参数；布局、分词与逐帧状态留给画面运行时。 */
export const PrimitiveObjectSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...element,
    kind: z.literal('code_stepper'),
    language: IdSchema,
    steps: z.array(z.string()).min(1),
  }),
  z.strictObject({ ...element, kind: z.literal('terminal_box'), lines: z.array(z.string()) }),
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
  z.strictObject({
    ...element,
    kind: z.literal('matrix_grid'),
    cells: z.array(z.array(z.union([z.string(), z.number()]))),
  }),
  z.strictObject({
    ...element,
    kind: z.literal('queue_track'),
    items: z.array(node).refine(haveUniqueIds),
  }),
  z.strictObject({
    ...element,
    kind: z.literal('callout_card'),
    title: z.string(),
    body: z.string(),
  }),
  z.strictObject({ ...element, kind: z.literal('math_formula'), latex: z.string() }),
  /** 通用数据图表：支持横向柱状图、折线图、散点/前沿图与点阵规模图。 */
  z.strictObject({
    ...element,
    kind: z.literal('data_chart'),
    chartType: z.enum(['bar', 'line', 'scatter', 'waffle']),
    title: z.string(),
    unit: z.string().optional(),
    items: z
      .array(
        z.strictObject({
          id: IdSchema,
          label: z.string(),
          value: z.number(),
          secondaryValue: z.number().optional(),
          badge: z.string().optional(),
          highlight: z.boolean().optional(),
        }),
      )
      .min(1)
      .refine(haveUniqueIds),
  }),
  /** 新闻 / 论文 / 社媒引用卡片，支持指定关键词荧光笔高亮扫过。 */
  z.strictObject({
    ...element,
    kind: z.literal('quote_card'),
    source: z.string(),
    author: z.string().optional(),
    quote: z.string(),
    highlights: z.array(z.string()).default([]),
    badge: z.string().optional(),
  }),
  /** 分组高亮对比表：支持整行与单列对比聚焦。 */
  z.strictObject({
    ...element,
    kind: z.literal('compare_table'),
    title: z.string().optional(),
    columns: z.array(z.string()).min(2),
    rows: z
      .array(
        z.strictObject({
          id: IdSchema,
          cells: z.array(z.union([z.string(), z.number()])).min(2),
          highlight: z.boolean().optional(),
        }),
      )
      .min(1)
      .refine(haveUniqueIds),
    highlightColumn: z.int().nonnegative().optional(),
  }),
  /** 大数字计数器 / 多指标 KPI 仪表 / 里程碑时间轴 HUD。 */
  z.strictObject({
    ...element,
    kind: z.literal('metric_hud'),
    layout: z.enum(['counter', 'kpi_row', 'timeline']).default('counter'),
    title: z.string(),
    metrics: z
      .array(
        z.strictObject({
          id: IdSchema,
          label: z.string(),
          value: z.union([z.number(), z.string()]),
          fromValue: z.number().optional(),
          unit: z.string().optional(),
          accent: z.boolean().optional(),
        }),
      )
      .min(1)
      .refine(haveUniqueIds),
  }),
  /** 画中画口播框 / 浏览器窗口 / 设备展示外框。 */
  z.strictObject({
    ...element,
    kind: z.literal('pip_frame'),
    style: z.enum(['circle', 'rounded', 'browser_window', 'device_card']).default('rounded'),
    title: z.string().optional(),
    subtitle: z.string().optional(),
    speaker: z.string().optional(),
    badge: z.string().optional(),
  }),
  /** 贴纸风讲解角色原语：白边贴纸描边 + 8 种情绪 + 3 种造型 + 对话气泡 + 确定性弹跳眨眼动效。 */
  z.strictObject({
    ...element,
    kind: z.literal('mascot_badge'),
    mood: z
      .enum(['happy', 'thinking', 'confused', 'sweat', 'idea', 'pray', 'confident', 'surprised'])
      .default('happy'),
    style: z.enum(['monocle', 'classic', 'minimal']).default('monocle'),
    name: z.string().optional(),
    speech: z.string().optional(),
    accentColor: z
      .string()
      .regex(/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i)
      .optional(),
  }),
  /** 通用纸艺故事卡与多栏优先级看板：支持单卡彩色标签行（story_card）与多栏贴纸看板（columns）。 */
  z.strictObject({
    ...element,
    kind: z.literal('kanban_board'),
    layout: z.enum(['story_card', 'columns']).default('story_card'),
    title: z.string(),
    badge: z.string().optional(),
    columns: z
      .array(
        z.strictObject({
          id: IdSchema,
          title: z.string(),
          tag: z.string().optional(),
          tone: z.enum(['accent', 'warm', 'cool', 'muted']).default('accent'),
          cards: z
            .array(
              z.strictObject({
                id: IdSchema,
                label: z.string(),
                body: z.string().optional(),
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
  PackWidgetSchema,
]);
/** 一个带语义 ID 的技术图形或文字组件。 */
export type PrimitiveObject = z.infer<typeof PrimitiveObjectSchema>;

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
  params: z.record(z.string(), z.json()).default({}),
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
