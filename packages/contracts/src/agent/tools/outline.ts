import { FilmFontSchema } from '../../work/film-fonts.js';
import { z } from 'zod';
import { UserRequestFields } from '../acp.js';
import { BgmPresetIdSchema, PronunciationRuleSchema } from '../../media/speech.js';
import { IdSchema, WorkTitleSourceSchema } from '../../shared/fields.js';
import {
  AspectRatioSchema,
  RationalFpsSchema,
  TickRangeSchema,
  TickSchema,
} from '../../shared/time.js';
import { WorkVariableSchema } from '../../shared/variables-schema.js';
import { ModificationCardSchema } from '../../work/modification-card.js';
import {
  TrackKindSchema,
  WorkAnnotationSchema,
  WorkAudioMixConfigSchema,
  WorkDocumentSchema,
  WorkVisualThemeSchema,
} from '../../work/work.js';
import {
  assetInventory,
  clipSeconds,
  provenanceMatches,
  sceneSource,
  singleClipInspectionOutput,
} from './inspection.js';
import { TemplateToolSchemas } from './templates.js';
import { customSceneSourcePath, originalAudio, sec } from './shared.js';

/** 只有宿主能判定完整权限下是否跳过请求。 */
export const askUserTool = {
  description:
    '右侧出请求卡：pick_files 选素材入库；transcribe_consent 同意云识别；record_voice 录口播；form 一次收齐多选偏好（可附选素材）；confirm 请用户点头，purpose=start 用于新片开工，polish 用于返工到上限后。发出后结束本轮，用户完成后自动回执。',
  input: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('pick_files'),
      reason: UserRequestFields.reason,
      accept: UserRequestFields.accept.optional(),
      multiple: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal('transcribe_consent'),
      reason: UserRequestFields.reason,
      assetIds: UserRequestFields.assetIds,
    }),
    z.object({
      kind: z.literal('record_voice'),
      reason: UserRequestFields.reason,
      script: UserRequestFields.script,
    }),
    z.object({
      kind: z.literal('form'),
      reason: UserRequestFields.reason,
      // 先清理模型附带的字段，再沿用请求卡的数量和问题 ID 唯一性校验。
      fields: z
        .array(UserRequestFields.fields.element.strip())
        .min(1)
        .max(4)
        .pipe(UserRequestFields.fields),
      accept: UserRequestFields.accept.optional(),
      multiple: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal('confirm'),
      purpose: UserRequestFields.purpose,
      reason: UserRequestFields.reason,
    }),
  ]),
  output: z.union([
    z.strictObject({ requestId: IdSchema, status: z.literal('pending') }),
    z.strictObject({
      skipped: z.literal(true),
      mode: z.literal('full_access'),
      message: z.string().min(1),
    }),
  ]),
};

// 限制大纲增量，长作品按片段和成片时间续查。循环只列查询起点起一轮内的实际落点。
export const MAX_BGM_CLIPS = 8;
export const MAX_BGM_BEATS = 64;
const musicClip = z.strictObject({
  clipId: IdSchema,
  assetId: IdSchema,
  startSec: sec,
  endSec: sec,
  presetId: BgmPresetIdSchema.optional(),
});
const beatSeconds = z.array(sec).max(MAX_BGM_BEATS);
const musicBeats = z.discriminatedUnion('status', [
  musicClip.extend({
    status: z.enum([
      'analysis_unavailable',
      'no_beats',
      'unsupported_playback',
      'unknown_duration',
    ]),
  }),
  musicClip.extend({
    status: z.literal('ready'),
    bpm: z.number().positive(),
    beatsSec: beatSeconds,
    beatsPerBar: z.int().positive().optional(),
    downbeatsSec: beatSeconds.optional(),
    repeatEverySec: z.number().positive().optional(),
    truncated: z.literal(true).optional(),
    // 变速音轨当前不能混音，仍可按目标速度投影供导演排时。
    timingOnly: z.literal(true).optional(),
  }),
]);

