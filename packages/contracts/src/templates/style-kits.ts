import { z } from 'zod';
import { studioStyles } from './studio/themes.js';
import { CREATIVE_AUDIO_DEFAULTS } from '../shared/audio-mix-defaults.js';
import { WORK_VISUAL_THEME_PRESETS, type VisualThemePresetId } from '../work/work-themes.js';
import type { DirectorPackId } from './director-packs.js';
import { StyleKitSchema, type StyleKit } from './template-system.js';

export {
  ACTIVE_BUILTIN_HTML_TEMPLATE_IDS,
  BUILTIN_HTML_TEMPLATE_IDS,
  BUILTIN_HTML_TEMPLATE_METAS,
  BuiltinHtmlTemplateIdSchema,
  isBuiltinHtmlTemplateId,
  isRetiredBuiltinHtmlTemplateId,
  LEGACY_RETIRED_HTML_TEMPLATE_IDS,
  type BuiltinHtmlTemplateId,
} from './html-builtin-meta.js';

const builtin = { source: 'builtin', license: 'MIT', version: '1.0.0' } as const;
const { bgmGainDb, talkingHeadBgmGainDb, duckingGainDb, transitionDurationTicks } =
  CREATIVE_AUDIO_DEFAULTS;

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
    description: '用冷光强调链路和关键数据，长音铺底，适合原理讲解与硬核科技。',
    genres: ['explainer', 'product_demo'],
    tags: ['科技', '深色'],
    visualTheme: { ...preset('cyber_dark'), surface: '#172337', subtitleStyle: 'cinema' },
    audioPackage: {
      bgmPresetId: 'cosmic_pad',
      bgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'whoosh',
      accentSfxId: 'ding',
    },
    preferredTransition: { type: 'zoom_through', durationTicks: transitionDurationTicks },
    transitionPalette: [
      { type: 'zoom_through', durationTicks: transitionDurationTicks },
      { type: 'blur_dissolve', durationTicks: transitionDurationTicks },
      { type: 'whip_pan', durationTicks: 18_000 },
    ],
    pacing: { introSeconds: 3, beatSeconds: 4.5, outroSeconds: 3, silentReadingCpm: 220 },
  },
  {
    id: 'style_warm_editorial',
    name: '暖白编辑',
    tagline: '暖白底与靛蓝批注',
    description: '用克制留白、磨砂卡片与柔滑叠化托住口播与人文叙事。',
    genres: ['talking_head', 'news', 'general'],
    tags: ['杂志', '人文', '口播'],
    visualTheme: { ...preset('editorial_warm'), surface: '#eeeee7', subtitleStyle: 'cinema' },
    audioPackage: {
      bgmPresetId: 'editorial_groove',
      bgmGainDb: talkingHeadBgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'paper_flip',
      accentSfxId: 'marker',
    },
    preferredTransition: { type: 'blur_dissolve', durationTicks: transitionDurationTicks },
    transitionPalette: [
      { type: 'blur_dissolve', durationTicks: transitionDurationTicks },
      { type: 'fade', durationTicks: transitionDurationTicks },
      { type: 'slide', durationTicks: 18_000 },
    ],
    pacing: { introSeconds: 3.5, beatSeconds: 5, outroSeconds: 3, silentReadingCpm: 205 },
  },
  {
    id: 'style_warm_film',
    name: '温暖胶片',
    tagline: '纸纹与琥珀色',
    description: '用舒缓叠化、漏光与轻柔底乐串起旅拍片段，保留现场环境声。',
    genres: ['vlog', 'general'],
    tags: ['旅行', '复古'],
    visualTheme: { ...preset('draft_paper'), surface: '#eee2cd', subtitleStyle: 'bar' },
    audioPackage: {
      bgmPresetId: 'sunset_lofi',
      bgmGainDb: talkingHeadBgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'shutter',
      accentSfxId: 'chime',
    },
    preferredTransition: { type: 'fade', durationTicks: 30_000 },
    transitionPalette: [
      { type: 'fade', durationTicks: 30_000 },
      { type: 'blur_dissolve', durationTicks: transitionDurationTicks },
      { type: 'light_leak', durationTicks: transitionDurationTicks },
    ],
    pacing: { introSeconds: 4, beatSeconds: 5.5, outroSeconds: 4, silentReadingCpm: 185 },
  },
  {
    id: 'style_engineering_blueprint',
    name: '工程蓝图',
    tagline: '蓝图网格与冰蓝标线',
    description: '用规整的蓝图网格与利落甩镜切点推演架构与技术步骤。',
    genres: ['explainer', 'product_demo'],
    tags: ['架构', '制图'],
    visualTheme: { ...preset('blueprint'), surface: '#173c60', subtitleStyle: 'cinema' },
    audioPackage: {
      bgmPresetId: 'tech_pulse',
      bgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'type',
      accentSfxId: 'check',
    },
    preferredTransition: { type: 'whip_pan', durationTicks: transitionDurationTicks },
    transitionPalette: [
      { type: 'whip_pan', durationTicks: transitionDurationTicks },
      { type: 'zoom_through', durationTicks: transitionDurationTicks },
      { type: 'wipe', durationTicks: 18_000 },
    ],
    pacing: { introSeconds: 3, beatSeconds: 4.5, outroSeconds: 3, silentReadingCpm: 230 },
  },
  {
    id: 'style_swiss_minimal',
    name: '极简瑞士白',
    tagline: '纯白底与克制的翠绿',
    description: '以大留白、冷静浮层卡与利落转场突出产品功能与评测数据。',
    genres: ['product_demo', 'news', 'general'],
    tags: ['极简', '评测'],
    visualTheme: {
      background: '#ffffff',
      surface: '#f4f6f9',
      foreground: '#0f172a',
      accent: '#10b981',
      fontFamily: 'sans-serif',
      surfacePattern: 'clean',
      subtitleStyle: 'pill',
    },
    audioPackage: {
      bgmPresetId: 'minimal_focus',
      bgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'click',
      accentSfxId: 'pop',
    },
    preferredTransition: { type: 'whip_pan', durationTicks: transitionDurationTicks },
    transitionPalette: [
      { type: 'whip_pan', durationTicks: transitionDurationTicks },
      { type: 'blur_dissolve', durationTicks: transitionDurationTicks },
      { type: 'fade', durationTicks: 18_000 },
    ],
    pacing: { introSeconds: 2.5, beatSeconds: 4, outroSeconds: 2.5, silentReadingCpm: 225 },
  },
  {
    id: 'style_neon_pulse',
    name: '高燃暗黑霓虹',
    tagline: '黑紫底与荧光绿',
    description: '用强节拍、短促推镜与高饱和胶囊字幕突出短片和快节奏口播重音。',
    genres: ['kinetic', 'talking_head', 'vlog'],
    tags: ['霓虹', '快节奏', '口播'],
    visualTheme: {
      background: '#0b0714',
      surface: '#211037',
      foreground: '#fcf8ff',
      accent: '#c2ff23',
      fontFamily: 'sans-serif',
      surfacePattern: 'clean',
      subtitleStyle: 'pill',
      subtitleHighlightColor: '#ff43cd',
    },
    audioPackage: {
      bgmPresetId: 'tech_pulse',
      bgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'riser',
      accentSfxId: 'impact',
    },
    preferredTransition: { type: 'zoom_through', durationTicks: 18_000 },
    transitionPalette: [
      { type: 'zoom_through', durationTicks: 18_000 },
      { type: 'whip_pan', durationTicks: 18_000 },
      { type: 'film_flash', durationTicks: 15_000 },
    ],
    pacing: { introSeconds: 2, beatSeconds: 2.5, outroSeconds: 2, silentReadingCpm: 275 },
  },
  {
    id: 'style_riso',
    name: '撞色套印',
    tagline: '番茄红、炭黑与米白纸',
    description: '海报大字和半调网点，鼓点和纸张落版声强调节拍。',
    genres: ['kinetic', 'general'],
    tags: ['印刷', '音乐', '海报'],
    visualTheme: {
      background: '#fff0cb',
      surface: '#f5dba9',
      foreground: '#141313',
      accent: '#fa3824',
      fontFamily: 'sans-serif',
      surfacePattern: 'paper',
      subtitleStyle: 'pill',
      subtitleHighlightColor: '#fa3824',
    },
    audioPackage: {
      bgmPresetId: 'editorial_groove',
      bgmGainDb,
      duckingEnabled: true,
      duckingGainDb,
      introSfxId: 'paper_flip',
      accentSfxId: 'impact',
    },
    preferredTransition: { type: 'whip_pan', durationTicks: 18_000 },
    transitionPalette: [
      { type: 'whip_pan', durationTicks: 18_000 },
      { type: 'film_flash', durationTicks: 15_000 },
      { type: 'fade', durationTicks: 15_000 },
    ],
    pacing: { introSeconds: 1, beatSeconds: 2, outroSeconds: 1, silentReadingCpm: 240 },
  },
  ...studioStyles,
] as const;

