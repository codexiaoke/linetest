import { z } from 'zod';
import { NARRATION_DUCKING } from './audio-mix.js';
import { haveUniqueIds, IdSchema, NormalizedRectSchema } from './fields.js';
import {
  AspectOverridesSchema,
  ClipLocksSchema,
  EffectSpecSchema,
  TransformSchema,
  TransitionSpecSchema,
} from './composition.js';
import { ClipPayloadSchema } from './payload.js';
import { AssetRecordSchema, ClipReviewFlagSchema, ProvenanceSpecSchema } from './provenance.js';
import { hasVariableReference, resolveTemplateProps, WorkVariableSchema } from './variables.js';
import { AnchorSpecSchema, resolvePrimitiveObjects } from './scene.js';
import { PronunciationRuleSchema } from './speech.js';
import { AspectRatioSchema, RationalFpsSchema, TickRangeSchema, TickSchema } from './time.js';

export {
  clipVariableReferences,
  hasVariableReference,
  resolveTemplateProps,
  WorkVariableSchema,
  type WorkVariable,
  VariableReferenceSchema,
} from './variables.js';

const color = z.string().regex(/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i);

/** 成片底板纹理类型，仅作用于视频画面，与软件界面外观严格隔离。 */
export const WorkSurfacePatternSchema = z.enum(['dots', 'grid', 'paper', 'blueprint', 'clean']);

/** 成片字幕可用经典底条、紧凑胶囊或带柔和投影与关键词高亮的影院样式。 */
export const WorkSubtitleStyleSchema = z.enum(['bar', 'pill', 'cinema']);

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
  foreground: color,
  accent: color,
  fontFamily: IdSchema,
  presetId: VisualThemePresetIdSchema.optional(),
  surfacePattern: WorkSurfacePatternSchema.optional(),
  subtitleStyle: WorkSubtitleStyleSchema.optional(),
  /** 影院字幕的行内高亮配色，缺省沿用成片强调色。 */
  subtitleHighlightColor: color.optional(),
});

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
/** 候选以稳定 ID 寻址，切换版本不改变片段时间或所在轨道。 */
export const TakeSchema = z.strictObject({
  id: IdSchema,
  label: IdSchema,
  payload: ClipPayloadSchema,
});
/** 片段内部保留全部候选与采用指针；候选、节点与特效在各自作用域内唯一。 */
export const ClipSchema = z
  .strictObject({
    id: IdSchema,
    title: z.string(),
    range: TickRangeSchema,
    anchor: AnchorSpecSchema.optional(),
    cues: z
      .array(z.strictObject({ id: IdSchema, label: IdSchema, atTick: TickSchema.nonnegative() }))
      .refine(haveUniqueIds)
      .default([]),
    transform: TransformSchema.optional(),
    aspectOverrides: AspectOverridesSchema.default({}),
    takes: z.array(TakeSchema).min(1).refine(haveUniqueIds),
    activeTakeId: IdSchema,
    effects: z.array(EffectSpecSchema).refine(haveUniqueIds).default([]),
    locks: ClipLocksSchema.default(() => ({ locked: false, elementIds: [] })),
    provenance: z.array(ProvenanceSpecSchema).refine(haveUniqueIds).default([]),
    reviewFlag: ClipReviewFlagSchema.optional(),
  })
  .refine((clip) => clip.takes.some((take) => take.id === clip.activeTakeId), {
    path: ['activeTakeId'],
    message: '采用的候选必须存在',
  });
