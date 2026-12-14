import { z } from 'zod';
import { IdSchema, haveUniqueIds, StagingScenePathSchema } from './fields.js';
import {
  ClipSchema,
  TakeSchema,
  TrackKindSchema,
  TrackSchema,
  WorkAnnotationSchema,
  WorkAudioMixConfigSchema,
  WorkCutSchema,
  WorkVisualThemeSchema,
  WorkVariableSchema,
} from './work.js';
import { AssetRecordSchema, ProvenanceSpecSchema } from './provenance.js';
import { EffectSpecSchema, TransformSchema, TransitionSpecSchema } from './composition.js';
import { CustomSceneSchema, MediaPayloadSchema, NarrationPayloadSchema } from './payload.js';
import { AnchorSpecSchema, PrimitiveObjectSchema, PrimitiveSceneSchema } from './scene.js';
import { PronunciationRuleSchema } from './speech.js';
import { hasVariableReference } from './variables.js';
import { AspectRatioSchema, TickRangeSchema, TickSchema } from './time.js';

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
    track: z.strictObject({
      id: IdSchema,
      kind: TrackKindSchema,
      title: z.string().trim().min(1),
    }),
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
  }, '只有内置模板的 props 可以引用作品变量')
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
/** 控件以命令序号与字段路径定位，读取时仅访问对象自身字段。 */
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
      if (readField(proposal.commands[param.commandIndex], param.fieldPath) !== param.value)
        ctx.addIssue({
          code: 'custom',
          path: ['tunableParams', index],
          message: '控件必须绑定本卡已有命令字段并保留当前值',
        });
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
    )
      ctx.addIssue({
        code: 'custom',
        path: ['stagingScenePaths'],
        message: '暂存清单必须与候选引用的文件一致',
      });
  });
// 导演请求与持久化修改卡分开校验。开关由导演指定，原声素材只能由宿主核验、绑定。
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
    // 新增候选不能修改片段共享的特效。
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
    // 请求尚无归档 ID，按缺省开启校验副本，保留原请求供宿主核对素材类型。
    // 复用完整提案的锁、授权、裁切窗口、控件、暂存文件等跨字段校验。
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
    if (!result.success)
      for (const issue of result.error.issues)
        ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  });

/** 生成与审阅界面和导演回执一致的修改卡短 ID（`#` 加 cardId 前 8 位）。 */
export function formatShortCardId(cardId: string): string {
  return `#${cardId.slice(0, 8)}`;
}

/** 卡面最多列五个片段，完整清单随命令上下文保存。 */
export function variableChangeSummary(
  variable: z.infer<typeof WorkVariableSchema>,
  clips: readonly { title: string; locked: boolean }[],
) {
  const ordered = [...clips.filter((c) => c.locked), ...clips.filter((c) => !c.locked)];
  const names = ordered
    .slice(0, 5)
    .map((clip) => (clip.title || '未命名片段') + (clip.locked ? '（已定稿）' : ''))
    .join('、');
  const suffix = clips.length > 5 ? `等 ${clips.length} 处` : '';
  return (
    `把「${variable.label}」改成 ${variable.value}，影响 ${clips.length} 处` +
    (names ? '：' + names + suffix : '')
  );
}

/** 宿主检查的实际影响范围，按片段去重，包含未采用的候选。 */
export const VariableClipSchema = z.strictObject({
  id: IdSchema,
  title: z.string(),
  locked: z.boolean(),
});

/** 方案标题由导演给出，方案身份、从 1 开始的顺序和依赖完整卡号只由宿主生成。 */
export const PlanTitleSchema = z.string().trim().min(1).max(24);

