import {
  BUILTIN_STYLE_KITS,
  ComponentTemplateMetaSchema,
  isBuiltinHtmlTemplateId,
  isContainerTemplateId,
  isOverlayTemplateId,
  isRetiredSceneTemplateId,
  overlayPlacements,
  resolveTemplateProps,
  SCENE_TEMPLATE_IDS,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  type ComponentTemplateMeta,
  type ContainerTemplateId,
  type DirectorBlueprint,
  type NewsProductOverlayId,
  type SceneTemplateId,
  type TemplateCatalogProvider,
  type TemplateGenre,
} from '@linetest/contracts';
import {
  BUILTIN_DIRECTOR_BLUEPRINTS,
  BUILTIN_HTML_COMPONENTS,
  buildBuiltinHtmlTemplate,
  validateBuiltinHtmlTemplateProps,
} from '../html-builtin/index.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { legacyTemplatePropsFields } from './legacy-props-fields.js';
import type { HtmlMaterializer } from './materialize.js';

// 编译时要求每个旧 ID 都有检索文案；题材与渲染技术、所在轨道无关。
const searchInfo = {
  three_hero_stage: ['金属光环开场', ['general', 'product_demo'], '三维'],
  canvas_blueprint_orbit: ['蓝图线框投影', ['explainer', 'product_demo'], '工程'],
  canvas_corkboard_stage: ['天平演示取舍', ['explainer', 'general'], '对比'],
  canvas_wish_pond_stage: ['星夜故事开场', ['general', 'vlog'], '叙事'],
  canvas_chapter_title: ['章节标题展开', ['general', 'explainer', 'kinetic'], '片头'],
  canvas_metric_hero: ['前后指标对照', ['explainer', 'product_demo', 'news'], '数据'],
  canvas_flow_pipeline: ['四步流程拆解', ['explainer', 'product_demo'], '架构'],
  principle_token_stream: ['逐词生成与验收', ['explainer'], '语言模型'],
  principle_formula_stage: ['公式逐项点亮', ['explainer'], '数学'],
  principle_matrix_grid: ['矩阵分区着色', ['explainer'], '掩码'],
  principle_distribution_compare: ['概率与残差对照', ['explainer'], '分布'],
  principle_param_sweep: ['曲线追踪最优点', ['explainer'], '函数'],
  principle_timeline_bars: ['多泳道时序对比', ['explainer'], '甘特图'],
  overlay_keyword_pop: ['关键词弹出', ['talking_head', 'kinetic'], '口播'],
  overlay_talking_callout: ['人物身侧列要点', ['talking_head', 'explainer'], '口播'],
  overlay_vlog_title: ['实拍电影片头', ['vlog'], '旅行'],
  overlay_location_stamp: ['标记拍摄地点', ['vlog'], '旅行'],
  overlay_letterbox_caption: ['黑边配短句', ['vlog'], '电影'],
  overlay_camera_rec: ['复古录制角标', ['vlog'], '取景框'],
  overlay_polaroid_note: ['沿途手写便签', ['vlog'], '旅行'],
  overlay_chapter_card: ['旅程分章过场', ['vlog'], '转场'],
  overlay_news_bug: ['栏目与直播状态', ['news'], '新闻'],
  overlay_news_ticker: ['循环播报快讯', ['news'], '新闻'],
  overlay_quote_card: ['原话与出处', ['news', 'talking_head'], '采访'],
  overlay_part_callout: ['引线指向部件', ['product_demo', 'explainer'], '产品'],
  overlay_spec_card: ['多项参数读数', ['product_demo'], '产品'],
  overlay_price_tag: ['现价与原价对照', ['product_demo'], '促销'],
  overlay_phone_mockup: ['手机屏幕演示', ['product_demo'], '移动应用'],
  overlay_laptop_mockup: ['电脑屏幕演示', ['product_demo'], '桌面应用'],
  overlay_split_screen: ['双画面对比', ['product_demo', 'general'], '分屏'],
  overlay_picture_in_picture: ['主画面叠加小窗', ['talking_head', 'explainer'], '口播'],
} as const satisfies Record<SceneTemplateId, [string, readonly TemplateGenre[], string]>;

