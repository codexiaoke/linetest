import { z } from 'zod';

/** 分布对比模板展示形态：bars 为并排柱状对比，stacked 为 100% 横向堆叠比例条。 */
export const PrincipleDistributionModeSchema = z
  .enum(['bars', 'stacked'], {
    error: 'mode 必须为 bars 或 stacked 之一',
  })
  .describe('展示形态：bars 并排柱状（竖屏自动转为横向条）/ stacked 横向 100% 堆叠比例条');
/** 分布对比展示形态类型。 */
export type PrincipleDistributionMode = z.infer<typeof PrincipleDistributionModeSchema>;

/** 单条离散概率分布序列定义。 */
export const PrincipleDistributionSeriesSchema = z
  .strictObject({
    label: z
      .string({ error: '分布名称 label 必须为字符串' })
      .trim()
      .min(1, '分布名称 label 不能为空')
      .max(24, '分布名称 label 长度不能超过 24 字')
      .describe('分布名称，例如「目标分布 p(x)」或「草稿分布 q(x)」'),
    values: z
      .array(
        z
          .number({ error: '概率值必须为数字' })
          .finite('概率值必须为有限数字')
          .min(0, '概率值不能小于 0')
          .max(1, '概率值不能大于 1'),
        { error: 'values 必须为 0–1 之间的概率数字数组' },
      )
      .min(2, 'values 至少需要 2 个概率值')
      .max(8, 'values 最多允许 8 个概率值')
      .describe('与 categories 等长的 0–1 概率数组，总和须约等于 1（允许 ±0.02 容差）'),
  })
  .describe('单条离散概率分布定义');

/** 正残差归一化分布阶段配置：基于 series[0] 与 series[1] 确定性计算 norm(max(0, a − b))。 */
export const PrincipleDistributionResidualSchema = z
  .strictObject({
    label: z
      .string({ error: '残差标题 label 必须为字符串' })
      .trim()
      .min(1, '残差标题 label 不能为空')
      .max(32, '残差标题 label 长度不能超过 32 字')
      .describe('残差阶段标题，例如「修正重采样 norm(max(0, p − q))」'),
    show: z
      .boolean({ error: 'residual.show 必须为布尔值' })
      .describe('是否展示从差值 (a − b) 到负值归零再归一化的残差分布阶段'),
  })
  .describe('残差分布阶段配置');

/** 高亮类别与短注释定义。 */
export const PrincipleDistributionHighlightSchema = z
  .strictObject({
    category: z
      .string({ error: 'highlight.category 必须为字符串' })
      .trim()
      .min(1, 'highlight.category 不能为空')
      .max(16, 'highlight.category 长度不能超过 16 字')
      .describe('要重点高亮的类别名称，必须与 categories 中的某一项一致'),
    note: z
      .string({ error: 'highlight.note 必须为字符串' })
      .trim()
      .min(1, 'highlight.note 若提供则不能为空')
      .max(56, 'highlight.note 长度不能超过 56 字')
      .optional()
      .describe('可选针对该高亮类别的短结论注释，例如「草稿高估 2 倍，接受概率 50%」'),
  })
  .describe('高亮类别与短注释定义');

/**
 * 与 `PrincipleBeatsSchema` 保持完全一致的独立节拍校验定义，
 * 避免独立模板文件反向引用 `principle-templates.ts` 引发 ESM 模块顶层循环依赖。
 */
const DistributionCompareBeatsSchema = z
  .array(
    z
      .number({ error: '节拍时间必须为数字（单位：秒）' })
      .finite('节拍时间必须为有限数字')
      .min(0, '节拍时间不能小于 0 秒'),
    { error: 'beats 必须为数字数组（单位：秒）' },
  )
  .max(32, '节拍数量最多允许 32 个')
  .superRefine((beats, ctx) => {
    for (let i = 1; i < beats.length; i++) {
      const prev = beats[i - 1];
      const curr = beats[i];
      if (prev !== undefined && curr !== undefined && curr < prev) {
        ctx.addIssue({
          code: 'custom',
          path: [i],
          message: `第 ${i + 1} 个节拍时间（${curr}s）不能早于前一个节拍（${prev}s），节拍必须单调不减`,
        });
      }
    }
  })
  .describe('每一步视觉揭示的触发时刻数组（单位：秒，相对片段起点，单调不减）');