/** 内置标识与风格定义同源，避免检索命中缺失的风格。 */
export const BuiltinStyleKitIdSchema = z.enum(styles.map(({ id }) => id));
export type BuiltinStyleKitId = z.infer<typeof BuiltinStyleKitIdSchema>;

/** 预览色板从实际成片主题派生，独立于工作台深浅外观。 */
export const BUILTIN_STYLE_KITS: readonly StyleKit[] = Object.freeze(
  styles.map((style) => {
    const { background, surface, foreground, accent } = style.visualTheme;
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

/** 历史粗剪 packId 到统一 StyleKit 的只读兼容映射，供旧调用方平滑过渡。 */
export const LEGACY_PACK_TO_STYLE_KIT_ID: Readonly<Record<DirectorPackId, BuiltinStyleKitId>> =
  Object.freeze({
    tech_explainer_scifi: 'style_deep_space',
    editorial_paper_essay: 'style_warm_editorial',
    engineering_blueprint: 'style_engineering_blueprint',
    short_vertical_punch: 'style_neon_pulse',
  });

/** 按旧版 packId 查找对应的统一 StyleKit 标识。 */
export function resolveLegacyPackStyleKitId(packId: DirectorPackId): BuiltinStyleKitId {
  return LEGACY_PACK_TO_STYLE_KIT_ID[packId];
}