/** 轨道以内容语义分类，同一种类可有多条。 */
export const TrackKindSchema = z.enum(['main', 'overlay', 'cue', 'voice', 'audio']);
/** 轨道拥有其片段，片段移动时由命令修改归属。 */
export const TrackSchema = z.strictObject({
  id: IdSchema,
  kind: TrackKindSchema,
  title: z.string(),
  clips: z.array(ClipSchema),
  /** 音频混音控制，旧轨道缺省时保持可听且为 0 dB。 */
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
  gainDb: z.number().min(-48).max(12).optional(),
});
/** 作品级人声闪避控制，默认启用并按既有强度压低底乐。 */
export const WorkAudioMixConfigSchema = z.strictObject({
  duckingEnabled: z.boolean().default(true),
  duckingGainDb: z.number().min(-24).max(0).default(NARRATION_DUCKING.gainDb),
});
/** 创作者可在某个时刻圈记待办，可选关联片段和画面区域。 */
export const WorkAnnotationSchema = z.strictObject({
  id: IdSchema,
  atTick: TickSchema.nonnegative(),
  /** 时间段批注以 atTick 为起点，平移保留时长；省略时仍为单点批注。 */
  durationTicks: TickSchema.positive().optional(),
  clipId: IdSchema.optional(),
  region: NormalizedRectSchema.optional(),
  text: z.string().min(1),
  status: z.enum(['open', 'resolved']),
});
/** 精华版只保存主时间轴的半开区间；总时长取决于语义锚点，由内核按解析结果校验。 */
export const WorkCutSchema = z.strictObject({
  id: IdSchema,
  title: z.string().trim().min(1),
  segments: z
    .array(TickRangeSchema)
    .min(1)
    .refine(
      (segments) => segments.every((s, i) => s.startTick >= (segments[i - 1]?.endTick ?? 0)),
      '精华版区间必须按时间升序且互不重叠',
    ),
  aspectRatio: AspectRatioSchema.optional(),
});
/** 一份已按时间排序的精华版剪辑清单。 */
export type WorkCut = z.infer<typeof WorkCutSchema>;

/** 已解析的版本一作品内容，内存投影可包含本卡尚未转正的候选。 */
export const ProjectedWorkSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    metadata: z.strictObject({
      id: IdSchema,
      title: IdSchema,
      description: z.string().optional(),
      createdAt: z.iso.datetime().optional(),
      updatedAt: z.iso.datetime().optional(),
    }),
    aspectRatio: AspectRatioSchema,
    fps: RationalFpsSchema,
    visualTheme: WorkVisualThemeSchema,
    silentReadingCpm: SilentReadingCpmSchema.optional(),
    audioMix: WorkAudioMixConfigSchema.optional(),
    /** 旧作品缺省无变量，不补写空表。 */
    variables: z.array(WorkVariableSchema).refine(haveUniqueIds, '变量 ID 必须全片唯一').optional(),
    pronunciationDict: z.array(PronunciationRuleSchema).refine(haveUniqueIds).optional(),
    tracks: z.array(TrackSchema).refine(haveUniqueIds),
    cuts: z.array(WorkCutSchema).refine(haveUniqueIds).optional(),
    transitions: z.array(TransitionSpecSchema).refine(haveUniqueIds),
    annotations: z.array(WorkAnnotationSchema).refine(haveUniqueIds),
    assets: z.array(AssetRecordSchema).refine(haveUniqueIds),
  })
  .superRefine((work, ctx) => {
    const clips = work.tracks.flatMap((track) => track.clips);
    if (!haveUniqueIds(clips))
      ctx.addIssue({ code: 'custom', path: ['tracks'], message: '片段 ID 必须全片唯一' });
    const trackByClip = new Map(
      work.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, track.id] as const)),
    );
    const assets = new Map(work.assets.map((asset) => [asset.id, asset]));
    if (new Set(work.assets.map((asset) => asset.sha256)).size !== work.assets.length)
      ctx.addIssue({ code: 'custom', path: ['assets'], message: '重复的素材指纹' });
    for (const transition of work.transitions) {
      if (
        !trackByClip.has(transition.fromClipId) ||
        !trackByClip.has(transition.toClipId) ||
        (transition.soundAssetId !== undefined && !assets.has(transition.soundAssetId))
      )
        ctx.addIssue({
          code: 'custom',
          path: ['transitions'],
          message: '转场引用的片段或音效未登记',
        });
      else if (trackByClip.get(transition.fromClipId) !== trackByClip.get(transition.toClipId))
        ctx.addIssue({
          code: 'custom',
          path: ['transitions'],
          message: '转场两端必须位于同一轨道',
        });
    }
    for (const clip of clips) {
      for (const take of clip.takes) {
        const payload = take.payload;
        // 磁盘加载、导演制卡、待审投影和正式落盘均经过此处。未采用的候选也必须可随时切换。
        try {
          if (payload.kind === 'custom_scene')
            resolveTemplateProps(payload.templateId, payload.props, work.variables);
          if (payload.kind === 'primitive_scene' && hasVariableReference(payload.objects))
            resolvePrimitiveObjects(payload.objects, work.variables);
        } catch (error) {
          ctx.addIssue({
            code: 'custom',
            path: ['tracks'],
            message: `片段「${clip.title || clip.id}」（${clip.id}）候选「${take.label}」：${error instanceof Error ? error.message : String(error)}`,
          });
        }
        if (
          (payload.kind === 'media' || payload.kind === 'narration') &&
          payload.assetId !== undefined &&
          !assets.has(payload.assetId)
        )
          ctx.addIssue({ code: 'custom', path: ['assets'], message: '候选引用了未登记素材' });
        // 素材类型只能在作品边界确认，未采用候选也必须能随时安全切换。
        if (payload.kind !== 'media' || !payload.sourceAudio) continue;
        if (assets.get(payload.assetId)?.kind !== 'video')
          ctx.addIssue({ code: 'custom', path: ['tracks'], message: '只有视频素材可以设置原声' });
        if (payload.sourceAudio.mode === 'on') {
          const voice = assets.get(payload.sourceAudio.assetId);
          if (voice?.kind !== 'audio' || voice.location.kind !== 'archived')
            ctx.addIssue({ code: 'custom', path: ['assets'], message: '原声必须引用已归档音频' });
        }
      }
    }
  });
