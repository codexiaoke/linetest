import { z } from 'zod';
import { IdSchema } from './fields.js';
import { PRINCIPLE_TEMPLATE_IDS } from './principle-templates.js';
import { BgmPresetIdSchema } from './speech.js';
import { AspectRatioSchema, TickSchema } from './time.js';
import { WorkVisualThemeSchema } from './work.js';

/** 内置可一键插入的确定性代码舞台与原理模板标识（Three.js / Canvas 2D）。 */
export const SceneTemplateIdSchema = z.enum([
  'three_hero_stage',
  'canvas_blueprint_orbit',
  'canvas_corkboard_stage',
  'canvas_wish_pond_stage',
  'canvas_chapter_title',
  'canvas_metric_hero',
  'canvas_flow_pipeline',
  ...PRINCIPLE_TEMPLATE_IDS,
]);
export type SceneTemplateId = z.infer<typeof SceneTemplateIdSchema>;

/** 内置零依赖程序化微音效预设标识。 */
export const SfxPresetIdSchema = z.enum([
  'pop',
  'whoosh',
  'ding',
  'check',
  'type',
  'swoosh',
  'stamp',
  'chime',
]);
export type SfxPresetId = z.infer<typeof SfxPresetIdSchema>;

/** 内置标准化 AI 导演风格套件标识（同时作为未来扩展模板包商店的标准清单契约）。 */
export const DirectorPackIdSchema = z.enum([
  'tech_explainer_scifi',
  'editorial_paper_essay',
  'engineering_blueprint',
  'short_vertical_punch',
]);
export type DirectorPackId = z.infer<typeof DirectorPackIdSchema>;

/** 标准化 AI 导演风格套件（Director Pack）完整契约，统一封装视觉主题、声音包装、推荐模板与节拍规范。 */
export const DirectorPackSchema = z.strictObject({
  id: DirectorPackIdSchema,
  name: z.string().min(1),
  tagline: z.string().min(1),
  description: z.string().min(1),
  version: z.string().min(1),
  license: z.string().min(1),
  defaultAspectRatio: AspectRatioSchema,
  visualTheme: WorkVisualThemeSchema,
  audioPackage: z.strictObject({
    bgmPresetId: BgmPresetIdSchema,
    bgmGainDb: z.number().min(-48).max(12),
    duckingEnabled: z.boolean(),
    duckingGainDb: z.number().min(-24).max(0),
    introSfxId: SfxPresetIdSchema,
    accentSfxId: SfxPresetIdSchema,
  }),
  recommendedTemplates: z.array(SceneTemplateIdSchema).min(1),
  preferredTransition: z.strictObject({
    type: z.enum(['cut', 'fade', 'slide', 'push', 'wipe', 'zoom_dissolve']),
    durationTicks: TickSchema.nonnegative(),
  }),
  pacing: z.strictObject({
    introSeconds: z.number().positive(),
    beatSeconds: z.number().positive(),
    outroSeconds: z.number().positive(),
    silentReadingCpm: z.number().min(60).max(600),
  }),
  directorNotes: IdSchema,
});
export type DirectorPack = z.infer<typeof DirectorPackSchema>;

