import { z } from 'zod';
import { CreativeGuideSchema } from '../templates/creative-guide.js';
import { PronunciationRuleSchema } from '../media/speech.js';
import { NARRATION_DUCKING } from '../shared/audio-mix-defaults.js';
import { TemplateIdSchema } from '../templates/scene-template-meta.js';
import {
  haveUniqueIds,
  IdSchema,
  NormalizedRectSchema,
  WorkTitleSourceSchema,
} from '../shared/fields.js';
import {
  AspectRatioSchema,
  RationalFpsSchema,
  TickRangeSchema,
  TickSchema,
} from '../shared/time.js';
import {
  hasVariableReference,
  WorkVariableSchema,
  type WorkVariable,
} from '../shared/variables-schema.js';
import {
  AspectOverridesSchema,
  ClipLocksSchema,
  EffectSpecSchema,
  TransformSchema,
  TransitionSpecSchema,
} from './composition.js';
import { ClipPayloadSchema } from './payload.js';
import {
  AssetRecordSchema,
  ClipReviewFlagSchema,
  ProvenanceSpecSchema,
  type AssetRecord,
} from './provenance.js';
import { AnchorSpecSchema, resolvePrimitiveObjects } from './scene.js';
import { resolveTemplateProps } from './variables-resolve.js';
import { SilentReadingCpmSchema, WorkVisualThemeSchema } from './work-themes.js';

export {
  DEFAULT_WORK_VISUAL_THEME,
  SilentReadingCpmSchema,
  VisualThemePresetIdSchema,
  WORK_VISUAL_THEME_PRESETS,
  WorkSubtitleStyleSchema,
  WorkSurfacePatternSchema,
  WorkVisualThemeSchema,
  type VisualThemePresetId,
  type WorkSubtitleStyle,
  type WorkSurfacePattern,
  type WorkVisualTheme,
} from './work-themes.js';
export {
  hasVariableReference,
  VariableReferenceSchema,
  WorkVariableSchema,
  type WorkVariable,
} from '../shared/variables-schema.js';
export { clipVariableReferences, resolveTemplateProps } from './variables-resolve.js';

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

function validateWorkTransitions(
  transitions: readonly z.infer<typeof TransitionSpecSchema>[],
  trackByClip: ReadonlyMap<string, string>,
  assets: ReadonlyMap<string, AssetRecord>,
  ctx: z.RefinementCtx,
): void {
  for (const transition of transitions) {
    const missingClip =
      !trackByClip.has(transition.fromClipId) || !trackByClip.has(transition.toClipId);
    const missingSound =
      transition.soundAssetId !== undefined && !assets.has(transition.soundAssetId);
    if (missingClip || missingSound) {
      ctx.addIssue({
        code: 'custom',
        path: ['transitions'],
        message: '转场引用的片段或音效未登记',
      });
      continue;
    }
    if (trackByClip.get(transition.fromClipId) !== trackByClip.get(transition.toClipId)) {
      ctx.addIssue({ code: 'custom', path: ['transitions'], message: '转场两端必须位于同一轨道' });
    }
  }
}

function validateTakeVariables(
  clip: Clip,
  take: Take,
  variables: readonly WorkVariable[] | undefined,
  ctx: z.RefinementCtx,
): void {
  const { payload } = take;
  try {
    if (payload.kind === 'custom_scene') {
      resolveTemplateProps(payload.templateId, payload.props, variables);
    }
    if (payload.kind === 'primitive_scene' && hasVariableReference(payload.objects)) {
      resolvePrimitiveObjects(payload.objects, variables);
    }
  } catch (error) {
    ctx.addIssue({
      code: 'custom',
      path: ['tracks'],
      message: `片段「${clip.title || clip.id}」（${clip.id}）候选「${take.label}」：${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

function validateTakeAssets(
  take: Take,
  assets: ReadonlyMap<string, AssetRecord>,
  ctx: z.RefinementCtx,
): void {
  const { payload } = take;
  const needsAsset = payload.kind === 'media' || payload.kind === 'narration';
  if (needsAsset && payload.assetId !== undefined && !assets.has(payload.assetId)) {
    ctx.addIssue({ code: 'custom', path: ['assets'], message: '候选引用了未登记素材' });
  }
  if (payload.kind !== 'media' || !payload.sourceAudio) return;
  if (assets.get(payload.assetId)?.kind !== 'video') {
    ctx.addIssue({ code: 'custom', path: ['tracks'], message: '只有视频素材可以设置原声' });
  }
  if (payload.sourceAudio.mode !== 'on') return;
  const voice = assets.get(payload.sourceAudio.assetId);
  if (voice?.kind !== 'audio' || voice.location.kind !== 'archived') {
    ctx.addIssue({ code: 'custom', path: ['assets'], message: '原声必须引用已归档音频' });
  }
}

/** 已解析的版本一作品内容，内存投影可包含本卡尚未转正的候选。 */
export const ProjectedWorkSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    metadata: z.strictObject({
      id: IdSchema,
      title: IdSchema,
      /** 旧作品缺省时一律视为用户命名，禁止自动覆盖，也不在解析或保存时补写。 */
      titleSource: WorkTitleSourceSchema.optional(),
      description: z.string().optional(),
      createdAt: z.iso.datetime().optional(),
      updatedAt: z.iso.datetime().optional(),
    }),
    aspectRatio: AspectRatioSchema,
    fps: RationalFpsSchema,
    visualTheme: WorkVisualThemeSchema,
    /** 创作指导随作品固化。风格包仅记录来源，渲染仍以主题与画面为准。 */
    templateContext: z
      .strictObject({
        guide: CreativeGuideSchema.optional(),
        styleKitId: TemplateIdSchema.optional(),
      })
      .optional(),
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
    if (!haveUniqueIds(clips)) {
      ctx.addIssue({ code: 'custom', path: ['tracks'], message: '片段 ID 必须全片唯一' });
    }
    const trackByClip = new Map(
      work.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, track.id] as const)),
    );
    const assets = new Map(work.assets.map((asset) => [asset.id, asset]));
    if (new Set(work.assets.map((asset) => asset.sha256)).size !== work.assets.length) {
      ctx.addIssue({ code: 'custom', path: ['assets'], message: '重复的素材指纹' });
    }
    validateWorkTransitions(work.transitions, trackByClip, assets, ctx);
    for (const clip of clips) {
      for (const take of clip.takes) {
        validateTakeVariables(clip, take, work.variables, ctx);
        validateTakeAssets(take, assets, ctx);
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

/** 通过磁盘边界校验的作品清单。 */
export type WorkDocument = z.infer<typeof WorkDocumentSchema>;
