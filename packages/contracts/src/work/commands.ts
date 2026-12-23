import { z } from 'zod';
import { PronunciationRuleSchema } from '../media/speech.js';
import {
  haveUniqueIds,
  IdSchema,
  StagingScenePathSchema,
  WorkTitleEditSchema,
  WorkTitleSourceSchema,
} from '../shared/fields.js';
import { AspectRatioSchema, TickRangeSchema, TickSchema } from '../shared/time.js';
import { hasVariableReference, WorkVariableSchema } from '../shared/variables-schema.js';
import { ApplyStyleKitCommandSchema } from '../templates/style-kit-command.js';
import { EffectSpecSchema, TransformSchema, TransitionSpecSchema } from './composition.js';
import { CustomSceneSchema, MediaPayloadSchema, NarrationPayloadSchema } from './payload.js';
import { AssetRecordSchema, ProvenanceSpecSchema } from './provenance.js';
import { AnchorSpecSchema, PrimitiveObjectSchema, PrimitiveSceneSchema } from './scene.js';
import {
  ClipSchema,
  TakeSchema,
  TrackKindSchema,
  TrackSchema,
  WorkAnnotationSchema,
  WorkAudioMixConfigSchema,
  WorkCutSchema,
  WorkVisualThemeSchema,
} from './work.js';

const clipTarget = { clipId: IdSchema };
const takeTarget = { ...clipTarget, takeId: IdSchema };
const lockTarget = { ...clipTarget, elementId: IdSchema.optional() };

// 缺省保留副文，空字符串清除副文。主动清除录音仅开放给创作者。
const editTake = z.strictObject({
  type: z.literal('edit_take'),
  ...takeTarget,
  text: z.string().trim().min(1),
  secondaryText: z.string().trim().optional(),
});

const otherEdits = [
  z.strictObject({ type: z.literal('set_variable'), variable: WorkVariableSchema }),
  z.strictObject({ type: z.literal('remove_variable'), variableId: IdSchema }),
  z.strictObject({
    type: z.literal('remove_clip'),
    ...clipTarget,
    /** 默认删除主画后自动补位。整组剪辑自行排时可传 false 保留其他片段的位置。 */
    closeGap: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('move_clip'),
    ...clipTarget,
    trackId: IdSchema,
    startTick: TickSchema.nonnegative(),
  }),
  z.strictObject({
    type: z.literal('trim_clip'),
    ...clipTarget,
    range: TickRangeSchema,
    /** 仅显式开启时按尾点变化量联动主画，历史裁剪命令保持原位。 */
    closeGap: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('split_clip'),
    ...clipTarget,
    atTick: TickSchema.positive(),
    newClipId: IdSchema,
  }),
  z.strictObject({ type: z.literal('set_aspect_ratio'), aspectRatio: AspectRatioSchema }),
  z.strictObject({ type: z.literal('set_cut'), cut: WorkCutSchema }),
  z.strictObject({ type: z.literal('remove_cut'), cutId: IdSchema }),
  /** 切换作品成片视觉主题（色板、字体与底板纹理），与工作台软件界面主题严格隔离。 */
  z.strictObject({ type: z.literal('set_visual_theme'), visualTheme: WorkVisualThemeSchema }),
  ApplyStyleKitCommandSchema,
  z.strictObject({ type: z.literal('switch_take'), ...takeTarget }),
  z.strictObject({ type: z.literal('remove_take'), ...takeTarget }),
  z.strictObject({
    type: z.literal('set_anchor'),
    ...clipTarget,
    anchor: AnchorSpecSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal('set_transform'),
    ...clipTarget,
    aspectRatio: AspectRatioSchema,
    transform: TransformSchema,
  }),
  z.strictObject({ type: z.literal('add_effect'), ...clipTarget, effect: EffectSpecSchema }),
  z.strictObject({ type: z.literal('update_effect'), ...clipTarget, effect: EffectSpecSchema }),
  z.strictObject({ type: z.literal('remove_effect'), ...clipTarget, effectId: IdSchema }),
  z.strictObject({ type: z.literal('add_transition'), transition: TransitionSpecSchema }),
  z.strictObject({ type: z.literal('update_transition'), transition: TransitionSpecSchema }),
  z.strictObject({ type: z.literal('remove_transition'), transitionId: IdSchema }),
  z.strictObject({
    type: z.literal('update_primitive'),
    ...takeTarget,
    object: PrimitiveObjectSchema,
  }),
  z.strictObject({ type: z.literal('add_annotation'), annotation: WorkAnnotationSchema }),
  z.strictObject({ type: z.literal('update_annotation'), annotation: WorkAnnotationSchema }),
  // 仅允许删除空轨道，至少保留一条主画轨。
  z.strictObject({ type: z.literal('remove_track'), trackId: IdSchema }),
  z.strictObject({
    type: z.literal('add_track'),
    track: z.strictObject({ id: IdSchema, kind: TrackKindSchema, title: z.string().trim().min(1) }),
    index: z.int().nonnegative().optional(),
  }),
  /** 按轨道 ID 局部更新混音，缺省的控制项由执行方保留。 */
  z.strictObject({
    type: z.literal('set_track_audio'),
    trackId: IdSchema,
    ...TrackSchema.pick({ muted: true, solo: true, gainDb: true }).shape,
  }),
  z.strictObject({ type: z.literal('set_audio_mix'), audioMix: WorkAudioMixConfigSchema }),
  z.strictObject({
    type: z.literal('set_pronunciation_dict'),
    rules: z.array(PronunciationRuleSchema).refine(haveUniqueIds),
  }),
  /** 按候选 ID 更新媒体播放方式，缺省时恢复媒体默认播放方式。 */
  z.strictObject({
    type: z.literal('set_media_playback'),
    ...takeTarget,
    playback: MediaPayloadSchema.shape.playback,
  }),
] as const;

