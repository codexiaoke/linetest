import { z } from 'zod';
import { TICKS_PER_SECOND } from '../shared/time.js';
import { WORK_VISUAL_THEME_PRESETS, type VisualThemePresetId } from '../work/work-themes.js';
import {
  ComponentTemplateMetaSchema,
  StyleKitSchema,
  type ComponentTemplateMeta,
  type StyleKit,
} from './template-system.js';

const builtin = { source: 'builtin', license: 'MIT', version: '1.0.0' } as const;

// ID、检索描述与投放位置同源。物化器尚未接入时，宿主不能以此宣称画件可用。
const htmlComponents = [
  {
    id: 'html_kinetic_headline',
    name: '节奏大字报',
    category: 'kinetic',
    genres: ['kinetic', 'general'],
    tagline: '动感标题',
    description: '按节拍分行推进标题，重音落在最后一个关键词。',
    trackPreference: 'main',
    seconds: 3,
  },
  {
    id: 'html_bento_showcase',
    name: '模块拼贴',
    category: 'bento',
    genres: ['product_demo', 'general'],
    tagline: '多格展示',
    description: '用大小不同的网格并排展示产品亮点与细节。',
    trackPreference: 'main',
    seconds: 5,
  },
  {
    id: 'html_talking_editorial_card',
    name: '杂志要点卡',
    category: 'talking_head',
    genres: ['talking_head', 'news'],
    tagline: '口播提要',
    description: '用杂志边注的形式在人物旁列出要点。',
    trackPreference: 'overlay',
    seconds: 4,
  },
  {
    id: 'html_talking_punch_banner',
    name: '动感口播条',
    category: 'talking_head',
    genres: ['talking_head', 'kinetic'],
    tagline: '大字强调',
    description: '在口播重音处短暂打出醒目的横幅。',
    trackPreference: 'overlay',
    seconds: 2,
  },
  {
    id: 'html_talking_tech_hud',
    name: '技术解析侧栏',
    category: 'talking_head',
    genres: ['talking_head', 'explainer'],
    tagline: '技术指标',
    description: '在讲解者身侧逐行标出指标、单位和说明。',
    trackPreference: 'overlay',
    seconds: 5,
  },
  {
    id: 'html_keynote_stat_hero',
    name: '发布会数据卡',
    category: 'product',
    genres: ['product_demo', 'news'],
    tagline: '参数对比',
    description: '突出一组关键数字，用留白拉开前后数据的反差。',
    trackPreference: 'main',
    seconds: 4,
  },
  {
    id: 'html_app_walkthrough_frame',
    name: '应用操作演示',
    category: 'product',
    genres: ['product_demo', 'explainer'],
    tagline: '操作避坑',
    description: '在拟真应用界面中逐步指出操作位置和易错项。',
    trackPreference: 'main',
    seconds: 6,
  },
  {
    id: 'html_principle_architecture',
    name: '架构拆解',
    category: 'principle',
    genres: ['explainer'],
    tagline: '分步面板',
    description: '按请求经过的顺序点亮模块，解释各层的职责。',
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
    seconds: 4,
  },
  {
    id: 'html_quote_spotlight',
    name: '引言聚光卡',
    category: 'stage',
    genres: ['general', 'news'],
    tagline: '杂志引言',
    description: '以大号引文占据版心，下方留出署名位置。',
    trackPreference: 'main',
    seconds: 5,
  },
  {
    id: 'html_outro_cta_card',
    name: '收尾行动卡',
    category: 'stage',
    genres: ['general', 'product_demo'],
    tagline: '章节总结',
    description: '收拢章节结论，给出下一步行动。',
    trackPreference: 'main',
    seconds: 3,
  },
] as const;

