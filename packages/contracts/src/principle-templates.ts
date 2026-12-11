import { z } from 'zod';
import {
  createPrincipleStagesSchema,
  PRINCIPLE_MAX_STAGES,
  PRINCIPLE_STAGE_DIP_SEC,
  PrincipleBeatsSchema,
  type PrincipleTemplateStage,
  type PrincipleTemplateStagedProps,
} from './principle-template-base.js';
import { PrincipleMatrixGridPropsSchema } from './principle-template-matrix-grid.js';
import { PrincipleDistributionComparePropsSchema } from './principle-template-distribution-compare.js';
import { PrincipleParamSweepPropsSchema } from './principle-template-param-sweep.js';
import { PrincipleTimelineBarsPropsSchema } from './principle-template-timeline-bars.js';

export {
  createPrincipleStagesSchema,
  PRINCIPLE_MAX_STAGES,
  PRINCIPLE_STAGE_DIP_SEC,
  PrincipleBeatsSchema,
  type PrincipleTemplateStage,
  type PrincipleTemplateStagedProps,
};

/** 场景模板分类：stage 为舞台/片头类模板，principle 为结构化参数驱动的原理教学模板，overlay 为实拍透明包装。 */
export const SceneTemplateCategorySchema = z.enum(['stage', 'principle', 'overlay']);
/** 场景模板分类枚举类型。 */
export type SceneTemplateCategory = z.infer<typeof SceneTemplateCategorySchema>;

/** 已注册的原理模板标识列表；后续新增原理模板时先在此登记 ID 并补齐对应 Schema。 */
export const PRINCIPLE_TEMPLATE_IDS = [
  'principle_token_stream',
  'principle_formula_stage',
  'principle_matrix_grid',
  'principle_distribution_compare',
  'principle_param_sweep',
  'principle_timeline_bars',
] as const;

/** 原理模板标识校验 Schema。 */
export const PrincipleTemplateIdSchema = z.enum(PRINCIPLE_TEMPLATE_IDS);
/** 原理模板标识类型。 */
export type PrincipleTemplateId = z.infer<typeof PrincipleTemplateIdSchema>;

/** 判断给定模板标识是否属于结构化参数校验的原理模板。 */
export function isPrincipleTemplateId(id: string): id is PrincipleTemplateId {
  return (PRINCIPLE_TEMPLATE_IDS as readonly string[]).includes(id);
}

/** Token 序列流水线单个 token 状态枚举。 */
export const PrincipleTokenStateSchema = z
  .enum(['draft', 'accepted', 'rejected', 'resampled'], {
    error: 'state 必须为 draft、accepted、rejected 或 resampled 之一',
  })
  .describe('token 状态：draft 草稿 / accepted 验收通过 / rejected 验收拒绝 / resampled 补采替换');

/** Token 序列流水线中的单项定义。 */
export const PrincipleTokenItemSchema = z
  .strictObject({
    text: z
      .string({ error: 'text 必须为字符串' })
      .trim()
      .min(1, 'text 不能为空')
      .max(24, 'text 长度不能超过 24 字')
      .describe('token 卡片上显示的词或符号'),
    state: PrincipleTokenStateSchema,
    note: z
      .string({ error: 'note 必须为字符串' })
      .trim()
      .min(1, 'note 若提供则不能为空')
      .max(36, 'note 长度不能超过 36 字')
      .optional()
      .describe('可选短注释，如单步耗时、概率或补采说明'),
  })
  .describe('单个 token 项定义');

/**
 * 模板 A：`principle_token_stream`（Token 序列流水线）严格参数 Schema。
 *
 * 适用于自回归逐词生成、投机解码「小模型打草稿 + 大模型并行验收」、流水线逐格推演等原理镜头。
 * `beats` 步骤映射：第 0..N-1 步对应逐个 token 吐出；若提供 `verifier`，第 N 步进入逐格验收，第 N+1 步展示汇总结果。
 */
export const PrincipleTokenStreamPropsSchema = z
  .strictObject({
    title: z
      .string({ error: 'title 必须为字符串' })
      .trim()
      .min(1, 'title 不能为空')
      .max(48, 'title 长度不能超过 48 字')
      .describe('画面顶部主标题，建议 4–18 字'),
    context: z
      .string({ error: 'context 必须为字符串' })
      .trim()
      .min(1, 'context 若提供则不能为空')
      .max(80, 'context 长度不能超过 80 字')
      .optional()
      .describe('可选输入前文提示，展示在生成者模块上方'),
    tokens: z
      .array(PrincipleTokenItemSchema, { error: 'tokens 必须为 token 项数组' })
      .min(1, 'tokens 至少需要 1 个元素')
      .max(12, 'tokens 最多允许 12 个元素')
      .describe('按顺序排列的 1–12 个 token 卡片'),
    producer: z
      .string({ error: 'producer 必须为字符串' })
      .trim()
      .min(1, 'producer 不能为空')
      .max(24, 'producer 长度不能超过 24 字')
      .describe('左侧生成者标签，例如「草稿模型」'),
    verifier: z
      .string({ error: 'verifier 必须为字符串' })
      .trim()
      .min(1, 'verifier 若提供则不能为空')
      .max(24, 'verifier 长度不能超过 24 字')
      .optional()
      .describe('可选验证者标签，例如「大模型」；提供后自动开启逐格验收与通过汇总阶段'),
    beats: PrincipleBeatsSchema.optional(),
  })
  .describe('Token 序列流水线原理模板参数');