/** 内置 4 套开箱即用的跨题材导演风格套件，支持一键粗剪与全片美学统一。 */
export const DIRECTOR_PACK_CATALOG: readonly DirectorPack[] = Object.freeze([
  DirectorPackSchema.parse({
    id: 'tech_explainer_scifi',
    name: '深空科技科普套件',
    tagline: '暗黑流光 + 矢量脉冲链路 + 宇宙氛围底乐',
    description:
      '面向 AI 原理、系统架构与硬核科技科普：深空冷光配色配高对比电青高亮，适合前 3 秒用数据反差钩住观众，再以四步链路拆解机制。',
    version: '1.0.0',
    license: 'MIT',
    defaultAspectRatio: '16:9',
    visualTheme: {
      background: '#0b101b',
      foreground: '#f8fafc',
      accent: '#38bdf8',
      fontFamily: 'sans-serif',
      presetId: 'cyber_dark',
      surfacePattern: 'dots',
      subtitleStyle: 'cinema',
      subtitleHighlightColor: '#38bdf8',
    },
    audioPackage: {
      bgmPresetId: 'cosmic_pad',
      bgmGainDb: -18,
      duckingEnabled: true,
      duckingGainDb: -12,
      introSfxId: 'whoosh',
      accentSfxId: 'ding',
    },
    recommendedTemplates: [
      'canvas_chapter_title',
      'canvas_flow_pipeline',
      'canvas_metric_hero',
      'three_hero_stage',
    ],
    preferredTransition: { type: 'fade', durationTicks: 18_000 },
    pacing: { introSeconds: 3, beatSeconds: 4.5, outroSeconds: 3, silentReadingCpm: 220 },
    directorNotes:
      '片头用 canvas_chapter_title 或 canvas_metric_hero 先抛反差结果，中段用 canvas_flow_pipeline 与原语图表拆解原理，底部保留 18% 影院字幕净空。',
  }),
  DirectorPackSchema.parse({
    id: 'editorial_paper_essay',
    name: '纸稿深度讲解套件',
    tagline: '米白手绘纸稿 + 琥珀墨色 + 极简专注底乐',
    description:
      '面向知识科普、论文精读与产品复盘：温暖制图纸面配衬线字体与克制低噪底乐，减少视觉压迫，适合清晰讲透因果权衡。',
    version: '1.0.0',
    license: 'MIT',
    defaultAspectRatio: '16:9',
    visualTheme: {
      background: '#f7f3ea',
      foreground: '#1c1917',
      accent: '#d97706',
      fontFamily: 'serif',
      presetId: 'draft_paper',
      surfacePattern: 'paper',
      subtitleStyle: 'cinema',
      subtitleHighlightColor: '#d97706',
    },
    audioPackage: {
      bgmPresetId: 'minimal_focus',
      bgmGainDb: -20,
      duckingEnabled: true,
      duckingGainDb: -10,
      introSfxId: 'swoosh',
      accentSfxId: 'stamp',
    },
    recommendedTemplates: ['canvas_chapter_title', 'canvas_corkboard_stage', 'canvas_metric_hero'],
    preferredTransition: { type: 'fade', durationTicks: 24_000 },
    pacing: { introSeconds: 3.5, beatSeconds: 5, outroSeconds: 3.5, silentReadingCpm: 200 },
    directorNotes:
      '亮底纸稿注意文字对比度，使用 canvas_corkboard_stage 展示权衡取舍，每幕只保留 1 个主体和 1 条精炼结论。',
  }),
  DirectorPackSchema.parse({
    id: 'engineering_blueprint',
    name: '工程蓝图拆解套件',
    tagline: '普鲁士蓝网格 + 科技脉冲 + 精准链路示意',
    description:
      '面向后端链路、协议栈与性能调优复盘：经典工程蓝图底板配冰蓝高光与规律电子节拍，强调因果严谨与前后同尺度证据。',
    version: '1.0.0',
    license: 'MIT',
    defaultAspectRatio: '16:9',
    visualTheme: {
      background: '#0d2542',
      foreground: '#e0f2fe',
      accent: '#38bdf8',
      fontFamily: 'sans-serif',
      presetId: 'blueprint',
      surfacePattern: 'blueprint',
      subtitleStyle: 'cinema',
      subtitleHighlightColor: '#38bdf8',
    },
    audioPackage: {
      bgmPresetId: 'tech_pulse',
      bgmGainDb: -19,
      duckingEnabled: true,
      duckingGainDb: -12,
      introSfxId: 'type',
      accentSfxId: 'check',
    },
    recommendedTemplates: ['canvas_blueprint_orbit', 'canvas_flow_pipeline', 'canvas_metric_hero'],
    preferredTransition: { type: 'cut', durationTicks: 0 },
    pacing: { introSeconds: 3, beatSeconds: 4.5, outroSeconds: 3, silentReadingCpm: 230 },
    directorNotes:
      '因果步骤之间优先硬切保持利落节奏，代码与链路图同色系沿用，关键数值对比使用 canvas_metric_hero 放大差异。',
  }),
  DirectorPackSchema.parse({
    id: 'short_vertical_punch',
    name: '9:16 爆款短视频套件',
    tagline: '暖白高辨识 + 竖屏大字反差 + 纪实低音节奏',
    description:
      '专为抖音、视频号、小红书与 Reels 竖屏短视频打造：开场 2.5 秒直接抛结论反差，居中单主体构图，底部预留 22% 安全字幕区。',
    version: '1.0.0',
    license: 'MIT',
    defaultAspectRatio: '9:16',
    visualTheme: {
      background: '#fafaf7',
      foreground: '#18181b',
      accent: '#6366f1',
      fontFamily: 'sans-serif',
      presetId: 'editorial_warm',
      surfacePattern: 'clean',
      subtitleStyle: 'cinema',
      subtitleHighlightColor: '#6366f1',
    },
    audioPackage: {
      bgmPresetId: 'documentary_bass',
      bgmGainDb: -17,
      duckingEnabled: true,
      duckingGainDb: -12,
      introSfxId: 'pop',
      accentSfxId: 'ding',
    },
    recommendedTemplates: ['canvas_chapter_title', 'canvas_metric_hero', 'canvas_flow_pipeline'],
    preferredTransition: { type: 'cut', durationTicks: 0 },
    pacing: { introSeconds: 2.5, beatSeconds: 3.5, outroSeconds: 2.5, silentReadingCpm: 260 },
    directorNotes:
      '竖屏 9:16 严格单列居中、短句大字，单句字幕尽量不超过 14 个汉字，前 3 秒必须出现视觉变化或数据反差。',
  }),
]);

/** 按标识查找内置导演风格套件。 */
export function findDirectorPack(id: DirectorPackId): DirectorPack | undefined {
  return DIRECTOR_PACK_CATALOG.find((pack) => pack.id === id);
}