/** 概率总和允许的浮点与四舍五入容差（±0.02）。 */
export const DISTRIBUTION_SUM_TOLERANCE = 0.02;

/**
 * 模板 `principle_distribution_compare`（分布对比 + 残差）严格参数 Schema。
 *
 * 适用于两个概率分布逐项对比（如目标分布 p 与草稿分布 q）、正残差 `norm(max(0, a − b))` 重采样、
 * Softmax 温度缩放前后对比、量化前后分布误差等原理镜头。
 *
 * `beats` 步骤映射：
 * - 第 0 步：`series[0]` 分布展开；
 * - 若有 `series[1]`：下一步 `series[1]` 分布展开；
 * - 若有 `highlight`：下一步高亮指定类别并弹出注释；
 * - 若 `residual.show === true`：依次进入「差值 `a − b`」与「负值归零并归一化 `norm(max(0, a − b))`」两个阶段。
 */
export const PrincipleDistributionComparePropsSchema = z
  .strictObject({
    title: z
      .string({ error: 'title 必须为字符串' })
      .trim()
      .min(1, 'title 不能为空')
      .max(48, 'title 长度不能超过 48 字')
      .describe('画面顶部主标题，建议 4–18 字'),
    categories: z
      .array(
        z
          .string({ error: '类别名必须为字符串' })
          .trim()
          .min(1, '类别名不能为空')
          .max(16, '单个类别名长度不能超过 16 字'),
        { error: 'categories 必须为类别名字符串数组' },
      )
      .min(2, 'categories 至少需要 2 个类别')
      .max(8, 'categories 最多允许 8 个类别')
      .describe('2–8 个互不重复的类别名称'),
    series: z
      .array(PrincipleDistributionSeriesSchema, { error: 'series 必须为概率分布数组' })
      .min(1, 'series 至少需要 1 条分布')
      .max(2, 'series 最多允许 2 条分布')
      .describe('1–2 条概率分布（开启 residual.show 时按 series[0] − series[1] 计算正残差）'),
    mode: PrincipleDistributionModeSchema.optional(),
    residual: PrincipleDistributionResidualSchema.optional(),
    highlight: PrincipleDistributionHighlightSchema.optional(),
    beats: DistributionCompareBeatsSchema.optional(),
  })
  .superRefine((data, ctx) => {
    const catCount = data.categories.length;
    const seen = new Set<string>();
    for (let i = 0; i < catCount; i++) {
      const cat = data.categories[i];
      if (cat === undefined) continue;
      if (seen.has(cat)) {
        ctx.addIssue({
          code: 'custom',
          path: ['categories', i],
          message: `categories[${i}] 中的类别名 "${cat}" 重复，每个类别名必须唯一`,
        });
      }
      seen.add(cat);
    }

    for (let s = 0; s < data.series.length; s++) {
      const item = data.series[s];
      if (!item) continue;
      if (item.values.length !== catCount) {
        ctx.addIssue({
          code: 'custom',
          path: ['series', s, 'values'],
          message: `series[${s}].values 长度（${item.values.length}）必须与 categories 数量（${catCount}）一致`,
        });
      }
      const sum = item.values.reduce((acc, v) => acc + v, 0);
      if (Math.abs(sum - 1) > DISTRIBUTION_SUM_TOLERANCE + 1e-9) {
        ctx.addIssue({
          code: 'custom',
          path: ['series', s, 'values'],
          message: `series[${s}].values 概率之和为 ${sum.toFixed(3)}，必须约等于 1（允许 ±0.02 容差）`,
        });
      }
    }

    if (data.residual?.show && data.series.length < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['residual'],
        message: '开启残差分布（residual.show = true）时至少需要 2 条对比分布（series 长度须为 2）',
      });
    }

    if (data.highlight && !seen.has(data.highlight.category)) {
      ctx.addIssue({
        code: 'custom',
        path: ['highlight', 'category'],
        message: `高光类别 "${data.highlight.category}" 不在 categories 列表中`,
      });
    }
  })
  .describe('分布对比与正残差重采样原理模板参数');

/** 分布对比 + 残差模板校验后的参数类型。 */
export type PrincipleDistributionCompareProps = z.infer<
  typeof PrincipleDistributionComparePropsSchema
>;
