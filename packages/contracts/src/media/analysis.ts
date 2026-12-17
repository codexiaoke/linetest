import { z } from 'zod';
import { NormalizedRectSchema, Sha256Schema } from '../shared/fields.js';
import { RecognitionTranscriptSchema } from './recognition.js';
import { TickRangeSchema, TickSchema, TICKS_PER_SECOND } from '../shared/time.js';

/** 素材或镜头的结构化视觉场记，缺失字段表示尚未观察到相应信息。 */
export const VisualNoteSchema = z.strictObject({
  summary: z.string().trim().min(1).max(400),
  subjects: z.array(z.string().trim().min(1).max(48)).max(12).optional(),
  action: z.string().trim().min(1).max(200).optional(),
  visibleText: z.string().trim().min(1).max(400).optional(),
  suggestedRole: z.enum(['main', 'b_roll', 'evidence']).optional(),
});
export type VisualNote = z.infer<typeof VisualNoteSchema>;

/** 仅投影原素材时间与保留的台词，不改写原始识别结果。 */
export const CleanTranscriptSegmentSchema = TickRangeSchema.safeExtend({
  text: z.string().trim().min(1),
});
export type CleanTranscriptSegment = z.infer<typeof CleanTranscriptSegmentSchema>;

function orderedRanges(ranges: readonly z.infer<typeof TickRangeSchema>[]) {
  return ranges.every((range, i) => (ranges[i - 1]?.endTick ?? 0) <= range.startTick);
}

/**
 * 单个镜头区间（素材本地时间轴，单位为整数 ticks，`1 秒 = 60,000 ticks`）。
 *
 * 领域不变量：
 * 1. `index` 从 0 开始严格递增（`0, 1, ..., shots.length - 1`）；
 * 2. 左闭右开区间，满足 `0 <= startTick < endTick`；
 * 3. 相邻镜头无缝首尾相接：`shots[i].endTick === shots[i + 1].startTick`；
 * 4. 首镜头 `startTick === 0`，末镜头 `endTick` 等于完整视频时长（ticks）；
 * 5. `shots[0].score === 0`（片头非切点），其余镜头的 `score` 为该镜头起点的 `scdet` 分数；
 * 6. 当视频总时长不短于 `minShotDurationTicks` 时，所有镜头时长均不短于 `minShotDurationTicks`。
 */
export const ShotSchema = TickRangeSchema.safeExtend({
  index: z.int().nonnegative(),
  score: z.number().min(0).max(100),
  // 未评估与已经确认没有可用区间必须区分。
  usableRanges: z
    .array(TickRangeSchema)
    .refine(orderedRanges, '可用区间必须有序且互不重叠')
    .optional(),
  visualNote: VisualNoteSchema.optional(),
}).refine(
  (shot) =>
    !shot.usableRanges ||
    shot.usableRanges.every((r) => r.startTick >= shot.startTick && r.endTick <= shot.endTick),
  '可用区间必须位于镜头内',
);
export type Shot = Readonly<z.infer<typeof ShotSchema>>;

/** 导演与资源抽屉共用质量摘要。投影时仅保留档位与问题，省略逐镜计算数值。 */
export const ShotQualitySummarySchema = z.object({
  grade: z.enum(['good', 'warn', 'bad']),
  issues: z.array(z.enum(['blurry', 'dark', 'overexposed', 'shaky', 'unusable'])).max(5),
});

/** 亮度为全范围 8 位灰度，截断比例取 0～1。抖动为抽样画面偏离匀速轨迹的平均像素距离。 */
export const ShotQualitySchema = z
  .strictObject({
    ...ShotQualitySummarySchema.shape,
    sampleCount: z.int().positive(),
    laplacianVariance: z.number().nonnegative(),
    meanLuma: z.number().min(0).max(255),
    shadowClipRatio: z.number().min(0).max(1),
    highlightClipRatio: z.number().min(0).max(1),
    shakePx: z.number().nonnegative(),
  })
  .refine(
    ({ grade, issues }) =>
      (grade === 'good') === (issues.length === 0) &&
      new Set(issues).size === issues.length &&
      (!issues.includes('unusable') || grade === 'bad'),
    '画面质量档位与问题不一致',
  );
/** 单镜头的质量信号，未分析的旧缓存不填，不能视作已确认良好。 */
export type ShotQuality = z.infer<typeof ShotQualitySchema>;