const descriptions: Record<NewsProductOverlayId | ContainerTemplateId, string> = {
  overlay_news_bug: '在画面上角显示栏目名，可附直播标志和指定时间。',
  overlay_news_ticker: '在快讯栏内按指定速度循环滚动多条新闻，条目间以圆点分隔。',
  overlay_quote_card: '在画面侧边或下方排出引文、说话人和来源。',
  overlay_part_callout: '用引线从产品指定位置连到部件名称和细节说明。',
  overlay_spec_card: '在产品旁列出两至四项参数及单位，可让数值同步递增。',
  overlay_price_tag: '突出商品现价，可同时标出划线原价和促销信息。',
  overlay_phone_mockup: '用手机边框包围竖屏素材，可开关圆角与刘海。',
  overlay_laptop_mockup: '将录屏置于带金属外框和底座的笔记本屏幕中。',
  overlay_split_screen: '并排展示两段素材，横屏默认左右分列，竖屏默认上下排列。',
  overlay_picture_in_picture: '保留主画面，在指定角落嵌入带描边的第二路画面。',
};

function legacyComponent(id: SceneTemplateId) {
  // 旧构建器已从 SCENE_TEMPLATE_CATALOG 取出 21 套文案，其余 10 套也以实际生成器的名称和时长为准。
  const { meta, defaultProps } = buildSceneTemplate(id);
  const [tagline, genres, keyword] = searchInfo[id];
  const overlay = isOverlayTemplateId(id) || isContainerTemplateId(id);
  const category = isContainerTemplateId(id) ? 'container' : meta.category;
  const description = 'description' in meta ? meta.description : descriptions[meta.id];
  const placements = isOverlayTemplateId(id) ? overlayPlacements(id) : [];
  const mediaSlotCount = isContainerTemplateId(id)
    ? id === 'overlay_split_screen' || id === 'overlay_picture_in_picture'
      ? 2
      : 1
    : undefined;
  return ComponentTemplateMetaSchema.parse({
    id,
    legacySceneTemplateId: id,
    source: 'builtin',
    license: 'MIT',
    version: SCENE_TEMPLATE_RUNTIME_VERSION + '.0.0',
    runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
    catalogTier: isRetiredSceneTemplateId(id) ? 'legacy' : 'active',
    ...(placements.length
      ? { supportsAutoPlacement: true, placementOptions: [...placements] }
      : { supportsAutoPlacement: false }),
    ...(mediaSlotCount !== undefined ? { mediaSlotCount } : {}),
    name: meta.label,
    tagline,
    description,
    category,
    genres,
    tags: [
      keyword,
      { stage: '舞台', principle: '原理', overlay: '透明叠层', container: '素材容器' }[category],
    ],
    runtime: meta.runtime,
    opaqueBackdrop: !overlay,
    trackPreference: overlay ? 'overlay' : 'main',
    supportedAspectRatios: ['16:9', '9:16'],
    defaultDurationTicks: meta.durationTicks,
    propsFields: [...legacyTemplatePropsFields(id)],
    defaultProps,
  });
}

/** 仅登记已接通的内置画件与配方，未注入 HTML 物化器的宿主可独立使用旧目录。 */
/** 仅登记已接通的内置画件与配方，未注入 HTML 物化器的宿主可独立使用旧目录。 */
export function createBuiltinLegacyProvider(
  extra: {
    htmlComponents?: readonly ComponentTemplateMeta[];
    blueprints?: readonly DirectorBlueprint[];
  } = {},
): TemplateCatalogProvider {
  const components = [...SCENE_TEMPLATE_IDS.map(legacyComponent), ...(extra.htmlComponents ?? [])];
  return {
    id: 'builtin',
    source: 'builtin',
    async listTemplates() {
      return { components, styleKits: BUILTIN_STYLE_KITS, blueprints: extra.blueprints ?? [] };
    },
  };
}

/** 聚合全部 31 套旧模板、12 套原创 HTML 画件、6 套风格包与 12 套成片配方。 */
export function createBuiltinTemplateProvider(): TemplateCatalogProvider {
  return createBuiltinLegacyProvider({
    htmlComponents: BUILTIN_HTML_COMPONENTS,
    blueprints: BUILTIN_DIRECTOR_BLUEPRINTS,
  });
}

/** 物化 12 套内置 HTML 画件，保留变量引用但立即校验解析后的当前值。 */
export const builtinHtmlMaterializer: HtmlMaterializer = (id, props, variables) => {
  if (!isBuiltinHtmlTemplateId(id)) return undefined;
  const built = buildBuiltinHtmlTemplate(id, props);
  const resolved = resolveTemplateProps(id, built.props, variables);
  const checked = validateBuiltinHtmlTemplateProps(id, resolved);
  if (!checked.ok) throw new Error(checked.message);
  return built;
};
