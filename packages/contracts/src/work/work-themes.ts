import { FilmFontIdSchema } from './film-fonts.js';
import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';

const color = z.string().regex(/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i);

/** 成片底板纹理类型，仅作用于视频画面，与软件界面外观严格隔离。 */
export const WorkSurfacePatternSchema = z.enum(['dots', 'grid', 'paper', 'blueprint', 'clean']);

/** 成片字幕可用经典底条、紧凑胶囊、影院字幕或无底条口播粗字，均仅保留静态关键词高亮。 */
export const WorkSubtitleStyleSchema = z.enum(['bar', 'pill', 'cinema', 'kinetic_bold']);

/** 静音排时的阅读语速，单位为字/分钟；未配置时调用方使用 220。 */
export const SilentReadingCpmSchema = z.number().min(60).max(600);

/** 内置 5 套跨领域成片视觉主题预设标识。 */
export const VisualThemePresetIdSchema = z.enum([
  'cyber_dark',
  'draft_paper',
  'blueprint',
  'review_light',
  'editorial_warm',
]);

/** 成片仅使用作品自身提供的色板与字体，预览窗和离屏窗口读取同一份值。 */
export const WorkVisualThemeSchema = z.strictObject({
  background: color,
  /** 卡片与浮层表面色，缺省时由渲染层按底色明暗极性派生，不改写旧作品文档形状。 */
  surface: color.optional(),
  foreground: color,
  accent: color,
  fontFamily: FilmFontIdSchema.or(IdSchema).describe(
    '成片字体可用大纲 fonts 中的 id 或旧字体名称。',
  ),
  presetId: VisualThemePresetIdSchema.optional(),
  surfacePattern: WorkSurfacePatternSchema.optional(),
  subtitleStyle: WorkSubtitleStyleSchema.optional(),
  /** 字幕静态关键词的高亮配色，缺省沿用成片强调色。 */
  subtitleHighlightColor: color.optional(),
});

/** 成片底板纹理类型。 */
export type WorkSurfacePattern = z.infer<typeof WorkSurfacePatternSchema>;
/** 成片字幕外观风格。 */
export type WorkSubtitleStyle = z.infer<typeof WorkSubtitleStyleSchema>;
/** 内置成片风格预设 ID。 */
export type VisualThemePresetId = z.infer<typeof VisualThemePresetIdSchema>;
/** 作品成片主题，与全局 UI 主题独立。 */
export type WorkVisualTheme = z.infer<typeof WorkVisualThemeSchema>;

/** 跨领域内置成片视觉风格预设（暗黑流光、米白纸稿、工程蓝图、评测浅灰、暖白文档）。 */
export const WORK_VISUAL_THEME_PRESETS = [
  {
    id: 'cyber_dark',
    label: '暗黑流光',
    description: '深邃暗底与电光青点缀，适合架构演进、AI 与代码演示',
    theme: {
      background: '#0b101b',
      foreground: '#f8fafc',
      accent: '#38bdf8',
      fontFamily: 'sans-serif',
      presetId: 'cyber_dark',
      surfacePattern: 'dots',
    },
  },
  {
    id: 'draft_paper',
    label: '米白纸稿',
    description: '温暖制图纸张与琥珀墨色，适合科普叙事与手绘分镜',
    theme: {
      background: '#f7f3ea',
      foreground: '#1c1917',
      accent: '#d97706',
      fontFamily: 'serif',
      presetId: 'draft_paper',
      surfacePattern: 'paper',
    },
  },
  {
    id: 'blueprint',
    label: '工程蓝图',
    description: '普鲁士蓝制图网格与冰蓝线条，适合系统拆解与硬核原理',
    theme: {
      background: '#0d2542',
      foreground: '#e0f2fe',
      accent: '#38bdf8',
      fontFamily: 'sans-serif',
      presetId: 'blueprint',
      surfacePattern: 'blueprint',
    },
  },
  {
    id: 'review_light',
    label: '评测浅灰',
    description: '冷静浅灰底板与翠绿高亮，适合数据对比、硬件评测与榜单',
    theme: {
      background: '#f4f6f9',
      foreground: '#0f172a',
      accent: '#10b981',
      fontFamily: 'sans-serif',
      presetId: 'review_light',
      surfacePattern: 'grid',
    },
  },
  {
    id: 'editorial_warm',
    label: '暖白文档',
    description: '极简暖白画布与靛蓝强调，适合论文精读、课程讲解与口播',
    theme: {
      background: '#fafaf7',
      foreground: '#18181b',
      accent: '#6366f1',
      fontFamily: 'sans-serif',
      presetId: 'editorial_warm',
      surfacePattern: 'clean',
    },
  },
] as const satisfies readonly {
  readonly id: VisualThemePresetId;
  readonly label: string;
  readonly description: string;
  readonly theme: WorkVisualTheme;
}[];

/** 新作品的初始成片色板，与工作台外观独立。 */
export const DEFAULT_WORK_VISUAL_THEME = {
  background: '#101215',
  foreground: '#ffffff',
  accent: '#65bcff',
  fontFamily: 'sans-serif',
} as const satisfies WorkVisualTheme;