const editCommands = [
  ...otherEdits,
  // 仅由宿主从 set_style 转换，不能让原始 commands 绕过用户命名保护和课节检查。
  z.strictObject({
    type: z.literal('set_work_title'),
    title: WorkTitleEditSchema,
    titleSource: WorkTitleSourceSchema.exclude(['prompt']),
  }),
  z.strictObject({ type: z.literal('add_clip'), trackId: IdSchema, clip: ClipSchema }),
  z.strictObject({ type: z.literal('add_take'), ...clipTarget, take: TakeSchema }),
] as const;

/** 提案只含可供审阅的编辑动作。新增片段的锁与素材授权状态也由创作者掌控。 */
export const ProposedCommandSchema = z
  .discriminatedUnion('type', [...editCommands, editTake])
  .refine((cmd) => {
    if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') return true;
    const takes = cmd.type === 'add_clip' ? cmd.clip.takes : [cmd.take];
    return !takes.some(
      ({ payload }) =>
        payload.kind === 'custom_scene' &&
        !payload.templateId &&
        hasVariableReference(payload.props),
    );
  }, '只有模板画面的 props 可以引用作品变量')
  .refine(
    (cmd) =>
      cmd.type !== 'add_clip' ||
      cmd.clip.provenance.every((entry) => entry.licenseStatus === 'unconfirmed'),
    '智能体不得指定素材授权状态',
  )
  .refine(
    (cmd) =>
      cmd.type !== 'add_clip' || (!cmd.clip.locks.locked && cmd.clip.locks.elementIds.length === 0),
    '智能体不能设置定稿锁',
  );

/** 创作者命令包含通用编辑，并独享清除录音、定稿和素材授权维护。 */
export const WorkCommandSchema = z.discriminatedUnion('type', [
  ...editCommands,
  editTake.extend({ clearAudio: z.boolean().optional() }),
  z.strictObject({ type: z.literal('lock_clip'), ...lockTarget }),
  z.strictObject({ type: z.literal('unlock_clip'), ...lockTarget }),
  z.strictObject({ type: z.literal('register_asset'), asset: AssetRecordSchema }),
  z.strictObject({ type: z.literal('update_asset'), asset: AssetRecordSchema }),
  z.strictObject({
    type: z.literal('set_provenance'),
    ...clipTarget,
    provenance: ProvenanceSpecSchema,
  }),
]);

/** 主进程可执行的完整领域命令；执行时还需在当前作品上检查引用与锁。 */
export type WorkCommand = z.infer<typeof WorkCommandSchema>;
/** 智能体工具可以提出的命令。 */
export type ProposedCommand = z.infer<typeof ProposedCommandSchema>;

const binding = {
  id: IdSchema,
  label: IdSchema,
  commandIndex: z.int().nonnegative(),
  fieldPath: z
    .array(
      z.union([
        IdSchema.refine((key) => !['__proto__', 'prototype', 'constructor'].includes(key)),
        z.int().nonnegative(),
      ]),
    )
    .min(1),
};

/** 卡内控件绑定本卡某个命令字段；枚举与滑块的当前值必须在可选范围内。 */
export const TunableParamSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      ...binding,
      kind: z.literal('slider'),
      min: z.number(),
      max: z.number(),
      step: z.number().positive(),
      value: z.number(),
    })
    .refine((p) => p.min < p.max && p.min <= p.value && p.value <= p.max, '滑块当前值超出范围'),
  z
    .strictObject({
      ...binding,
      kind: z.literal('enum'),
      options: z
        .array(IdSchema)
        .min(1)
        .refine((a) => new Set(a).size === a.length),
      value: IdSchema,
    })
    .refine((p) => p.options.includes(p.value), '当前值不在可选项中'),
  z.strictObject({ ...binding, kind: z.literal('toggle'), value: z.boolean() }),
]);