/** 代表帧左上为原点，坐标与尺寸均按原画幅归一化，不含模型补边。 */
const box = NormalizedRectSchema.strip();
const detection = box.safeExtend({ confidence: z.number().min(0).max(1) });
const subject = box.safeExtend({ category: z.string().regex(/^[a-z ]{1,24}$/) });

/** 导演仅接收人脸数、主体类别和位置、文字框以及空白候选。null 表示无可用空白。 */
export const ShotCompositionSummarySchema = z.object({
  faceCount: z.int().min(0).max(64),
  subjects: z.array(subject).max(64),
  text: z.array(box).max(128),
  emptyArea: box.nullable(),
});

/** 完整检测用于抽屉和时间映射。缺失构图与已分析但没有目标是两种状态。 */
export const ShotCompositionSchema = ShotCompositionSummarySchema.extend({
  faces: z.array(detection).max(64),
  subjects: z.array(subject.safeExtend({ confidence: detection.shape.confidence })).max(64),
  text: z.array(detection).max(128),
})
  .strict()
  .refine((c) => c.faceCount === c.faces.length, '人脸数与检测框不符');
export type ShotComposition = z.infer<typeof ShotCompositionSchema>;

/**
 * 音频静音区间（素材本地时间轴，单位为整数 ticks，`1 秒 = 60,000 ticks`）。
 *
 * 领域不变量：左闭右开区间，`0 <= startTick < endTick`，数组按 `startTick` 严格升序且互不重叠。
 */
export const SilenceRangeSchema = TickRangeSchema;
export type SilenceRange = Readonly<z.infer<typeof SilenceRangeSchema>>;

const audible = z.strictObject({
  hasAudio: z.literal(true),
  silences: z
    .array(SilenceRangeSchema.readonly())
    .readonly()
    .refine(orderedRanges, '静音区间必须有序且互不重叠'),
  bpm: z.number().min(60).max(180).optional(),
  beats: z
    .array(TickSchema.nonnegative())
    .readonly()
    .refine(
      (beats) => beats.every((tick, i) => i === 0 || (beats[i - 1] ?? -1) < tick),
      '节拍刻度必须严格递增',
    )
    .optional(),
  integratedLoudnessLufs: z.number(),
  loudnessRangeLu: z.number().nonnegative(),
  truePeakDbtp: z.union([z.number(), z.literal(-Infinity)]),
});
function hasCompleteBeatGrid(audio: Pick<z.infer<typeof audible>, 'bpm' | 'beats'>) {
  return audio.bpm === undefined ? audio.beats === undefined : (audio.beats?.length ?? 0) >= 4;
}
const storedAudible = audible.extend({
  truePeakDbtp: z.union([z.number(), z.literal('-Infinity')]),
});
const beatGridMessage = '稳定节拍需同时提供速度与至少四个拍点';
const silent = z.strictObject({ hasAudio: z.literal(false) });
/**
 * 音频统计结果（可区分联合类型）：
 * - 源文件不包含音轨时返回 `{ hasAudio: false }`；
 * - 包含音轨时返回静音区间列表与 EBU R128 响度指标：
 *   - `integratedLoudnessLufs`：整体响度（LUFS）；
 *   - `loudnessRangeLu`：响度范围（LU）；
 *   - 稳定节拍提供每分钟拍数 `bpm` 与素材内严格递增的拍点 `beats`（ticks）。旧缓存可同时省略两项；
 *   - `truePeakDbtp`：真峰值（dBTP，全数字静音信号时为 `-Infinity`）。
 */
export const AudioAnalysisResultSchema = z.discriminatedUnion('hasAudio', [
  silent,
  audible.refine(hasCompleteBeatGrid, beatGridMessage),
]);
export type AudioAnalysisResult = Readonly<z.infer<typeof AudioAnalysisResultSchema>>;

/** JSON 不支持无穷数，缓存与工具回执以字符串保留全数字静音的负无穷峰值。 */
export const StoredAudioAnalysisSchema = z.discriminatedUnion('hasAudio', [
  silent,
  storedAudible.refine(hasCompleteBeatGrid, beatGridMessage),
]);

const publicAnalysisError = z
  .string()
  .min(1)
  .regex(/^[^/\\]+$/, '公开分析错误不能包含文件路径');