/** HTML 画件独立登记，不扩大旧物化器的 31 个可刷新标识。 */
export const BUILTIN_HTML_TEMPLATE_IDS = Object.freeze(htmlComponents.map(({ id }) => id));
export const BuiltinHtmlTemplateIdSchema = z.enum(BUILTIN_HTML_TEMPLATE_IDS);
export type BuiltinHtmlTemplateId = z.infer<typeof BuiltinHtmlTemplateIdSchema>;
/** 只认目录中明确登记的 ID，不能仅凭 html_ 前缀选择物化器。 */
export function isBuiltinHtmlTemplateId(id: string): id is BuiltinHtmlTemplateId {
  return BuiltinHtmlTemplateIdSchema.safeParse(id).success;
}

/** 画件目录仅提供元数据，参数与渲染实现由各画件接入时补齐。 */
export const BUILTIN_HTML_TEMPLATE_METAS: readonly ComponentTemplateMeta[] = Object.freeze(
  htmlComponents.map(({ seconds, ...entry }) =>
    ComponentTemplateMetaSchema.parse({
      ...builtin,
      ...entry,
      runtime: 'html',
      tags: [entry.tagline],
      opaqueBackdrop: entry.trackPreference === 'main',
      supportedAspectRatios: ['16:9', '9:16'],
      defaultDurationTicks: seconds * TICKS_PER_SECOND,
    }),
  ),
);

function preset(id: VisualThemePresetId) {
  const match = WORK_VISUAL_THEME_PRESETS.find((item) => item.id === id);
  if (!match) throw new Error('找不到成片主题预设：' + id);
  return match.theme;
}

