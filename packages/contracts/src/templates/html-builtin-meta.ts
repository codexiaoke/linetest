import { z } from 'zod';
import { studioComponents } from './studio/themes.js';
import { TICKS_PER_SECOND } from '../shared/time.js';
import { HTML_BUILTIN_RUNTIME_VERSION } from './scene-template-meta.js';
import { ComponentTemplateMetaSchema, type ComponentTemplateMeta } from './template-system.js';

const builtin = { source: 'builtin', license: 'MIT', version: '1.0.0' } as const;

// ID、检索描述与投放位置同源。新增内置 HTML 画件须先在此登记，再接入物化器。
const htmlComponents = [
  {
    id: 'html_kinetic_headline',
    name: '节奏大字报',
    category: 'kinetic',
    genres: ['kinetic', 'general'],
    tagline: '动感标题',
    description: '按节拍分行推进标题，支持红线划掉纠偏与关键词重音落地。',
    trackPreference: 'main',
    seconds: 3,
  },
  {
    id: 'html_bento_showcase',
    name: '模块拼贴',
    category: 'bento',
    genres: ['product_demo', 'general'],
    tagline: '多格展示',
    description: '用层次分明的多格卡片并排展示产品亮点、参数与细节。',
    trackPreference: 'main',
    seconds: 5,
  },
  {
    id: 'html_talking_editorial_card',
    name: '杂志要点卡',
    category: 'talking_head',
    genres: ['talking_head', 'news'],
    tagline: '口播提要',
    description: '用磨砂编辑卡片在人物旁或胸口安全区逐条列出要点。',
    trackPreference: 'overlay',
    supportsAutoPlacement: true,
    placementOptions: ['top_right', 'top_left', 'right', 'left', 'bottom_card'],
    seconds: 4,
  },
  {
    id: 'html_talking_punch_banner',
    name: '动感口播条',
    category: 'talking_head',
    genres: ['talking_head', 'kinetic'],
    tagline: '大字强调',
    description: '在口播重音处短暂打出醒目的半透明强调横幅。',
    trackPreference: 'overlay',
    supportsAutoPlacement: true,
    placementOptions: ['top', 'upper_center'],
    seconds: 2,
  },
  {
    id: 'html_talking_tech_hud',
    name: '技术解析侧栏',
    category: 'talking_head',
    genres: ['talking_head', 'explainer'],
    tagline: '技术指标',
    description: '在讲解者身侧或胸口卡位逐行标出指标、比例条与说明。',
    trackPreference: 'overlay',
    supportsAutoPlacement: true,
    placementOptions: ['right', 'left', 'bottom_card'],
    seconds: 5,
  },
  {
    id: 'html_talking_lower_third',
    name: '人名身份条',
    category: 'talking_head',
    genres: ['talking_head', 'news', 'general'],
    tagline: '主讲名牌',
    description: '在主讲人出场时于画角展开姓名、头衔与身份标签。',
    trackPreference: 'overlay',
    supportsAutoPlacement: true,
    placementOptions: ['bottom_left', 'bottom_right', 'top_left', 'top_right'],
    seconds: 4,
  },
  {
    id: 'html_keynote_stat_hero',
    name: '发布会数据卡',
    category: 'product',
    genres: ['product_demo', 'news'],
    tagline: '参数对比',
    description: '突出一组关键数字与单位，用聚光与留白拉开前后数据反差。',
    trackPreference: 'main',
    seconds: 4,
  },
  {
    id: 'html_app_walkthrough_frame',
    name: '应用操作演示',
    category: 'product',
    genres: ['product_demo', 'explainer'],
    tagline: '操作演示',
    description: '在拟真手机或桌面窗口界面中逐步指示点击、开关与设置路径。',
    trackPreference: 'main',
    seconds: 6,
  },
  {
    id: 'html_principle_architecture',
    name: '架构拆解',
    category: 'principle',
    genres: ['explainer'],
    tagline: '分步面板',
    description: '按请求经过的顺序点亮 3–6 个模块与连线箭头，解释各层职责。',
    trackPreference: 'main',
    seconds: 6,
  },
  {
    id: 'html_vlog_film_diary',
    name: '胶片旅行日记',
    category: 'vlog',
    genres: ['vlog'],
    tagline: '暖调手记',
    description: '在旅途实拍边缘留下一行日期、地点和随笔。',
    trackPreference: 'overlay',
    catalogTier: 'legacy',
    seconds: 4,
  },
  {
    id: 'html_vlog_dv_finder',
    name: '复古取景框',
    category: 'vlog',
    genres: ['vlog'],
    tagline: '现场记录',
    description: '用录像标记和取景框保留手持摄影的现场感。',
    trackPreference: 'overlay',
    catalogTier: 'legacy',
    seconds: 4,
  },
  {
    id: 'html_quote_spotlight',
    name: '引言聚光卡',
    category: 'stage',
    genres: ['general', 'news'],
    tagline: '杂志引言',
    description: '以大号引文与渐进高亮占据版心，下方留出署名位置。',
    trackPreference: 'main',
    seconds: 5,
  },
  {
    id: 'html_outro_cta_card',
    name: '收尾行动卡',
    category: 'stage',
    genres: ['general', 'product_demo'],
    tagline: '章节总结',
    description: '收拢章节结论，以精炼行动胶囊给出下一步提示。',
    trackPreference: 'main',
    seconds: 3,
  },
  {
    id: 'html_halftone_poster',
    name: '撞色网点海报',
    category: 'kinetic',
    genres: ['kinetic', 'general'],
    tagline: '套色印刷与节拍动效',
    description:
      '带网点、纸纹、星芒与重拍翻版的动态海报。主视觉可选黑胶、萨克斯、合成器、书本，或留空叠加自绘主体。',
    trackPreference: 'main',
    seconds: 6,
  },
  ...studioComponents,
] as const;