const outline = z
  .strictObject({
    workId: IdSchema,
    referenceFolder: z
      .strictObject({
        folderId: IdSchema.describe('导入这个文件夹里的图/视/音频时，importFrom 填的 folderId。'),
        path: z
          .string()
          .min(1)
          .describe(
            '作品的参考素材落盘目录。自有工具截图、生成的图片/视频/配音/音乐/音效存到这里，文件名就是导入时的 relativePath。',
          ),
      })
      .optional(),
    title: IdSchema,
    titleSource: WorkTitleSourceSchema,
    aspectRatio: AspectRatioSchema,
    fps: RationalFpsSchema,
    totalDurationTicks: TickSchema.nonnegative(),
    totalDurationSec: sec,
    cuts: z
      .array(
        z.strictObject({
          id: IdSchema,
          title: IdSchema,
          segmentCount: z.int().positive(),
          totalDurationTicks: TickSchema.positive(),
          aspectRatio: AspectRatioSchema.optional(),
        }),
      )
      .default([]),
    visualTheme: WorkVisualThemeSchema,
    fonts: z.array(FilmFontSchema).readonly(),
    templateContext: WorkDocumentSchema.shape.templateContext,
    audioMix: WorkAudioMixConfigSchema.optional(),
    bgmBeats: z.array(musicBeats).max(MAX_BGM_CLIPS).optional(),
    bgmBeatsTruncated: z.literal(true).optional(),
    /** 同课程其他课节已经使用过的底乐清单，供导演在系列作品中主动避重。 */
    courseUsedBgm: z
      .array(
        z.strictObject({
          episodeTitle: z.string().min(1),
          presetId: BgmPresetIdSchema.optional(),
          title: z.string().min(1),
        }),
      )
      .max(30)
      .optional(),
    pronunciationDict: z.array(PronunciationRuleSchema).default([]),
    variables: z.array(WorkVariableSchema.extend({ clipIds: z.array(IdSchema) })).default([]),
    pendingCardCount: z.int().nonnegative().default(0),
    planCards: z
      .array(
        z.strictObject({
          shortId: IdSchema,
          plan: ModificationCardSchema.shape.plan.unwrap(),
          status: ModificationCardSchema.shape.status,
          reason: z.string().optional(),
        }),
      )
      .optional(),
    annotations: z
      .array(
        WorkAnnotationSchema.pick({
          id: true,
          atTick: true,
          durationTicks: true,
          clipId: true,
          text: true,
        }),
      )
      .max(50)
      .optional(),
    annotationsTruncated: z.literal(true).optional(),
    tracks: z.array(
      z.strictObject({
        id: IdSchema,
        kind: TrackKindSchema,
        title: z.string(),
        clips: z.array(
          z.strictObject({
            id: IdSchema,
            title: z.string(),
            range: TickRangeSchema,
            ...clipSeconds,
            locked: z.boolean(),
            kind: z.enum(['media', 'primitive_scene', 'custom_scene', 'narration']).optional(),
            activeTakeLabel: z.string().optional(),
            originalAudio,
            takeCount: z.int().nonnegative().optional(),
            preview: z.string().optional(),
          }),
        ),
      }),
    ),
  })
  .extend({ inventory: assetInventory.optional() });

const skillFile = z.string().regex(/^[^/\\\0]+\.md$/u, '请传 references 目录中的 Markdown 文件名');
const skill = z.object({ name: IdSchema, file: skillFile.optional() });
const filters = TemplateToolSchemas.search_templates.input.shape;

/** 未选片段、源码、技能或模板时，宿主默认返回带素材清单的大纲。指定查询时可显式并读。 */
export const inspectWorkTool = {
  description:
    '开工传 {} 取大纲、素材（外接通道含 localPath 可直接用自有工具只读分析）与授权目录。自有工具生成的图片/视频/音频或截图存进 referenceFolder.path，再用 inspect_media 的 importFrom 导入。bgmBeats 是底乐拍点秒数，downbeatsSec 是小节重拍。clipId/clipIds 查片段，path 读源码，source 查出处，listSkills/skill/skills 读技能，templateQuery/templateId 查模板，sfxQuery 搜音效。可加 includeOutline 并读。',
  input: z.object({
    includeOutline: z.boolean().optional(),
    bgmClipId: IdSchema.optional().describe(
      '只看这一段底乐的拍点。传保留原声的视频片段时，会现场检测它的音轨。',
    ),
    beatFromSec: sec
      .optional()
      .describe('从成片第几秒开始列拍点。每段一次最多 64 拍，后面的用它续查。'),
    includeAssets: z.boolean().default(true),
    clipId: IdSchema.optional(),
    clipIds: z.array(IdSchema).min(1).max(32).optional(),
    includeAllTakes: z.boolean().optional(),
    includeWords: z.boolean().optional(),
    includeSource: z.boolean().optional(),
    includeProvenance: z.boolean().optional(),
    source: IdSchema.optional(),
    path: customSceneSourcePath.optional(),
    listSkills: z.boolean().optional(),
    skill: z.union([z.string(), skill.partial({ name: true })]).optional(),
    skills: z.array(skill).min(1).max(12).optional(),
    sfxQuery: z.string().trim().min(1).max(96).optional(),
    templateQuery: filters.query,
    templateKind: filters.kind,
    templateGenre: filters.genre,
    templateAspectRatio: filters.aspectRatio,
    templateLimit: filters.limit,
    templateId: TemplateToolSchemas.inspect_template.input.shape.id.optional(),
  }),
  output: z.strictObject({
    outline: outline.optional(),
    clips: z.array(singleClipInspectionOutput).optional(),
    sceneSource: sceneSource.optional(),
    provenance: provenanceMatches.optional(),
    markdown: z.string().optional(),
    soundEffects: z
      .array(
        z.strictObject({
          sfxId: IdSchema,
          label: z.string(),
          category: z.string(),
          mood: z.string(),
          intensity: z.string(),
          source: z.string(),
          description: z.string(),
          durationSec: sec,
          peakSec: sec,
        }),
      )
      .optional(),
    templates: TemplateToolSchemas.search_templates.output.optional(),
    template: TemplateToolSchemas.inspect_template.output.optional(),
  }),
};
