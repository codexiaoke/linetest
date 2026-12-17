import { z } from 'zod';
import { CourseRelativePathSchema, IdSchema } from '../shared/fields.js';
import { freezeTree } from '../shared/readonly-tree.js';
import { AspectRatioSchema, TickSchema } from '../shared/time.js';
import { CustomSceneRuntimeSchema } from '../work/payload.js';
import { WorkVisualThemeSchema } from '../work/work-themes.js';
import { DirectorPackSchema } from './director-packs.js';
import { SceneTemplateIdSchema, TemplateIdSchema } from './scene-template-meta.js';

// 作品负载也依赖标识，因此标识与源码头放在同一底层模块，避免作品反向依赖整份目录。
export { TemplateIdSchema, type TemplateId } from './scene-template-meta.js';

/** 来源和层级独立，检索时不能根据标识前缀推断授权或优先级。 */
export const TemplateSourceSchema = z.enum(['builtin', 'user', 'pack', 'remote']);
export type TemplateSource = z.infer<typeof TemplateSourceSchema>;
export const TemplateKindSchema = z.enum(['component', 'style_kit', 'blueprint']);
export type TemplateKind = z.infer<typeof TemplateKindSchema>;

/** 题材供检索筛选，风格包不绑定某一种配方或画件。 */
export const TemplateGenreSchema = z.enum([
  'kinetic',
  'talking_head',
  'product_demo',
  'explainer',
  'vlog',
  'news',
  'general',
]);
export type TemplateGenre = z.infer<typeof TemplateGenreSchema>;
/** 推荐轨道不代替实际的透明度声明。 */
export const TemplateTrackPreferenceSchema = z.enum(['main', 'overlay', 'either']);
export type TemplateTrackPreference = z.infer<typeof TemplateTrackPreferenceSchema>;

/** 对象列表的标量子字段描述（禁止递归嵌套），供拼贴卡与指标侧栏等结构化列表复用。 */
export const TemplatePropSubFieldSchema = z
  .strictObject({
    key: IdSchema,
    label: IdSchema,
    type: z.enum(['string', 'number', 'boolean', 'color', 'enum']),
    required: z.boolean(),
    options: z.array(IdSchema).min(1).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    description: z.string().optional(),
  })
  .refine(({ min, max }) => min === undefined || max === undefined || min <= max, '参数上下限颠倒');
export type TemplatePropSubField = z.infer<typeof TemplatePropSubFieldSchema>;

const PropObjectRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

/** 编辑器和导演共享声明式字段，缺省值只能是相应的字面量或受限标量对象数组。 */
export const TemplatePropFieldSchema = z
  .strictObject({
    key: IdSchema,
    label: IdSchema,
    type: z.enum(['string', 'number', 'boolean', 'color', 'enum', 'string_list', 'object_list']),
    required: z.boolean(),
    defaultValue: z
      .union([
        z.string(),
        z.number(),
        z.boolean(),
        z.array(z.string()),
        z.array(PropObjectRowSchema),
      ])
      .optional(),
    options: z.array(IdSchema).min(1).optional(),
    itemFields: z.array(TemplatePropSubFieldSchema).min(1).max(8).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    description: z.string().optional(),
  })
  .refine(({ min, max }) => min === undefined || max === undefined || min <= max, '参数上下限颠倒')
  .refine(
    ({ type, itemFields }) => type !== 'object_list' || Boolean(itemFields?.length),
    'object_list 必须声明 itemFields',
  )
  .refine(({ type, defaultValue: value, options, min, max }) => {
    if (value === undefined) return true;
    if (type === 'number')
      return typeof value === 'number' && value >= (min ?? value) && value <= (max ?? value);
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'string_list')
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
    if (type === 'object_list')
      return (
        Array.isArray(value) &&
        value.every((entry) => typeof entry === 'object' && entry !== null && !Array.isArray(entry))
      );
    return typeof value === 'string' && (type !== 'enum' || !options || options.includes(value));
  }, '默认值与字段声明不符');
export type TemplatePropField = z.infer<typeof TemplatePropFieldSchema>;