const transcriptUnavailable = [
  z.strictObject({ status: z.literal('no_audio') }),
  z.strictObject({ status: z.literal('not_applicable') }),
  z.strictObject({ status: z.literal('not_configured') }),
  z.strictObject({ status: z.literal('awaiting_consent') }),
  z.strictObject({ status: z.literal('failed'), error: publicAnalysisError }),
] as const;

/** 识别独立于画面与音频统计失败；云端待同意状态不会触发上传。 */
export const AssetTranscriptSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('done'), result: RecognitionTranscriptSchema }),
  ...transcriptUnavailable,
]);

// 两个入口使用相同的投影与校验，避免缓存可读而详情拒绝。
const understandingFields = {
  imageSize: z
    .strictObject({ widthPx: z.int().positive(), heightPx: z.int().positive() })
    .optional(),
  composition: ShotCompositionSchema.optional(),
  visualNote: VisualNoteSchema.optional(),
  cleanSegments: z
    .array(CleanTranscriptSegmentSchema)
    .refine(orderedRanges, '干净句段必须有序且互不重叠')
    .optional(),
};

/** 同一内容与算法版本共用一份理解；每个视频镜头恰好对应一张镜头内的代表帧。 */
export const AssetUnderstandingSchema = z
  .strictObject({
    analyzerRevision: z.int().positive(),
    sha256: Sha256Schema,
    kind: z.enum(['video', 'audio', 'image']),
    ...understandingFields,
    durationTicks: z.int().positive().optional(),
    // 画面质量可独立升级，绝不因缺失此版本重做切镜或转写。
    qualityRevision: z.int().positive().optional(),
    // 检测模型或预处理版本变化时，仅补构图，不失效基础分析或画面质量。
    compositionRevision: z.int().positive().optional(),
    shots: z.array(
      ShotSchema.safeExtend({
        quality: ShotQualitySchema.optional(),
        composition: ShotCompositionSchema.optional(),
      }),
    ),
    keyframes: z.array(
      z.strictObject({
        shotIndex: z.int().nonnegative(),
        tick: z.int().nonnegative(),
        sha256: Sha256Schema,
        file: z.string().regex(/^keyframes\/shot-\d+\.jpg$/),
      }),
    ),
    audio: StoredAudioAnalysisSchema,
    transcript: AssetTranscriptSchema,
    analyzedAt: z.iso.datetime(),
  })
  .refine(
    (v) =>
      v.kind === 'image'
        ? !v.audio.hasAudio && ['no_audio', 'not_applicable'].includes(v.transcript.status)
        : v.audio.hasAudio === (v.transcript.status !== 'no_audio'),
    '音轨与转写状态不一致',
  )
  .refine(
    (v) =>
      !v.cleanSegments || v.cleanSegments.every((s) => s.endTick <= (v.durationTicks ?? Infinity)),
    '干净句段超出素材时长',
  )
  .refine((v) => (v.kind === 'video' ? v.shots.length > 0 : v.shots.length === 0), '镜头只属于视频')
  .refine(
    (v) =>
      v.shots.every(
        (s, i) =>
          s.index === i &&
          (i === 0
            ? s.startTick === 0 && s.score === 0
            : v.shots[i - 1]?.endTick === s.startTick) &&
          (v.shots.length === 1 || s.endTick - s.startTick >= TICKS_PER_SECOND / 2) &&
          (v.durationTicks === undefined ||
            i < v.shots.length - 1 ||
            v.durationTicks === s.endTick),
      ),
    '镜头必须连续覆盖全片',
  )
  .refine(
    (v) =>
      v.keyframes.length === v.shots.length &&
      v.keyframes.every((k, i) => {
        const shot = v.shots[i];
        return (
          shot !== undefined &&
          k.shotIndex === i &&
          k.file === 'keyframes/shot-' + String(i).padStart(4, '0') + '.jpg' &&
          k.tick >= shot.startTick &&
          k.tick < shot.endTick
        );
      }),
    '每个镜头必须对应区间内的一张关键帧',
  );
export type AssetUnderstanding = z.infer<typeof AssetUnderstandingSchema>;