/** 卡号和审阅状态由宿主赋值；受锁阻挡、已被取代或已撤回时均保留终态审计信息。 */
export const ModificationCardSchema = EditProposalSchema.safeExtend({
  cardId: IdSchema,
  plan: z
    .strictObject({
      id: IdSchema,
      title: PlanTitleSchema,
      index: z.int().positive(),
      dependsOn: z.array(IdSchema),
    })
    .optional(),
  /** 外部修改导致散卡或方案无法重放时保留原基线，允许撤销外部修改后重新审阅。 */
  planError: z.string().optional(),
  /** 仅工作台快照携带。方案内所有待审卡共享版本，接受时由宿主重算核对。 */
  reviewVersion: z.hash('sha256').optional(),
  /** 当前卡依赖的前卡受锁或过期时，不能单独试看。 */
  previewBlockedReason: z.string().optional(),
  /** 自动接受模式下由宿主直接生效、未经人工逐卡确认的修改卡标记，用于隐藏多余审阅卡片。 */
  autoAccepted: z.boolean().optional(),
  status: z.enum([
    'pending',
    'blocked_by_lock',
    'accepted',
    'undone',
    'rejected',
    'superseded',
    'withdrawn',
  ]),
  // 撤销卡只能由宿主生成，依据原卡 ID 查历史，绝不从提案接收反向命令或作品快照。
  commands: z.array(ProposedCommandSchema),
  undoOfCardId: IdSchema.optional(),
  /** 导演申请撤销时的理由，和撤销卡自身失效的原因分别保存。 */
  undoReason: z.string().trim().min(1).optional(),
  /** 工作台快照中的实时禁用原因，不作为宿主执行凭证。 */
  undoBlockedReason: z.string().optional(),
  /** 按卡内命令序号保留修改前内容，试看、接受后也能对照。 */
  commandContext: z
    .array(
      z
        .strictObject({
          commandIndex: z.int().nonnegative(),
          trackTitle: z.string().optional(),
          cutSummary: z.string().optional(),
          /** null 表示制卡时尚未创建，防止新建卡在等待期间变成覆盖卡。 */
          baseCut: WorkCutSchema.nullable().optional(),
          /** 本条命令执行前的变量，null 表示尚未创建；旧卡缺少基线时要求重新制卡。 */
          baseVariable: WorkVariableSchema.nullable().optional(),
          /** 由宿主按实际绑定生成，保留全部片段供审阅和历史回查。 */
          variableLabel: IdSchema.optional(),
          affectedClips: z.array(VariableClipSchema).optional(),
          /** 制卡时执行到本条改字命令之前的正文，后续刷新不得覆盖。 */
          baseText: z.string().optional(),
          // 旧会话把改前正文存为 text。只在读取时迁移，不能用打开作品时的正文补写。
          text: z.string().optional(),
          secondaryText: z.string().optional(),
          audioWarning: z.string().optional(),
          anchorWarning: z.string().optional(),
        })
        .overwrite(({ text, ...context }) =>
          text === undefined ? context : { baseText: text, ...context },
        ),
    )
    .optional(),
  /** 本卡提交时取代的旧待审卡完整 ID（若有）。 */
  supersedesCardId: IdSchema.optional(),
  /** 本卡已被新版修改卡取代时，记录新卡的完整 ID。 */
  supersededByCardId: IdSchema.optional(),
  /** 本卡被导演主动撤回时，记录面向创作者的撤回原因。 */
  withdrawnReason: z.string().trim().min(1).optional(),
}).superRefine((card, ctx) => {
  if (
    card.undoOfCardId
      ? card.commands.length || card.undoOfCardId === card.cardId
      : !card.commands.length
  )
    ctx.addIssue({
      code: 'custom',
      path: ['commands'],
      message: '普通卡必须包含编辑命令，撤销卡只能引用另一张卡',
    });
  if (card.status === 'superseded') {
    if (!card.supersededByCardId) {
      ctx.addIssue({
        code: 'custom',
        path: ['supersededByCardId'],
        message: '已被取代的修改卡必须记录新卡 ID',
      });
    } else if (card.supersededByCardId === card.cardId) {
      ctx.addIssue({
        code: 'custom',
        path: ['supersededByCardId'],
        message: '修改卡不能被自身取代',
      });
    }
  }
  if (card.status === 'withdrawn' && !card.withdrawnReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['withdrawnReason'],
      message: '已撤回的修改卡必须记录撤回原因',
    });
  }
});
/** 只影响本卡内存投影的可调控件。 */
export type TunableParam = z.infer<typeof TunableParamSchema>;
/** 待宿主校验与分配身份的提案。 */
export type EditProposal = z.infer<typeof EditProposalSchema>;
/** 独立接受、拒绝或受锁阻挡的修改卡。 */
export type ModificationCard = z.infer<typeof ModificationCardSchema>;

/** 合并一张卡里多个变量的影响范围，任一引用被锁时保留该片段的定稿标记。 */
export function variableAffectedClips(card: ModificationCard) {
  const clips = new Map<string, z.infer<typeof VariableClipSchema>>();
  for (const item of card.commandContext ?? [])
    for (const clip of item.affectedClips ?? [])
      if (!clips.has(clip.id) || clip.locked) clips.set(clip.id, clip);
  return [...clips.values()];
}
