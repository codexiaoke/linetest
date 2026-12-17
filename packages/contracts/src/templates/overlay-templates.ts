import { z } from 'zod';
import type { ContainerTemplateId, OverlayTemplateId } from './scene-template-meta.js';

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

/** 片名必填，章节号、副标和元信息只在提供时占用版面（兼容并吸收旧章节卡）。 */
export const OverlayVlogTitlePropsSchema = z.strictObject({
  chapter: text.max(16).optional(),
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
  filmStock: text.max(24).optional(),
  barHeightRatio: z.number().min(0.06).max(0.14).optional(),
  barOpacity: z.number().min(0.55).max(1).optional(),
  accentColor,
});

/** 取景框的时间码在片段本地秒数上加偏移，闪灯节拍保持片段本地时间。 */
export const OverlayCameraRecPropsSchema = z.strictObject({
  cameraLabel: text.max(24).optional(),
  meta: text.max(32).optional(),
  timecodeOffsetSec: z.number().nonnegative().default(0),
  showCrosshair: z.boolean().default(false),
  showBattery: z.boolean().optional(),
  accentColor,
});

/** 手帐标题必填。倾角按度数设置，正值顺时针。 */
export const OverlayPolaroidNotePropsSchema = z.strictObject({
  title: text.max(16),
  note: text.max(28).optional(),
  date: text.max(16).optional(),
  placement: z.enum(['top_right', 'top_left', 'bottom_right', 'bottom_left']).default('top_right'),
  tiltDegrees: z.number().min(-6).max(6).default(2.4),
  accentColor,
});

/** 章节号与标题组成透明章节卡，副标可省略。 */
export const OverlayChapterCardPropsSchema = z.strictObject({
  chapter: text.max(16),
  title: text.max(16),
  subtitle: text.max(32).optional(),
  placement: z.enum(['center', 'bottom_left']).default('center'),
  accentColor,
});

// 按 Unicode 码点计数，避免生僻汉字被当成两个字。超长内容拒绝制卡，不在画面里截断。
const caption = (limit: number) =>
  text.refine((value) => Array.from(value).length <= limit, '最多 ' + limit + ' 字');

/** 新闻角标的时间是栏目给出的固定文字，绝不读取系统时间。 */
export const OverlayNewsBugPropsSchema = z.strictObject({
  title: caption(8),
  live: z.boolean().default(false),
  timeLabel: caption(12).optional(),
  placement: z.enum(['top_left', 'top_right']).default('top_left'),
  accentColor,
});

/** 快讯按短边 1080 像素时的每秒位移循环。 */
export const OverlayNewsTickerPropsSchema = z.strictObject({
  label: caption(6).default('快讯'),
  items: z.array(caption(40)).min(1, '至少 1 条快讯').max(6, '最多 6 条快讯'),
  speed: z.number().positive().max(1080).default(120),
  accentColor,
});

/** 引语、说话人和来源分开排版，保留完整原话。 */
export const OverlayQuoteCardPropsSchema = z.strictObject({
  quote: caption(60),
  author: caption(16),
  source: caption(24).optional(),
  placement: z.enum(['left', 'right', 'lower_third']).default('lower_third'),
  accentColor,
});

/** 部件位置相对整幅画面归一化，区别于提案中控制出现时间的词锚。 */
export const OverlayPartCalloutPropsSchema = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  title: caption(10),
  detail: caption(20).optional(),
  accentColor,
});

/** 参数值保留十进制精度，计数时各行共用同一进度。 */
export const OverlaySpecCardPropsSchema = z.strictObject({
  title: caption(12),
  rows: z
    .array(
      z.strictObject({
        name: caption(10),
        value: z
          .number()
          .refine(
            (value) => /^-?\d+(?:\.\d+)?$/.test(String(value)) && String(value).length <= 12,
            '请填不超过 12 个字符的十进制数',
          ),
        unit: caption(6).optional(),
      }),
    )
    .min(2, '至少 2 行参数')
    .max(4, '最多 4 行参数'),
  countUp: z.boolean().default(false),
  placement: z.enum(['left', 'right', 'top_right']).default('right'),
  accentColor,
});

// 校验输入的十进制表示，避免直接乘 100 对 0.29 等正常价格产生浮点误判。
const amount = z
  .number()
  .nonnegative()
  .refine(
    (value) => /^\d{1,10}(?:\.\d{1,2})?$/.test(String(value)),
    '价格最多 10 位整数和 2 位小数',
  );
/** 同一货币符号用于成交价与划线原价。 */
export const OverlayPriceTagPropsSchema = z.strictObject({
  price: amount,
  currency: caption(4).default('¥'),
  originalPrice: amount.optional(),
  promo: caption(12).optional(),
  placement: z.enum(['bottom_right', 'top_right', 'center']).default('bottom_right'),
  accentColor,
});

