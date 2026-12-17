import { z } from 'zod';
import { PRINCIPLE_TEMPLATE_IDS } from './principle-templates.js';

/** 作品与目录共用安全标识，不依赖目录加载，也不允许把路径插入源码头。 */
export const TemplateIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/);
export type TemplateId = z.infer<typeof TemplateIdSchema>;

/** 内置舞台类（Three.js / Canvas 2D）模板标识列表。 */
export const STAGE_TEMPLATE_IDS = [
  'three_hero_stage',
  'canvas_blueprint_orbit',
  'canvas_corkboard_stage',
  'canvas_wish_pond_stage',
  'canvas_chapter_title',
  'canvas_metric_hero',
  'canvas_flow_pipeline',
] as const;

/** 只有已登记的舞台模板才使用旧版舞台字段白名单。 */
export function isStageTemplateId(id: string): id is (typeof STAGE_TEMPLATE_IDS)[number] {
  return (STAGE_TEMPLATE_IDS as readonly string[]).includes(id);
}

/** 新闻与产品包装均通过导演模板入口物化，不依赖元素库目录。 */
export const NEWS_PRODUCT_OVERLAY_IDS = [
  'overlay_news_bug',
  'overlay_news_ticker',
  'overlay_quote_card',
  'overlay_part_callout',
  'overlay_spec_card',
  'overlay_price_tag',
] as const;
/** 具有双画幅占用框的新闻与产品包装标识。 */
export type NewsProductOverlayId = (typeof NEWS_PRODUCT_OVERLAY_IDS)[number];

/** 判断模板是否使用新闻与产品包装的布局和绘制逻辑。 */
export function isNewsProductOverlayId(id: string): id is NewsProductOverlayId {
  return (NEWS_PRODUCT_OVERLAY_IDS as readonly string[]).includes(id);
}

/** 实拍主画上使用的透明包装模板。 */
export const OVERLAY_TEMPLATE_IDS = [
  'overlay_keyword_pop',
  'overlay_talking_callout',
  'overlay_vlog_title',
  'overlay_location_stamp',
  'overlay_letterbox_caption',
  'overlay_camera_rec',
  'overlay_polaroid_note',
  'overlay_chapter_card',
  ...NEWS_PRODUCT_OVERLAY_IDS,
] as const;
/** 透明包装模板标识。 */
export type OverlayTemplateId = (typeof OVERLAY_TEMPLATE_IDS)[number];

/** 判断给定模板是否采用透明包装参数契约。 */
export function isOverlayTemplateId(id: string): id is OverlayTemplateId {
  return (OVERLAY_TEMPLATE_IDS as readonly string[]).includes(id);
}

/** 素材容器按槽位顺序将现有片段放进透明区域。 */
export const CONTAINER_TEMPLATE_IDS = [
  'overlay_phone_mockup',
  'overlay_laptop_mockup',
  'overlay_split_screen',
  'overlay_picture_in_picture',
] as const;
/** 需和素材变换同时求值的透明容器模板。 */
export type ContainerTemplateId = (typeof CONTAINER_TEMPLATE_IDS)[number];

/** 仅这些模板接受素材槽。 */
export function isContainerTemplateId(id: string): id is ContainerTemplateId {
  return (CONTAINER_TEMPLATE_IDS as readonly string[]).includes(id);
}

/** 内置全部可一键插入的确定性模板标识列表。 */
export const SCENE_TEMPLATE_IDS = [
  ...STAGE_TEMPLATE_IDS,
  ...PRINCIPLE_TEMPLATE_IDS,
  ...OVERLAY_TEMPLATE_IDS,
  ...CONTAINER_TEMPLATE_IDS,
] as const;

/** 内置可一键插入的确定性场景模板标识（Three.js / Canvas 2D）。 */
export const SceneTemplateIdSchema = z.enum(SCENE_TEMPLATE_IDS);

/** 内置场景模板标识联合类型。 */
export type SceneTemplateId = z.infer<typeof SceneTemplateIdSchema>;

/** 已退居历史兼容集的旧场景模板：保留物化与识别以打开旧工程，不再进入默认画廊与新建检索。 */
export const LEGACY_RETIRED_SCENE_TEMPLATE_IDS = [
  'canvas_blueprint_orbit',
  'canvas_corkboard_stage',
  'canvas_wish_pond_stage',
  'canvas_chapter_title',
  'canvas_metric_hero',
  'canvas_flow_pipeline',
  'overlay_talking_callout',
  'overlay_spec_card',
  'overlay_chapter_card',
] as const satisfies readonly SceneTemplateId[];

