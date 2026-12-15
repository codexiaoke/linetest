import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';
import { WorkVariableSchema } from '../shared/variables-schema.js';
import { EditProposalSchema, ProposedCommandSchema } from './commands.js';
import { WorkCutSchema } from './work.js';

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
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['commands'],
      message: '普通卡必须包含编辑命令，撤销卡只能引用另一张卡',
    });
  }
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