const styles = [
  {
    id: 'style_deep_space',
    name: '深空流光',
    tagline: '暗底与电光青',
    description: '用冷光强调链路和关键数据，长音铺底，适合原理讲解。',
    genres: ['explainer', 'product_demo'],
    tags: ['科技', '深色'],
    visualTheme: { ...preset('cyber_dark'), subtitleStyle: 'cinema' },
    surface: '#172337',
    audioPackage: {
      bgmPresetId: 'cosmic_pad',
      bgmGainDb: -18,
      duckingEnabled: true,
      duckingGainDb: -12,
      introSfxId: 'whoosh',
      accentSfxId: 'ding',
    },
    preferredTransition: { type: 'fade', durationTicks: 18_000 },
    pacing: { introSeconds: 3, beatSeconds: 4.5, outroSeconds: 3, silentReadingCpm: 220 },
  },
  {
    id: 'style_warm_editorial',
    name: '暖白编辑',
    tagline: '暖白底与靛蓝批注',
    description: '用简洁版面和舒缓律动托住口播，给观众留出读完引文的时间。',
    genres: ['talking_head', 'news', 'general'],
    tags: ['杂志', '人文'],
    visualTheme: { ...preset('editorial_warm'), subtitleStyle: 'cinema' },
    surface: '#eeeee7',
    audioPackage: {
      bgmPresetId: 'editorial_groove',
      bgmGainDb: -20,
      duckingEnabled: true,
      duckingGainDb: -10,
      introSfxId: 'paper_flip',
      accentSfxId: 'marker',
    },
    preferredTransition: { type: 'slide', durationTicks: 15_000 },
    pacing: { introSeconds: 3.5, beatSeconds: 5, outroSeconds: 3, silentReadingCpm: 205 },
  },
  {
    id: 'style_warm_film',
    name: '温暖胶片',
    tagline: '纸纹与琥珀色',
    description: '用慢淡入和轻柔底乐串起旅行片段，保留环境声的空间。',
    genres: ['vlog', 'general'],
    tags: ['旅行', '复古'],
    visualTheme: { ...preset('draft_paper'), subtitleStyle: 'bar' },
    surface: '#eee2cd',
    audioPackage: {
      bgmPresetId: 'sunset_lofi',
      bgmGainDb: -21,
      duckingEnabled: true,
      duckingGainDb: -9,
      introSfxId: 'shutter',
      accentSfxId: 'chime',
    },
    preferredTransition: { type: 'fade', durationTicks: 30_000 },
    pacing: { introSeconds: 4, beatSeconds: 5.5, outroSeconds: 4, silentReadingCpm: 185 },
  },
  {
    id: 'style_engineering_blueprint',
    name: '工程蓝图',
    tagline: '蓝图网格与冰蓝标线',
    description: '用规整的网格和清楚的切点标记推演步骤。',
    genres: ['explainer', 'product_demo'],
    tags: ['架构', '制图'],
    visualTheme: { ...preset('blueprint'), subtitleStyle: 'cinema' },
    surface: '#173c60',
    audioPackage: {
      bgmPresetId: 'tech_pulse',
      bgmGainDb: -19,
      duckingEnabled: true,
      duckingGainDb: -12,
      introSfxId: 'type',
      accentSfxId: 'check',
    },
    preferredTransition: { type: 'cut', durationTicks: 0 },
    pacing: { introSeconds: 3, beatSeconds: 4.5, outroSeconds: 3, silentReadingCpm: 230 },
  },
  {
    id: 'style_swiss_minimal',
    name: '极简瑞士白',
    tagline: '纯白底与克制的绿色',
    description: '以留白和字重区分数据层次，适合产品发布和评测。',
    genres: ['product_demo', 'news', 'general'],
    tags: ['极简', '评测'],
    visualTheme: {
      ...preset('review_light'),
      background: '#ffffff',
      surfacePattern: 'clean',
      subtitleStyle: 'pill',
    },
    surface: '#f4f6f9',
    audioPackage: {
      bgmPresetId: 'minimal_focus',
      bgmGainDb: -22,
      duckingEnabled: true,
      duckingGainDb: -10,
      introSfxId: 'click',
      accentSfxId: 'pop',
    },
    preferredTransition: { type: 'wipe', durationTicks: 12_000 },
    pacing: { introSeconds: 2.5, beatSeconds: 4, outroSeconds: 2.5, silentReadingCpm: 225 },
  },
  {
    id: 'style_neon_pulse',
    name: '高燃暗黑霓虹',
    tagline: '黑紫底与荧光绿',
    description: '用强节拍、短促推镜和高饱和字幕突出每一句重音。',
    genres: ['kinetic', 'talking_head', 'vlog'],
    tags: ['霓虹', '快节奏'],
    visualTheme: {
      background: '#0b0714',
      foreground: '#fcf8ff',
      accent: '#c2ff23',
      fontFamily: 'sans-serif',
      surfacePattern: 'clean',
      subtitleStyle: 'pill',
      subtitleHighlightColor: '#ff43cd',
    },
    surface: '#211037',
    audioPackage: {
      bgmPresetId: 'documentary_bass',
      bgmGainDb: -16,
      duckingEnabled: true,
      duckingGainDb: -14,
      introSfxId: 'riser',
      accentSfxId: 'impact',
    },
    preferredTransition: { type: 'zoom_dissolve', durationTicks: 9_000 },
    pacing: { introSeconds: 2, beatSeconds: 2.5, outroSeconds: 2, silentReadingCpm: 275 },
  },
] as const;

/** 内置标识与风格定义同源，避免检索命中缺失的风格。 */
export const BuiltinStyleKitIdSchema = z.enum(styles.map(({ id }) => id));
export type BuiltinStyleKitId = z.infer<typeof BuiltinStyleKitIdSchema>;
/** 预览色板从实际成片主题派生，独立于工作台深浅外观。 */
export const BUILTIN_STYLE_KITS: readonly StyleKit[] = Object.freeze(
  styles.map(({ surface, ...style }) => {
    const { background, foreground, accent } = style.visualTheme;
    return StyleKitSchema.parse({
      ...builtin,
      ...style,
      palettePreview: { background, surface, foreground, accent },
    });
  }),
);

/** 未知标识留给其他来源处理，不能静默回退到默认风格。 */
export function findBuiltinStyleKit(id: string): StyleKit | undefined {
  return BUILTIN_STYLE_KITS.find((kit) => kit.id === id);
}
