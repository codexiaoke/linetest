import { z } from 'zod';
import { BgmPresetIdSchema, PronunciationRuleSchema } from '../../media/speech.js';
import { IdSchema, NormalizedRectSchema, WorkTitleEditSchema } from '../../shared/fields.js';
import { AspectRatioSchema } from '../../shared/time.js';
import { WorkVariableSchema } from '../../shared/variables-schema.js';
import { TemplateIdSchema } from '../../templates/scene-template-meta.js';
import { TimelineEditInputSchema } from '../../work/commands.js';
import {
  ColorGradePresetIdSchema,
  EffectEasingSchema,
  TransformFitSchema,
  TransformSchema,
  TransitionSpecSchema,
} from '../../work/composition.js';
import { VariableClipSchema } from '../../work/modification-card.js';
import { WorkVisualThemeSchema } from '../../work/work.js';
import {
  clickZoomReceipt,
  durationSec,
  InlineTransitionSpecSchema,
  nonblank,
  originalAudioWarnings,
  proposalOptions,
  proposedCard,
  sec,
  SoundEffectKey,
} from './shared.js';

const rect = NormalizedRectSchema.strip();
const intensity = z.number().min(0).max(1).optional();
const gainDb = z.number().min(-48).max(12).optional();

/** 布尔值启停自动推近，显式目标使用素材画幅内的归一化坐标。 */
export const SmartZoomInputSchema = z.union([
  z.boolean(),
  z.object({
    scale: z.number().min(1.01).max(3).optional(),
    target: z.union([z.enum(['face', 'subject', 'center']), rect]).optional(),
    mode: z.enum(['ken_burns', 'punch_in', 'in_out']).optional(),
    easing: EffectEasingSchema.optional(),
  }),
]);

/** 调色可直接引用预设，也可在预设上微调。 */
export const ColorGradeInputSchema = z.union([
  ColorGradePresetIdSchema,
  z.object({
    preset: ColorGradePresetIdSchema,
    intensity,
    contrast: z.number().optional(),
    saturation: z.number().optional(),
    temperature: z.number().optional(),
    exposure: z.number().optional(),
  }),
]);

/** 隐私区域只接受识别目标或画幅内矩形。 */
export const PrivacyBlurInputSchema = z.object({
  target: z.union([z.enum(['face', 'text']), rect]).optional(),
  radius: z.number().min(2).max(80).optional(),
});

const transform = TransformSchema.partial().strip().extend({ crop: rect.optional() });
const placement = {
  inSec: sec.optional(),
  outSec: durationSec.optional(),
  durationSec: durationSec.optional(),
  atSec: sec.optional(),
  track: nonblank.optional(),
  title: nonblank.optional(),
  keepAudio: z.boolean().optional(),
  audioGainDb: gainDb,
  speed: z.number().min(0.25).max(4).optional(),
  fit: TransformFitSchema.optional(),
};

function fieldHints(op: string, keys: string[]) {
  if (op === 'set_audio.bgm' && keys.includes('volume')) return '底乐音量请用 gainDb。';
  if (op !== 'update_clip' && op !== 'place_media') return '';
  const has = (...fields: string[]) => fields.some((field) => keys.includes(field));
  let hint = '';
  if (has('fadeInSec', 'fadeOutSec', 'audioFadeInSec', 'audioFadeOutSec', 'fadeIn', 'fadeOut'))
    hint += '底乐淡入淡出请用 {"op":"set_audio","bgm":{"fadeInSec":…,"fadeOutSec":…}}。';
  if (has('volume', 'gain', 'gainDb'))
    hint += '片段音量请用 audioGainDb，底乐音量用 set_audio 的 bgm.gainDb。';
  if (has('transition')) hint += '转场请用 transitionIn，写在后一个片段上。';
  if (has('startSec', 'start', 'endSec'))
    hint += '作品里的位置用 atSec，取原片范围用 inSec 和 outSec。';
  return hint;
}

// 可用字段取自实际分支，避免导演按过期提示重试。其余错误沿用调用方的语言设置。
function strictFields<T extends z.ZodRawShape>(op: string, shape: T) {
  return z.strictObject(shape, {
    error(issue) {
      if (issue.code !== 'unrecognized_keys') return;
      return (
        `${op} 不支持字段：${issue.keys.join('、')}。可用字段：${Object.keys(shape).join('、')}。` +
        fieldHints(op, issue.keys)
      );
    },
  });
}

// 指定素材或预设时新增底乐，省略来源时只调整已有底乐的音量及首尾淡入淡出，null 清空。
const setAudio = strictFields('set_audio', {
  op: z.literal('set_audio'),
  bgm: strictFields('set_audio.bgm', {
    presetId: BgmPresetIdSchema.optional(),
    assetId: IdSchema.optional(),
    trackId: IdSchema.optional(),
    gainDb,
    fadeInSec: sec.optional(),
    fadeOutSec: sec.optional(),
    loopToEnd: z.boolean().optional(),
    startSec: sec.optional(),
    endSec: durationSec.optional(),
  }).nullish(),
  sfx: z
    .array(
      strictFields('set_audio.sfx[]', {
        sfxId: SoundEffectKey,
        atSec: sec,
        align: z.enum(['start', 'peak']).optional(),
        gainDb,
        pan: z
          .union([
            z.number().min(-1).max(1),
            z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)]),
          ])
          .optional()
          .describe('立体声声像位置（-1 全左、0 居中、1 全右），或 [起始, 结束] 跟随画面横向移动'),
        trackId: IdSchema.optional(),
      }),
    )
    .max(64)
    .optional(),
  ducking: z
    .union([
      z.boolean(),
      z.object({ enabled: z.boolean(), gainDb: z.number().min(-36).max(0).optional() }),
    ])
    .optional(),
});

