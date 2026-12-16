import { z } from 'zod';
import { BgmPresetIdSchema, PronunciationRuleSchema } from '../../media/speech.js';
import { VlogMontageOptionsSchema, VlogMontagePreviewSchema } from '../../media/vlog-montage.js';
import { IdSchema, StagingScenePathSchema } from '../../shared/fields.js';
import {
  AspectRatioSchema,
  TickRangeSchema,
  TickSchema,
  TICKS_PER_SECOND,
} from '../../shared/time.js';
import { hasVariableReference } from '../../shared/variables-schema.js';
import {
  DirectorPackIdSchema,
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
} from '../../templates/director-packs.js';
import {
  isPrincipleTemplateId,
  validatePrincipleTemplateProps,
} from '../../templates/principle-templates.js';
import { TransformFitSchema } from '../../work/composition.js';
import { PrimitiveSceneSchema } from '../../work/scene.js';
import { SilentReadingCpmSchema, WorkAudioMixConfigSchema } from '../../work/work.js';
import {
  clickZoomReceipt,
  originalAudioWarnings,
  overlayPlacementsResult,
  proposalOptions,
  proposedCard,
} from './shared.js';

function buildAudioPackageInput() {
  const gainDb = z.number().min(-48).max(12).optional();
  const music = {
    presetId: BgmPresetIdSchema.optional(),
    assetId: IdSchema.optional(),
    trackId: IdSchema.optional(),
    gainDb,
    fadeInTicks: TickSchema.nonnegative().optional(),
    fadeOutTicks: TickSchema.nonnegative().optional(),
  };
  const oneSource = (v: { presetId?: string | undefined; assetId?: string | undefined }) =>
    (v.presetId === undefined) !== (v.assetId === undefined);
  const sourceError = '底乐必须在 presetId 和 assetId 中二选一';
  const segment = TickRangeSchema.safeExtend({
    ...music,
    loop: z.boolean().default(true),
  }).refine(oneSource, sourceError);
  return z
    .strictObject({
      summary: IdSchema,
      bgm: z
        .strictObject({ ...music, loopToEnd: z.boolean().default(true) })
        .refine(oneSource, sourceError)
        .optional()
        .describe(
          '底乐 {presetId 或音频 assetId,trackId?,loopToEnd?,gainDb?,fadeInTicks?,fadeOutTicks?}。叙事可用 pulse_investigation、editorial_groove，更多见 voice-audio 的 audio.md',
        ),
      bgmSegments: z
        .array(segment)
        .min(1)
        .max(16)
        .superRefine((segments, ctx) => {
          const sorted = segments.toSorted((a, b) => a.startTick - b.startTick);
          for (const [i, part] of sorted.entries()) {
            const prev = sorted[i - 1];
            if (!prev || prev.endTick <= part.startTick) continue;
            const overlap = Math.min(prev.endTick, part.endTick) - part.startTick;
            const index = segments.indexOf(part);
            ctx.addIssue({
              code: 'custom',
              path: [index, 'startTick'],
              message: `底乐第 ${segments.indexOf(prev) + 1} 段与第 ${index + 1} 段重叠 ${overlap} 刻度（${Number((overlap / TICKS_PER_SECOND).toFixed(6))} 秒），后段 startTick 应 ≥ ${prev.endTick}`,
            });
            break;
          }
        })
        .optional()
        .describe(
          '与 bgm 互斥，≤16 段。后段 startTick ≥ 前段 endTick，淡入淡出在段内，loop 默认开',
        ),
      sfx: z
        .array(
          z.strictObject({
            sfxId: SfxPresetIdSchema,
            startTick: TickSchema.nonnegative(),
            trackId: IdSchema.optional(),
            gainDb,
          }),
        )
        .max(64)
        .optional()
        .describe(
          '音效 ≤64 条 [{sfxId,startTick,trackId?,gainDb?}]，如 marker、paper_flip、impact、riser、alert、glitch、bubble、shutter',
        ),
      audioMix: WorkAudioMixConfigSchema.optional().describe(
        '人声闪避 { duckingEnabled, duckingGainDb }',
      ),
      ...proposalOptions,
    })
    .refine((v) => !(v.bgm && v.bgmSegments), 'bgm 与 bgmSegments 互斥，只能指定一项')
    .refine(
      (v) => Boolean(v.bgm || v.bgmSegments?.length || v.sfx?.length || v.audioMix),
      '音频包装至少需要指定底乐、微音效或混音配置之一',
    );
}