/** 设备外壳、分屏标签与小窗参数。所有颜色来自成片主题。 */
export const ContainerTemplateSchemas = {
  overlay_phone_mockup: z.strictObject({
    rounded: z.boolean().default(true),
    notch: z.boolean().default(true),
  }),
  overlay_laptop_mockup: z.strictObject({}),
  overlay_split_screen: z.strictObject({
    /** 省略时横屏左右分屏、竖屏上下分屏，显式方向在两个画幅中保持一致。 */
    direction: z.enum(['horizontal', 'vertical']).optional(),
    /** 首槽占比（0.3–0.7），缺省等分 0.5；竖屏教程常用 0.62 呈现上大演示、下真人出镜。 */
    splitRatio: z.number().min(0.3).max(0.7).optional(),
    firstLabel: text.max(16).optional(),
    secondLabel: text.max(16).optional(),
    divider: z.boolean().default(true),
  }),
  overlay_picture_in_picture: z.strictObject({
    placement: z
      .enum(['top_left', 'top_right', 'bottom_left', 'bottom_right'])
      .default('top_right'),
    /** 小窗形态：默认圆角矩形，circle 圆形头像窗、portrait_card 竖构图圆角人像窗适合口播讲解。 */
    shape: z.enum(['rounded', 'circle', 'portrait_card']).optional(),
  }),
} satisfies Record<ContainerTemplateId, z.ZodType>;

const schemas = {
  overlay_news_bug: OverlayNewsBugPropsSchema,
  overlay_news_ticker: OverlayNewsTickerPropsSchema,
  overlay_quote_card: OverlayQuoteCardPropsSchema,
  overlay_part_callout: OverlayPartCalloutPropsSchema,
  overlay_spec_card: OverlaySpecCardPropsSchema,
  overlay_price_tag: OverlayPriceTagPropsSchema,
  overlay_camera_rec: OverlayCameraRecPropsSchema,
  overlay_polaroid_note: OverlayPolaroidNotePropsSchema,
  overlay_chapter_card: OverlayChapterCardPropsSchema,
  overlay_vlog_title: OverlayVlogTitlePropsSchema,
  overlay_location_stamp: OverlayLocationStampPropsSchema,
  overlay_letterbox_caption: OverlayLetterboxCaptionPropsSchema,
  overlay_keyword_pop: OverlayKeywordPopPropsSchema,
  overlay_talking_callout: OverlayTalkingCalloutPropsSchema,
} satisfies Record<OverlayTemplateId, z.ZodType>;

/** 元素库一键插入时采用的示例内容，自定义参数单独按完整契约校验。 */
export const OVERLAY_TEMPLATE_DEFAULTS = {
  overlay_news_bug: { title: '城市观察', live: true, timeLabel: '18:30' },
  overlay_news_ticker: {
    items: ['滨江步道今日全线开放', '周末增开两条夜间公交线路', '市图书馆延长开放时间至晚九点'],
  },
  overlay_quote_card: {
    quote: '过去要绕过两座桥，现在沿着江边走，十分钟就能到学校。',
    author: '陈雨',
    source: '沿江社区居民',
  },
  overlay_part_callout: { x: 0.42, y: 0.44, title: '调焦环', detail: '细密滚花，方便单手微调' },
  overlay_spec_card: {
    title: '镜头规格',
    rows: [
      { name: '焦距', value: 35, unit: 'mm' },
      { name: '最大光圈', value: 1.8 },
      { name: '重量', value: 280, unit: 'g' },
    ],
    countUp: true,
  },
  overlay_price_tag: { price: 1299, originalPrice: 1499, promo: '首发限时优惠' },
  overlay_vlog_title: {
    title: '盛夏海岸线',
    subtitle: 'SUMMER BY THE SEA',
    meta: 'DAY 01 · 环海公路',
  },
  overlay_location_stamp: { location: '日落海湾', timeLabel: '18:40', caption: '晚风与浪声' },
  overlay_letterbox_caption: {},
  overlay_camera_rec: { cameraLabel: 'CAM A · 24FPS', meta: 'ISO 200 · f/2.8 · 1/500' },
  overlay_polaroid_note: {
    title: '海风与下午茶',
    note: '微甜奶油和窗外的海',
    date: 'JUL 18 · 16:50',
  },
  overlay_chapter_card: { chapter: 'PART 02', title: '落日海湾', subtitle: '18:42 · GOLDEN HOUR' },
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

/** 从校验契约按声明顺序读取可选位置。无 placement 的全幅装饰不参与自动选位。 */
export function overlayPlacements(templateId: OverlayTemplateId): readonly string[] {
  const { shape } = schemas[templateId];
  return 'placement' in shape ? shape.placement.removeDefault().options : [];
}