function readField(root: unknown, path: readonly (string | number)[]): unknown {
  let field = root;
  for (const key of path) {
    if (field === null || typeof field !== 'object' || !Object.hasOwn(field, key)) return undefined;
    field = (field as Record<string, unknown>)[key];
  }
  return field;
}

/** 所有提案及卡片共享的输入校验，确保控件值、命令和待转正文件清单一致。 */
export const EditProposalSchema = z
  .strictObject({
    summary: z.string().min(1),
    commands: z
      .array(ProposedCommandSchema)
      .min(1)
      .describe(
        '命令数组，每项用 type 区分，如 add_clip、move_clip、trim_clip、split_clip、add_take、switch_take、set_anchor、set_transform、add_effect、add_transition、add_track、set_visual_theme、set_pronunciation_dict。字段见 timeline-basics 技能 commands.md',
      ),
    tunableParams: z.array(TunableParamSchema).refine(haveUniqueIds).default([]),
    stagingScenePaths: z.array(StagingScenePathSchema).default([]),
  })
  .superRefine((proposal, ctx) => {
    for (const [index, param] of proposal.tunableParams.entries()) {
      if (readField(proposal.commands[param.commandIndex], param.fieldPath) !== param.value) {
        ctx.addIssue({
          code: 'custom',
          path: ['tunableParams', index],
          message: '控件必须绑定本卡已有命令字段并保留当前值',
        });
      }
    }
    const expected = new Set<string>();
    for (const cmd of proposal.commands) {
      if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') continue;
      const takes = cmd.type === 'add_clip' ? cmd.clip.takes : [cmd.take];
      for (const { payload } of takes) {
        if (payload.kind === 'custom_scene' && payload.path.startsWith('scenes/.staging/'))
          expected.add(payload.path);
      }
    }
    if (
      proposal.stagingScenePaths.length !== expected.size ||
      !proposal.stagingScenePaths.every((path) => expected.delete(path))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['stagingScenePaths'],
        message: '暂存清单必须与候选引用的文件一致',
      });
    }
  });

const requestedMedia = z
  .strictObject({
    ...MediaPayloadSchema.shape,
    autoZoom: z.boolean().optional(),
    sourceAudio: z
      .strictObject({
        mode: z.enum(['on', 'off']),
        assetId: z.never({ error: '原声 assetId 只能由宿主填写' }).optional(),
      })
      .optional(),
  })
  .refine((p) => !p.sourceAudio || p.stream === 'visual', {
    path: ['sourceAudio'],
    message: '只有视频画面可以设置原声',
  });

const requestedTake = TakeSchema.extend({
  payload: z.discriminatedUnion('kind', [
    requestedMedia,
    PrimitiveSceneSchema,
    CustomSceneSchema,
    NarrationPayloadSchema,
  ]),
});

const requestedCommand = z.discriminatedUnion('type', [
  ...otherEdits,
  editTake,
  z.strictObject({
    type: z.literal('add_clip'),
    trackId: IdSchema,
    clip: z.strictObject({
      ...ClipSchema.shape,
      takes: z.array(requestedTake).min(1).refine(haveUniqueIds),
    }),
  }),
  z.strictObject({
    type: z.literal('add_take'),
    ...clipTarget,
    take: requestedTake.refine(
      ({ payload }) => payload.kind !== 'media' || payload.autoZoom === undefined,
      '只有新增片段才能设置点击推近',
    ),
  }),
]);

/** 宿主为录屏点击生成的特效 ID 前缀，供修改卡区分手工推近与自动推近。 */
export const CLICK_ZOOM_ID_PREFIX = 'capture-click-zoom-';

/** 导演只提交原声和点击推近意图，宿主补全后仍须通过完整的 EditProposalSchema。 */
export const TimelineEditInputSchema = z
  .strictObject({
    ...EditProposalSchema.shape,
    commands: z
      .array(requestedCommand)
      .min(1)
      .meta(EditProposalSchema.shape.commands.meta() ?? {}),
  })
  .superRefine(({ summary, commands, tunableParams, stagingScenePaths }, ctx) => {
    const edits = structuredClone(commands);
    for (const command of edits) {
      if (command.type !== 'add_clip' && command.type !== 'add_take') continue;
      for (const { payload } of command.type === 'add_clip' ? command.clip.takes : [command.take]) {
        if (payload.kind !== 'media') continue;
        delete payload.autoZoom;
        if (payload.sourceAudio?.mode === 'on') delete payload.sourceAudio;
      }
    }
    const result = EditProposalSchema.safeParse({
      summary,
      commands: edits,
      tunableParams,
      stagingScenePaths,
    });
    if (!result.success) {
      for (const issue of result.error.issues)
        ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
  });

/** 只影响本卡内存投影的可调控件。 */
export type TunableParam = z.infer<typeof TunableParamSchema>;
/** 待宿主校验与分配身份的提案。 */
export type EditProposal = z.infer<typeof EditProposalSchema>;