/** 公式舞台中单个分解项的语义色调。 */
export const PrincipleFormulaToneSchema = z
  .enum(['accent', 'positive', 'negative', 'neutral'], {
    error: 'tone 必须为 accent、positive、negative 或 neutral 之一',
  })
  .describe(
    '公式项语义色调：accent 主题强调 / positive 正向通过 / negative 负向警示 / neutral 中性',
  );

/** 公式舞台中的单个分解项。 */
export const PrincipleFormulaTermSchema = z
  .strictObject({
    text: z
      .string({ error: 'text 必须为字符串' })
      .trim()
      .min(1, 'text 不能为空')
      .max(48, 'text 长度不能超过 48 字')
      .describe('公式项文本，支持简单上下标标记，如 x^2、x_i、α^{k+1}、p_{target}(x)'),
    note: z
      .string({ error: 'note 必须为字符串' })
      .trim()
      .min(1, 'note 若提供则不能为空')
      .max(48, 'note 长度不能超过 48 字')
      .optional()
      .describe('可选下方引线注释，说明该项的直观含义'),
    tone: PrincipleFormulaToneSchema.optional(),
  })
  .describe('公式主体中的单个高亮分解项');

/**
 * 模板 B：`principle_formula_stage`（公式舞台）严格参数 Schema。
 *
 * 适用于概率公式、损失函数、加速比推导等需要大字号逐项拆解与引线注释的原理镜头。
 * `beats` 步骤映射：第 0 步为标题出现；若提供 `lhs` 则第 1 步为等式左边出现；随后依次点亮每个 `terms[k]` 及引线注释；若提供 `result` 则最后一步高亮结论。
 */
export const PrincipleFormulaStagePropsSchema = z
  .strictObject({
    title: z
      .string({ error: 'title 必须为字符串' })
      .trim()
      .min(1, 'title 不能为空')
      .max(48, 'title 长度不能超过 48 字')
      .describe('画面顶部主标题，建议 4–18 字'),
    lhs: z
      .string({ error: 'lhs 必须为字符串' })
      .trim()
      .min(1, 'lhs 若提供则不能为空')
      .max(40, 'lhs 长度不能超过 40 字')
      .optional()
      .describe('可选等号左边表达式，支持简单上下标标记（如 P_{acc}(x) =）'),
    terms: z
      .array(PrincipleFormulaTermSchema, { error: 'terms 必须为公式项数组' })
      .min(1, 'terms 至少需要 1 个公式项')
      .max(8, 'terms 最多允许 8 个公式项')
      .describe('公式主体的 1–8 个分解项，按节拍依次点亮并用引线连接下方注释'),
    result: z
      .string({ error: 'result 必须为字符串' })
      .trim()
      .min(1, 'result 若提供则不能为空')
      .max(64, 'result 长度不能超过 64 字')
      .optional()
      .describe('可选最终数值或结论高亮栏（支持上下标标记）'),
    beats: PrincipleBeatsSchema.optional(),
  })
  .describe('公式舞台原理模板参数');

/** 原理模板 ID 到严格 Zod 参数 Schema 的集中注册表；新增原理模板须同步在此登记。 */
export const PRINCIPLE_TEMPLATE_PROP_SCHEMAS = {
  principle_token_stream: PrincipleTokenStreamPropsSchema,
  principle_formula_stage: PrincipleFormulaStagePropsSchema,
  principle_matrix_grid: PrincipleMatrixGridPropsSchema,
  principle_distribution_compare: PrincipleDistributionComparePropsSchema,
  principle_param_sweep: PrincipleParamSweepPropsSchema,
  principle_timeline_bars: PrincipleTimelineBarsPropsSchema,
} as const satisfies Record<PrincipleTemplateId, z.ZodTypeAny>;