/** 版本一磁盘事实源要求所有候选均已转正，包括当前未采用的备选。 */
export const WorkDocumentSchema = ProjectedWorkSchema.refine(
  (work) =>
    work.tracks.every((track) =>
      track.clips.every((clip) =>
        clip.takes.every(
          ({ payload }) =>
            payload.kind !== 'custom_scene' || !payload.path.startsWith('scenes/.staging/'),
        ),
      ),
    ),
  { path: ['tracks'], message: '作品不能保存尚未转正的候选文件' },
);
/** 成片底板纹理类型。 */
export type WorkSurfacePattern = z.infer<typeof WorkSurfacePatternSchema>;
/** 成片字幕外观风格。 */
export type WorkSubtitleStyle = z.infer<typeof WorkSubtitleStyleSchema>;
/** 内置成片风格预设 ID。 */
export type VisualThemePresetId = z.infer<typeof VisualThemePresetIdSchema>;
/** 作品成片主题，与全局 UI 主题独立。 */
export type WorkVisualTheme = z.infer<typeof WorkVisualThemeSchema>;
/** 片段的一种可选实现。 */
export type Take = z.infer<typeof TakeSchema>;
/** 已校验候选引用的时间轴片段。 */
export type Clip = z.infer<typeof ClipSchema>;
/** 轨道语义分类。 */
export type TrackKind = z.infer<typeof TrackKindSchema>;
/** 作品中的一条轨道。 */
export type Track = z.infer<typeof TrackSchema>;
/** 解析后的作品级人声闪避设置，音量以 dB 表示。 */
export type WorkAudioMixConfig = z.infer<typeof WorkAudioMixConfigSchema>;
/** 可标记完成的创作者批注。 */
export type WorkAnnotation = z.infer<typeof WorkAnnotationSchema>;
/** 通过磁盘边界校验的作品清单。 */
export type WorkDocument = z.infer<typeof WorkDocumentSchema>;