/** 可广播的素材分析进度。运行前尚无转写状态，失败与不支持均须有明确原因。 */
export const AssetAnalysisStatusSchema = z
  .strictObject({
    status: z.enum(['queued', 'running', 'done', 'failed', 'unsupported', 'skipped']),
    stage: z
      .enum(['shots', 'keyframes', 'audio', 'transcript', 'quality', 'composition'])
      .optional(),
    progress: z.number().min(0).max(1),
    error: publicAnalysisError.optional(),
    shotCount: z.int().nonnegative(),
    transcriptStatus: z
      .enum([
        'done',
        'no_audio',
        'not_applicable',
        'not_configured',
        'awaiting_consent',
        'transcribing',
        'failed',
      ])
      .optional(),
    segmentCount: z.int().nonnegative(),
  })
  .refine(
    (s) =>
      (s.status !== 'running' || s.stage !== undefined) &&
      (s.status !== 'done' || (s.progress === 1 && s.transcriptStatus !== undefined)) &&
      (!['unsupported', 'failed'].includes(s.status) || Boolean(s.error)),
    '分析状态与阶段或进度不一致',
  );
export type AssetAnalysisStatus = z.infer<typeof AssetAnalysisStatusSchema>;

/** 已核验的镜头与句段投影。搜索省略图片，详情中的 null 表示该镜头的关键帧不可用。 */
export const AssetUnderstandingDetailSchema = z.strictObject({
  ...understandingFields,
  shots: z.array(
    ShotSchema.safeExtend({
      jpeg: z.instanceof(Uint8Array).nullable().optional(),
      quality: ShotQualitySummarySchema.optional(),
      composition: ShotCompositionSchema.optional(),
    }),
  ),
  transcript: z.discriminatedUnion('status', [
    ...transcriptUnavailable,
    z.strictObject({ status: z.literal('done'), segments: z.array(CleanTranscriptSegmentSchema) }),
  ]),
});
/** 当前作品已登记素材可公开给工作台的理解结果。 */
export type AssetUnderstandingDetail = z.infer<typeof AssetUnderstandingDetailSchema>;

/** 精剪预览仅使用素材本地的整数刻度；省略选句时保留全部句子，空数组表示清空。 */
export const TalkingHeadPreviewOptionsSchema = z
  .strictObject({
    selectedSegmentIndices: z.array(z.int().nonnegative()).optional(),
    trimLongPauses: z.boolean().optional(),
    maxPauseTicks: z.int().nonnegative().optional(),
    keepPauseTicks: z.int().nonnegative().optional(),
    removeFillers: z.boolean().optional(),
    jumpCutPunchIn: z.boolean().optional(),
    punchInScale: z.number().min(1.03).max(1.2).optional(),
  })
  .refine(
    (o) => (o.keepPauseTicks ?? 0) <= (o.maxPauseTicks ?? 27_000),
    '气口保留时长不能超过阈值',
  );
export type TalkingHeadPreviewOptions = z.infer<typeof TalkingHeadPreviewOptionsSchema>;

/** 工作台只接收逐句标记及精剪统计，原声和内部入轨计划由宿主持有。 */
export const TalkingHeadPreviewSchema = z.strictObject({
  sentences: z.array(
    z.strictObject({
      segmentIndex: z.int().nonnegative(),
      sourceRange: TickRangeSchema,
      text: z.string(),
      selected: z.boolean(),
      kept: z.boolean(),
      removedRanges: z.array(
        TickRangeSchema.safeExtend({
          reason: z.enum(['pause', 'filler', 'repeat', 'unselected']),
        }),
      ),
    }),
  ),
  keptSegmentCount: z.int().nonnegative(),
  removedPauseCount: z.int().nonnegative(),
  removedFillerCount: z.int().nonnegative(),
  removedRepeatCount: z.int().nonnegative(),
  punchInCount: z.int().nonnegative(),
  originalDurationTicks: z.int().nonnegative(),
  editedDurationTicks: z.int().nonnegative(),
  savedDurationTicks: z.int().nonnegative(),
  wordLevelAvailable: z.boolean(),
});
export type TalkingHeadPreview = z.infer<typeof TalkingHeadPreviewSchema>;

/** 抽屉与导演共用的台词检索键，忽略大小写、空白和标点。 */
export function normalizeTranscriptText(text: string) {
  // 大写再小写可折叠 ß/SS 与希腊词尾 sigma，NFKC 统一兼容字符与全半角。
  return text
    .normalize('NFKC')
    .replace(/[^ı]+/gu, (part) => part.toUpperCase().toLowerCase().replace(/ς/g, 'σ'))
    .replace(/[\s\p{P}]/gu, '');
}