const RETIRED_SCENE_TEMPLATE_SET: ReadonlySet<string> = new Set(LEGACY_RETIRED_SCENE_TEMPLATE_IDS);

/** 判断旧场景模板是否已退居历史兼容集。 */
export function isRetiredSceneTemplateId(id: string): boolean {
  return RETIRED_SCENE_TEMPLATE_SET.has(id);
}

/** 当前对外可创作的活跃 Canvas/Three 场景模板（22 项）。 */
export const ACTIVE_SCENE_TEMPLATE_IDS: readonly SceneTemplateId[] = Object.freeze(
  SCENE_TEMPLATE_IDS.filter((id) => !RETIRED_SCENE_TEMPLATE_SET.has(id)),
);

/** 内置 HTML 画件运行时独立版本号，与旧 Canvas/Three 运行时版本分轨演进（v2 升级时间驱动入出场、质感表面与口播名牌）。 */
export const HTML_BUILTIN_RUNTIME_VERSION = 2;

/** 判断给定标识是否为已登记的内置场景模板。 */
export function isSceneTemplateId(id: string): id is SceneTemplateId {
  return (SCENE_TEMPLATE_IDS as readonly string[]).includes(id);
}

/**
 * 场景模板渲染运行时集中版本号。
 *
 * 历史：v1 为早期无版本标记/旧过渡阶段运行时；v2 起写入首行机器可读标记并统一包含
 * 竖屏 2 行字幕净空推导、`measureElements`/`opaqueBackdrop` 遮蔽上报与 0.3s dip 阶段过渡。
 * v3 更新旅行透明包装的排版及电影黑边安全留白。
 * v4 更新素材容器的双画幅洞口、分屏默认方向与设备外框。
 * v5 修复时间轴竖屏 summaryText、升级钛金属样机/圆形与竖卡画中画/非对称分屏与轻叠层质感。
 *
 * 规则：每当共享底座（`PRINCIPLE_SHARED_PRELUDE` / 阶段过渡 / 字幕净空 / `measureElements`）
 * 或任一已有模板渲染源码发生变更时，必须严格递增本版本号，
 * 以便旧作品通过 `export` / `preview` 获知升级提醒，
 * 并通过 `propose_scene` 一键刷新物化源码。
 * 对应单测会校验模板源码内容哈希快照与本版本号同步。
 */
export const SCENE_TEMPLATE_RUNTIME_VERSION = 5;

/** 物化模板源码首行机器可读版本标记的解析结果。 */
export interface ParsedSceneTemplateHeader {
  readonly templateId: TemplateId;
  readonly runtimeVersion: number;
}

const SCENE_TEMPLATE_HEADER_LINE_RE =
  /^\uFEFF?\s*\/\/\s*@linetest-template\s+([a-z0-9_-]+)@([1-9]\d*)\s*$/;

/** 生成写入物化模板源码首行的机器可读版本标记注释。 */
export function formatSceneTemplateHeader(
  templateId: TemplateId,
  runtimeVersion: number = SCENE_TEMPLATE_RUNTIME_VERSION,
): string {
  if (!Number.isSafeInteger(runtimeVersion) || runtimeVersion < 1) {
    throw new Error(`模板运行时版本号必须为正整数，实际收到：${String(runtimeVersion)}`);
  }
  return `// @linetest-template ${TemplateIdSchema.parse(templateId)}@${runtimeVersion}`;
}

/**
 * 解析物化模板源码首行的 `@linetest-template <templateId>@<runtimeVersion>` 标记。
 * 缺失标记或格式不合法时返回 `null`（旧作品无标记源码视为版本未知）。
 */
export function parseSceneTemplateHeader(source: string): ParsedSceneTemplateHeader | null {
  const newlineIndex = source.search(/\r?\n/);
  const firstLine = newlineIndex >= 0 ? source.slice(0, newlineIndex) : source;
  const match = SCENE_TEMPLATE_HEADER_LINE_RE.exec(firstLine);
  if (!match) return null;
  const templateId = match[1];
  const versionRaw = match[2];
  if (!templateId || !TemplateIdSchema.safeParse(templateId).success || !versionRaw) return null;
  const runtimeVersion = Number.parseInt(versionRaw, 10);
  if (!Number.isSafeInteger(runtimeVersion) || runtimeVersion < 1) return null;
  return { templateId, runtimeVersion };
}

/** 剥离源码首行的 `@linetest-template` 版本标记行，供模板正文内容哈希快照比对使用。 */
export function stripSceneTemplateHeader(source: string): string {
  if (parseSceneTemplateHeader(source) === null) return source;
  const match = /^[^\r\n]*(?:\r?\n)?/.exec(source);
  return match ? source.slice(match[0].length) : source;
}
