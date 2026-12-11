import { z } from 'zod';
import type { OverlayTemplateId } from './scene-template-meta.js';

const text = z.string().trim().min(1, '文字不能为空');
const accentColor = z
  .string()
  .regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i, '请使用 #RGB 或 #RRGGBB 颜色')
  .optional();

/** 关键词弹卡的完整参数。字段省略与传入空文本含义不同。 */
export const OverlayKeywordPopPropsSchema = z.strictObject({
  keyword: text.max(18),
  kicker: text.optional(),
  subtitle: text.max(24).optional(),
  placement: z.enum(['top_left', 'top_right', 'lower_third', 'top_center']).default('top_right'),
  accentColor,
  badge: text.optional(),
});

/** 侧边卡节拍以片段进度 0..1 表示，依次对应要点顺序。 */
export const OverlayTalkingCalloutPropsSchema = z.strictObject({
  title: text.max(22),
  points: z
    .array(
      z.strictObject({ label: text, detail: text.optional(), highlight: z.boolean().optional() }),
    )
    .min(1)
    .max(4),
  placement: z.enum(['left', 'right', 'top_right']).default('right'),
  accentColor,
  revealMode: z.enum(['stagger', 'all', 'beats']).default('stagger'),
  beats: z
    .array(z.number().min(0).max(1))
    .superRefine((beats, ctx) => {
      beats.forEach((beat, i) => {
        const prev = beats[i - 1];
        if (prev !== undefined && beat <= prev) {
          ctx.addIssue({ code: 'custom', path: [i], message: '节拍进度必须严格递增' });
        }
      });
    })
    .optional(),
});

/** 片名必填，副标和章节信息只在提供时占用版面。 */
export const OverlayVlogTitlePropsSchema = z.strictObject({
  title: text.max(18),
  subtitle: text.max(36).optional(),
  meta: text.max(28).optional(),
  placement: z.enum(['center', 'bottom_left', 'top_left']).default('center'),
  accentColor,
});

/** 旅行邮戳以地点为主，时间和注记可各自省略。 */
export const OverlayLocationStampPropsSchema = z.strictObject({
  location: text.max(20),
  timeLabel: text.max(16).optional(),
  caption: text.max(24).optional(),
  placement: z.enum(['top_left', 'top_right', 'bottom_left']).default('top_left'),
  accentColor,
});

/** 单侧黑边按画高比例计，允许只画黑边或单独显示短句、日期。 */
export const OverlayLetterboxCaptionPropsSchema = z.strictObject({
  caption: text.max(32).optional(),
  dateStamp: text.max(18).optional(),
  barHeightRatio: z.number().min(0.06).max(0.14).optional(),
  barOpacity: z.number().min(0.55).max(1).optional(),
  accentColor,
});

const schemas = {
  overlay_vlog_title: OverlayVlogTitlePropsSchema,
  overlay_location_stamp: OverlayLocationStampPropsSchema,
  overlay_letterbox_caption: OverlayLetterboxCaptionPropsSchema,
  overlay_keyword_pop: OverlayKeywordPopPropsSchema,
  overlay_talking_callout: OverlayTalkingCalloutPropsSchema,
} satisfies Record<OverlayTemplateId, z.ZodType>;

/** 元素库一键插入时采用的示例内容，自定义参数单独按完整契约校验。 */
export const OVERLAY_TEMPLATE_DEFAULTS = {
  overlay_vlog_title: {
    title: '盛夏海岸线',
    subtitle: 'SUMMER BY THE SEA',
    meta: 'DAY 01 · 环海公路',
  },
  overlay_location_stamp: { location: '日落海湾', timeLabel: '18:40', caption: '晚风与浪声' },
  overlay_letterbox_caption: { caption: '把烦恼留在涨潮前的沙滩上', dateStamp: '2026.07.18' },
  overlay_keyword_pop: { keyword: '保留自然停顿', kicker: '口播节奏', badge: '01' },
  overlay_talking_callout: {
    title: '剪好一句口播',
    points: [
      { label: '先听完整句意', detail: '保留转折前的停顿' },
      { label: '再找呼吸点', highlight: true },
    ],
  },
} satisfies { [K in OverlayTemplateId]: z.input<(typeof schemas)[K]> };

/** 返回带字段路径的中文错误，供工作台和导演提案直接展示。 */
export function validateOverlayTemplateProps(templateId: OverlayTemplateId, props: unknown) {
  const parsed = schemas[templateId].safeParse(props, { error: z.locales.zhCN().localeError });
  if (parsed.success) return { ok: true, data: parsed.data } as const;
  const details = parsed.error.issues.map((issue) => {
    const path = issue.path
      .map((key) => (typeof key === 'number' ? '[' + key + ']' : '.' + String(key)))
      .join('');
    return 'props' + path + '：' + issue.message;
  });
  return {
    ok: false,
    message: '透明包装模板 ' + templateId + ' 参数校验失败：' + details.join('；'),
  } as const;
}