/** 原理模板 ID 到多阶段 `stages` 严格 Zod Schema 的集中注册表（每个阶段复用对应单阶段 Schema）。 */
export const PRINCIPLE_TEMPLATE_STAGED_SCHEMAS = {
  principle_token_stream: createPrincipleStagesSchema(PrincipleTokenStreamPropsSchema),
  principle_formula_stage: createPrincipleStagesSchema(PrincipleFormulaStagePropsSchema),
  principle_matrix_grid: createPrincipleStagesSchema(PrincipleMatrixGridPropsSchema),
  principle_distribution_compare: createPrincipleStagesSchema(
    PrincipleDistributionComparePropsSchema,
  ),
  principle_param_sweep: createPrincipleStagesSchema(PrincipleParamSweepPropsSchema),
  principle_timeline_bars: createPrincipleStagesSchema(PrincipleTimelineBarsPropsSchema),
} as const satisfies Record<PrincipleTemplateId, z.ZodTypeAny>;

/** 各原理模板校验后的强类型参数映射。 */
export type PrincipleTemplatePropsMap = {
  [K in PrincipleTemplateId]: z.infer<(typeof PRINCIPLE_TEMPLATE_PROP_SCHEMAS)[K]>;
};

export type PrincipleTokenStreamProps = PrincipleTemplatePropsMap['principle_token_stream'];
export type PrincipleFormulaStageProps = PrincipleTemplatePropsMap['principle_formula_stage'];

function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return 'props';
  let out = '';
  for (const seg of path) {
    if (typeof seg === 'number') {
      out += `[${seg}]`;
    } else {
      const key = String(seg);
      out += out ? `.${key}` : key;
    }
  }
  return out;
}

function formatIssuePrefix(path: readonly PropertyKey[]): string {
  const formatted = formatIssuePath(path);
  if (path[0] === 'stages' && typeof path[1] === 'number') {
    return `第 ${path[1] + 1} 阶段（${formatted}）`;
  }
  return formatted;
}

function localizeIssueMessage(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') {
    const keys = issue.keys.map((k) => `"${k}"`).join('、');
    return `包含未定义的字段：${keys}`;
  }
  if (/[\u4e00-\u9fff]/.test(issue.message)) {
    return issue.message;
  }
  if (issue.code === 'invalid_type') {
    const received =
      'input' in issue && issue.input === undefined
        ? '缺失（undefined）'
        : typeof ('input' in issue ? issue.input : undefined);
    return `字段类型不合法（期望 ${issue.expected}，实际 ${received}）`;
  }
  if (issue.code === 'too_small') {
    return `数值或元素数量低于下限（最小 ${String(issue.minimum)}）`;
  }
  if (issue.code === 'too_big') {
    return `数值或元素数量超过上限（最大 ${String(issue.maximum)}）`;
  }
  return `参数不合法（${issue.message}）`;
}

/** 将原理模板参数 ZodError 格式化为可读的字段级中文报错（多阶段自动标注阶段序号），便于 AI 导演精准修正入参。 */
export function formatPrincipleTemplatePropsError(
  templateId: PrincipleTemplateId,
  error: z.ZodError,
): string {
  const details = error.issues.map(
    (issue) => `${formatIssuePrefix(issue.path)}：${localizeIssueMessage(issue)}`,
  );
  return `原理模板 ${templateId} 参数校验失败：${details.join('；')}`;
}

function hasStagedPropsInput(input: unknown): boolean {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return false;
  }
  return (
    Object.hasOwn(input, 'stages') && (input as Record<string, unknown>)['stages'] !== undefined
  );
}

/**
 * 校验指定原理模板的 props（同时支持单阶段完整参数与多阶段 `{ stages: [{ at, props }, ...] }`），
 * 成功返回规范化后的强类型参数，失败返回字段级（含阶段序号）中文报错明细。
 */
export function validatePrincipleTemplateProps<K extends PrincipleTemplateId>(
  templateId: K,
  props: unknown,
):
  | {
      readonly ok: true;
      readonly data: PrincipleTemplateStagedProps<PrincipleTemplatePropsMap[K]>;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly issues: readonly {
        readonly path: readonly PropertyKey[];
        readonly message: string;
      }[];
    } {
  const raw = props ?? {};
  const schema = hasStagedPropsInput(raw)
    ? PRINCIPLE_TEMPLATE_STAGED_SCHEMAS[templateId]
    : PRINCIPLE_TEMPLATE_PROP_SCHEMAS[templateId];
  const parsed = schema.safeParse(raw);
  if (parsed.success) {
    return {
      ok: true,
      data: parsed.data as PrincipleTemplateStagedProps<PrincipleTemplatePropsMap[K]>,
    };
  }
  return {
    ok: false,
    message: formatPrincipleTemplatePropsError(templateId, parsed.error),
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path,
      message: `${formatIssuePrefix(issue.path)}：${localizeIssueMessage(issue)}`,
    })),
  };
}