/** HTML 画件独立登记，不扩大旧物化器的 31 个可刷新标识。 */
export const BUILTIN_HTML_TEMPLATE_IDS = Object.freeze(htmlComponents.map(({ id }) => id));
export const BuiltinHtmlTemplateIdSchema = z.enum(BUILTIN_HTML_TEMPLATE_IDS);
export type BuiltinHtmlTemplateId = z.infer<typeof BuiltinHtmlTemplateIdSchema>;

/** 已退居历史兼容集的旧 HTML 画件（由更贴合实拍的轻叠层承接）。 */
export const LEGACY_RETIRED_HTML_TEMPLATE_IDS = [
  'html_vlog_film_diary',
  'html_vlog_dv_finder',
] as const satisfies readonly BuiltinHtmlTemplateId[];
const RETIRED_HTML_SET: ReadonlySet<string> = new Set(LEGACY_RETIRED_HTML_TEMPLATE_IDS);

/** 判断内置 HTML 画件是否已退居历史兼容集。 */
export function isRetiredBuiltinHtmlTemplateId(id: string): boolean {
  return RETIRED_HTML_SET.has(id);
}

/** 当前对外可创作的活跃内置 HTML 画件标识列表。 */
export const ACTIVE_BUILTIN_HTML_TEMPLATE_IDS: readonly BuiltinHtmlTemplateId[] = Object.freeze(
  BUILTIN_HTML_TEMPLATE_IDS.filter((id) => !RETIRED_HTML_SET.has(id)),
);

/** 只认目录中明确登记的 ID，不能仅凭 html_ 前缀选择物化器。 */
export function isBuiltinHtmlTemplateId(id: string): id is BuiltinHtmlTemplateId {
  return BuiltinHtmlTemplateIdSchema.safeParse(id).success;
}

/** 内置 HTML 画件元数据目录，具体参数表与渲染实现由主进程物化器按同源 ID 挂载。 */
export const BUILTIN_HTML_TEMPLATE_METAS: readonly ComponentTemplateMeta[] = Object.freeze(
  htmlComponents.map(({ seconds, ...entry }) =>
    ComponentTemplateMetaSchema.parse({
      ...builtin,
      ...entry,
      runtime: 'html',
      runtimeVersion: HTML_BUILTIN_RUNTIME_VERSION,
      tags: [entry.tagline],
      opaqueBackdrop: entry.trackPreference === 'main',
      supportedAspectRatios: ['16:9', '9:16'],
      defaultDurationTicks: seconds * TICKS_PER_SECOND,
    }),
  ),
);