// SemVer 允许预发布与构建标记，纯数字的预发布段不能有前导零。
const version = z
  .string()
  .regex(
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?!0\d+(?:\.|\+|$))[\da-zA-Z-]+)(?:\.(?!0\d+(?:\.|\+|$))[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/,
    '模板版本须符合 SemVer',
  );
// 缩略图由宿主填充，禁止把缓存路径、外链或可执行的 SVG 带入快照。
const thumbnail = z
  .string()
  .regex(/^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
  .refine((url) => z.base64().safeParse(url.slice(url.indexOf(',') + 1)).success);
const identity = { id: TemplateIdSchema, name: IdSchema, version, license: IdSchema };
const metadata = {
  ...identity,
  tagline: IdSchema,
  description: IdSchema,
  source: TemplateSourceSchema,
  tags: z.array(z.string().min(1)),
};
const genres = z.array(TemplateGenreSchema).min(1);
const supportedAspectRatios = z.array(AspectRatioSchema).min(1);

/** L1 只描述画件及参数，源码留在宿主，旧模板可按原标识复用物化逻辑。 */
export const ComponentTemplateMetaSchema = z.strictObject({
  ...metadata,
  category: z.enum([
    'stage',
    'principle',
    'overlay',
    'container',
    'kinetic',
    'bento',
    'product',
    'vlog',
    'talking_head',
  ]),
  genres,
  runtime: CustomSceneRuntimeSchema,
  opaqueBackdrop: z.boolean(),
  trackPreference: TemplateTrackPreferenceSchema,
  /** 目录分级：legacy 仅保留旧工程识别与只读兼容，不进入默认画廊与新建检索。 */
  catalogTier: z.enum(['active', 'legacy']).optional(),
  /** 仅自由浮卡声明支持自动避让，容器、全幅取景框与定点标注显式关闭。 */
  supportsAutoPlacement: z.boolean().optional(),
  /** 支持自动选位时的合法位置枚举（统一 snake_case，兼容旧 kebab-case 输入）。 */
  placementOptions: z.array(IdSchema).min(1).optional(),
  /** 素材容器所需绑定的媒体槽位数量，普通画件省略。 */
  mediaSlotCount: z.int().positive().max(4).optional(),
  /** 内置物化器当前运行时版本，供统一刷新与失效摘要使用。 */
  runtimeVersion: z.int().positive().optional(),
  supportedAspectRatios,
  defaultDurationTicks: TickSchema.positive(),
  propsFields: z.array(TemplatePropFieldSchema).default([]),
  defaultProps: z.record(z.string(), z.json()).default({}),
  thumbnailDataUrl: thumbnail.optional(),
  legacySceneTemplateId: SceneTemplateIdSchema.optional(),
  packId: TemplateIdSchema.optional(),
});
export type ComponentTemplateMeta = z.infer<typeof ComponentTemplateMetaSchema>;

/** L2 独立替换风格，沿用导演套件的声音、转场与节拍边界，不重排画件。 */
export const StyleKitSchema = z.strictObject({
  ...metadata,
  genres,
  visualTheme: WorkVisualThemeSchema,
  audioPackage: DirectorPackSchema.shape.audioPackage,
  preferredTransition: DirectorPackSchema.shape.preferredTransition,
  /** 可选多幕交替转场调色板，新建多幕时按叙事语义轮换选用。 */
  transitionPalette: z.array(DirectorPackSchema.shape.preferredTransition).min(1).max(6).optional(),
  pacing: DirectorPackSchema.shape.pacing,
  palettePreview: z.strictObject({
    background: z.string(),
    surface: z.string(),
    foreground: z.string(),
    accent: z.string(),
  }),
});
export type StyleKit = z.infer<typeof StyleKitSchema>;

/** 配方节拍给出目标秒数，真正落入时间轴时由宿主转换为整数刻度。 */
export const BlueprintBeatSchema = z.strictObject({
  role: z.enum(['hook', 'intro', 'point', 'demo', 'proof', 'transition', 'outro']),
  label: z.string().min(1),
  targetSeconds: z.number().positive(),
  componentId: TemplateIdSchema.optional(),
  note: z.string().min(1),
});
export type BlueprintBeat = z.infer<typeof BlueprintBeatSchema>;

/** L3 只推荐结构、画件和初始风格，不能借配方直接执行编辑。 */
export const DirectorBlueprintSchema = z.strictObject({
  ...metadata,
  genre: TemplateGenreSchema,
  defaultAspectRatio: AspectRatioSchema,
  supportedAspectRatios,
  defaultStyleKitId: TemplateIdSchema,
  recommendedComponentIds: z.array(TemplateIdSchema).min(1),
  beats: z.array(BlueprintBeatSchema).min(1),
  directorNotes: z.string().min(1),
  examplePrompt: z.string().min(1),
  thumbnailDataUrl: thumbnail.optional(),
});
export type DirectorBlueprint = z.infer<typeof DirectorBlueprintSchema>;

/** 聚合器仅接收各来源的元数据，目录路径与凭据始终由来源自行持有。 */
export interface TemplateCatalogProvider {
  readonly id: string;
  readonly source: TemplateSource;
  listTemplates(): Promise<{
    components: readonly ComponentTemplateMeta[];
    styleKits: readonly StyleKit[];
    blueprints: readonly DirectorBlueprint[];
  }>;
}

/** 严格白名单排除 userTemplatesDirectory 等本机路径，跨进程后重新深冻结。 */
export const TemplateCatalogSnapshotSchema = z
  .strictObject({
    components: z.array(ComponentTemplateMetaSchema),
    styleKits: z.array(StyleKitSchema),
    blueprints: z.array(DirectorBlueprintSchema),
    userTemplatesDirectory: z.never().exactOptional(),
    updatedAt: z.iso.datetime().optional(),
  })
  .transform(freezeTree);
export type TemplateCatalogSnapshot = z.infer<typeof TemplateCatalogSnapshotSchema>;

/** 尚未装配目录时使用真实空态，不预填未接入的内置项。 */
export function createEmptyTemplateCatalogSnapshot(): TemplateCatalogSnapshot {
  return TemplateCatalogSnapshotSchema.parse({ components: [], styleKits: [], blueprints: [] });
}

const manifests = z.array(CourseRelativePathSchema.endsWith('.json'));
/** .ltpack 只引用包内相对 JSON 清单，不接受主进程入口、脚本或外部路径。 */
export const TemplatePackManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  ...identity,
  author: IdSchema.optional(),
  description: z.string().optional(),
  components: manifests,
  styleKits: manifests,
  blueprints: manifests,
});
export type TemplatePackManifest = z.infer<typeof TemplatePackManifestSchema>;