const setStyle = strictFields('set_style', {
  op: z.literal('set_style'),
  title: WorkTitleEditSchema.optional().describe(
    '作品标题，显示在顶栏和最近作品，也是默认导出文件名。',
  ),
  titleByUser: z.boolean().optional().describe('仅当用户明确要求改名时传 true，其余情况省略。'),
  aspectRatio: AspectRatioSchema.optional(),
  styleKitId: TemplateIdSchema.optional(),
  visualTheme: WorkVisualThemeSchema.partial().strip().optional(),
  colorGrade: ColorGradePresetIdSchema.optional(),
  gradeIntensity: intensity,
  defaultTransition: TransitionSpecSchema.shape.kind.exclude(['cut']).optional(),
  transitionDurationSec: durationSec.max(5).optional(),
  pronunciationDict: z.array(PronunciationRuleSchema.strip()).optional(),
  variables: z.array(WorkVariableSchema.strip()).optional(),
}).refine(
  (op) => op.titleByUser === undefined || op.title !== undefined,
  'titleByUser 要和 title 一起传。',
);

/** inSec/outSec 属于素材，atSec 属于作品。更新时省略保留原值，null 明确移除修饰。 */
export const TimelineOpSchema = z.discriminatedUnion('op', [
  strictFields('place_media', {
    op: z.literal('place_media'),
    assetId: IdSchema,
    ...placement,
    syncVoice: z.boolean().optional().describe('原速视频静音，原声与转写词戳同步放到旁白轨'),
    enhanceVoice: z.boolean().optional().describe('保留或分离视频原声时降噪、压缩人声'),
    track: nonblank.default('main'),
    transform: transform.optional(),
    zoom: SmartZoomInputSchema.optional(),
    colorGrade: ColorGradeInputSchema.optional(),
    privacyBlur: PrivacyBlurInputSchema.optional(),
    transitionIn: InlineTransitionSpecSchema.optional(),
  }),
  strictFields('update_clip', {
    op: z.literal('update_clip'),
    clipId: IdSchema,
    ...placement,
    ripple: z
      .boolean()
      .optional()
      .describe(
        '改入出点后，让同一轨道后面的片段跟着移动，保持首尾相接，规则与 remove_clip 的 ripple 相同。不能和 atSec 同时使用。',
      ),
    activeTakeId: IdSchema.optional(),
    transform: transform.nullish(),
    zoom: SmartZoomInputSchema.nullish(),
    colorGrade: ColorGradeInputSchema.nullish(),
    privacyBlur: PrivacyBlurInputSchema.nullish(),
    transitionIn: InlineTransitionSpecSchema.nullish(),
  }).refine(
    (v) => v.ripple === undefined || v.atSec === undefined,
    'update_clip 的 ripple 不能和 atSec 同时使用：要挪到指定位置就去掉 ripple，要让后面的片段跟上就去掉 atSec。',
  ),
  strictFields('split_clip', { op: z.literal('split_clip'), clipId: IdSchema, atSec: durationSec }),
  strictFields('remove_clip', {
    op: z.literal('remove_clip'),
    clipId: IdSchema,
    ripple: z.boolean().optional(),
  }),
  setAudio,
  setStyle,
]);

/** 撤回和提案分开处理。底层命令也必须通过智能体提案校验，不能借此取得创作者权限。 */
export const editTimelineTool = {
  description:
    'ops 按序放素材、改片段、混音或设风格。inSec/outSec 取原片，atSec 定位置。音效用 inspect_work.sfxQuery 选，set_audio.sfx 的 align="peak" 对齐动作重音，省略时按起点。撤回请单传 withdrawCardId 和 reason，已接受卡须审阅撤销。',
  input: z
    .object({
      withdrawCardId: IdSchema.optional(),
      reason: nonblank.max(400).optional(),
      summary: nonblank.optional(),
      ops: z.array(TimelineOpSchema).min(1).optional(),
      commands: TimelineEditInputSchema.shape.commands.optional(),
      ...proposalOptions,
    })
    .superRefine(({ withdrawCardId, reason, ops, commands, summary }, ctx) => {
      if ([withdrawCardId, ops, commands].filter((v) => v !== undefined).length !== 1) {
        ctx.addIssue({ code: 'custom', message: '请提交 ops 或单独撤回一张修改卡' });
      }
      if (withdrawCardId && !reason)
        ctx.addIssue({ code: 'custom', path: ['reason'], message: '请说明撤回原因' });
      if (!commands) return;
      const result = TimelineEditInputSchema.safeParse({
        summary: summary ?? '时间轴修改',
        commands,
      });
      if (!result.success) {
        for (const issue of result.error.issues)
          ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      }
    }),
  output: z.union([
    proposedCard.extend({
      createdClipIds: z.array(IdSchema).optional(),
      originalAudioWarnings,
      audioWarnings: z.array(z.string()).optional(),
      variableClips: z.array(VariableClipSchema).optional(),
      anchorWarnings: z.array(z.string()).optional(),
      ...clickZoomReceipt,
    }),
    z.strictObject({
      cardId: IdSchema,
      shortId: z.string().min(1),
      status: z.enum(['withdrawn', 'pending']),
      undoOfCardId: IdSchema.optional(),
      reason: z.string().min(1),
    }),
  ]),
};