/** 按所选类型生成剪辑修改卡。各分支共用宿主校验和结果契约。 */
export const AutoEditBranches = {
  talking_head_cut: {
    input: z
      .strictObject({
        summary: IdSchema,
        assetId: IdSchema,
        selectedSegmentIndices: z.array(z.int().nonnegative()).optional(),
        trimLongPauses: z.boolean().optional(),
        maxPauseSeconds: z.number().nonnegative().optional(),
        keepPauseSeconds: z.number().nonnegative().optional(),
        removeFillers: z.boolean().optional(),
        jumpCutPunchIn: z.boolean().optional(),
        punchInScale: z.number().min(1.03).max(1.2).optional(),
        subtitleStyle: z.enum(['cinema', 'bar', 'pill']).optional(),
        startTick: TickSchema.nonnegative().optional(),
        replaceClipId: IdSchema.optional().describe(
          '原片在主画面轨上的片段 ID。传入后精剪版放在原片位置，原片与原声移除，后面内容前移接上',
        ),
        mainTrackId: IdSchema.optional(),
        voiceTrackId: IdSchema.optional(),
        ...proposalOptions,
      })
      .refine((input) => input.replaceClipId === undefined || input.startTick === undefined, {
        path: ['startTick'],
        message: '替换原片时不能再指定 startTick',
      }),
    output: proposedCard.extend({
      keptSegmentCount: z.int().positive(),
      removedPauseCount: z.int().nonnegative(),
      removedFillerCount: z.int().nonnegative(),
      removedRepeatCount: z.int().nonnegative().optional(),
      punchInCount: z.int().nonnegative(),
      originalDurationTicks: TickSchema.positive(),
      editedDurationTicks: TickSchema.positive(),
      savedDurationTicks: TickSchema.nonnegative(),
      createdMainClipIds: z.array(IdSchema),
      createdVoiceClipIds: z.array(IdSchema),
      wordLevelAvailable: z.boolean(),
      replacedClipIds: z.array(IdSchema).optional(),
      shiftedClipCount: z.int().nonnegative().optional(),
      shiftDeltaTicks: TickSchema.optional(),
      misalignedClipIds: z.array(IdSchema).optional(),
      removedTransitionIds: z.array(IdSchema).optional(),
      annotationIdsToCheck: z.array(IdSchema).optional(),
    }),
  },
  vlog_montage: {
    input: VlogMontageOptionsSchema.safeExtend({
      summary: z.string().trim().min(1).max(200),
      ...proposalOptions,
    }),
    output: VlogMontagePreviewSchema.safeExtend({
      card: proposedCard.shape.card,
      placements: overlayPlacementsResult,
    }),
  },
  portrait_reflow: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipIds: z.array(IdSchema).min(1).optional(),
      defaultFit: TransformFitSchema.optional(),
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      warningCount: z.int().nonnegative(),
      compositionWarnings: z.array(z.string()).optional(),
    }),
  },
  silent_pacing: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      cpm: SilentReadingCpmSchema.optional(),
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      updatedClipCount: z.int().nonnegative(),
    }),
  },
  trim_capture_idles: {
    input: z.strictObject({
      summary: IdSchema.optional(),
      clipId: IdSchema,
      ...proposalOptions,
    }),
    output: z.strictObject({
      card: proposedCard.shape.card,
      trimmedSpanCount: z.int().nonnegative(),
    }),
  },
  audio_package: {
    input: buildAudioPackageInput(),
    output: proposedCard,
  },
  storyboard_draft: {
    input: z.strictObject({
      summary: IdSchema,
      packId: DirectorPackIdSchema.describe('风格套件，先读 style-packs 技能'),
      aspectRatio: AspectRatioSchema.optional(),
      includeBgm: z.boolean().default(true),
      pronunciationDict: z.array(PronunciationRuleSchema).optional(),
      scenes: z
        .array(
          z.strictObject({
            title: z.string().trim().min(1),
            durationSec: z.number().min(1.5).max(20).optional(),
            narration: z.string().trim().min(1).optional(),
            secondaryNarration: z.string().trim().min(1).optional(),
            visual: z.discriminatedUnion('kind', [
              z
                .strictObject({
                  kind: z.literal('template'),
                  templateId: SceneTemplateIdSchema,
                  props: z.record(z.string(), z.json()).optional(),
                })
                .superRefine((visual, ctx) => {
                  if (
                    !isPrincipleTemplateId(visual.templateId) ||
                    hasVariableReference(visual.props)
                  )
                    return;
                  const checked = validatePrincipleTemplateProps(visual.templateId, visual.props);
                  if (checked.ok) return;
                  for (const issue of checked.issues) {
                    ctx.addIssue({
                      code: 'custom',
                      path: ['props', ...issue.path],
                      message: issue.message,
                    });
                  }
                }),
              z.strictObject({ kind: z.literal('primitive'), scene: PrimitiveSceneSchema }),
              z.strictObject({
                kind: z.literal('media'),
                assetId: IdSchema,
                sourceRange: TickRangeSchema.optional(),
                autoZoom: z.boolean().optional(),
              }),
            ]),
          }),
        )
        .min(1)
        .max(8)
        .describe(
          '1–8 幕：{ title, durationSec, narration, visual }；visual 为 { kind: "template", templateId, props }（beats 写在 props 里）、{ kind: "primitive", scene }（须含 objects 和 actions）或视频 { kind: "media", assetId }',
        ),
      ...proposalOptions,
    }),
    output: z.strictObject({
      packId: DirectorPackIdSchema,
      card: proposedCard.shape.card,
      createdMainClipIds: z.array(IdSchema),
      originalAudioWarnings,
      ...clickZoomReceipt,
      createdVoiceClipIds: z.array(IdSchema),
      totalDurationTicks: TickSchema.positive(),
      stagingScenePaths: z.array(StagingScenePathSchema),
    }),
  },
} as const;
