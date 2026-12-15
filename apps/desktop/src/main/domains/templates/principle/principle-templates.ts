/**
 * Linetest 原理模板库总注册表与构建入口。
 *
 * 各原理模板（Token 序列流水线、公式推演舞台、矩阵网格、分布对比、参数扫描曲线、时间线/甘特条）
 * 的纯布局计算与默认参数分置于独立模块，共享前置底座由 `principle-prelude.ts` 统一装配。
 */

import {
  SCENE_TEMPLATE_CATALOG,
  validatePrincipleTemplateProps,
  type PrincipleParamSweepProps,
  type PrincipleTemplateId,
  type PrincipleTimelineBarsProps,
  type VideoToolInput,
} from '@linetest/contracts';
import {
  computePrincipleLayout,
  derivePrincipleTheme,
  parseMathRuns,
  PRINCIPLE_SUBTITLE_GAP_PX,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  principleBeatProgress,
  principleRamp,
  resolvePrincipleBeats,
  resolvePrincipleStageAtTime,
  wrapPrincipleTextLines,
  type MathRun,
  type PrincipleBeatSchedule,
  type PrincipleFontSizes,
  type PrincipleLayoutGrid,
  type PrinciplePalette,
  type PrincipleRect,
  type ResolvedPrincipleStageState,
} from './principle-template-base.js';
import {
  FORMULA_STAGE_DEFAULT_PROPS,
  FORMULA_STAGE_TEMPLATE_BODY,
  computeFormulaStageLayout,
  formulaStageStepCount,
  type FormulaStageLayout,
} from './principle-formula-stage.js';
import { PRINCIPLE_SHARED_PRELUDE, wrapPrincipleTemplateBody } from './principle-prelude.js';
import {
  DISTRIBUTION_COMPARE_DEFAULT_PROPS,
  DISTRIBUTION_COMPARE_TEMPLATE_BODY,
} from './principle-template-distribution-compare.js';
import {
  MATRIX_GRID_DEFAULT_PROPS,
  MATRIX_GRID_TEMPLATE_BODY,
} from './principle-template-matrix-grid.js';
import {
  PRINCIPLE_PARAM_SWEEP_BODY,
  PRINCIPLE_PARAM_SWEEP_DEFAULTS,
} from './principle-template-param-sweep.js';
import {
  PRINCIPLE_TIMELINE_BARS_BODY,
  PRINCIPLE_TIMELINE_BARS_DEFAULTS,
} from './principle-template-timeline-bars.js';
import {
  TOKEN_STREAM_DEFAULT_PROPS,
  TOKEN_STREAM_TEMPLATE_BODY,
  computeTokenStreamLayout,
  tokenStreamStepCount,
  type TokenStreamLayout,
} from './principle-token-stream.js';

export {
  computeFormulaStageLayout,
  computePrincipleLayout,
  computeTokenStreamLayout,
  derivePrincipleTheme,
  formulaStageStepCount,
  parseMathRuns,
  PRINCIPLE_SHARED_PRELUDE,
  PRINCIPLE_SUBTITLE_GAP_PX,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  principleBeatProgress,
  principleRamp,
  resolvePrincipleBeats,
  resolvePrincipleStageAtTime,
  tokenStreamStepCount,
  wrapPrincipleTextLines,
  type FormulaStageLayout,
  type MathRun,
  type PrincipleBeatSchedule,
  type PrincipleFontSizes,
  type PrincipleLayoutGrid,
  type PrinciplePalette,
  type PrincipleRect,
  type ResolvedPrincipleStageState,
  type TokenStreamLayout,
};

type SceneProps = VideoToolInput<'propose_custom_scene'>['props'];

/** 原理模板默认演示参数（均严格符合对应 Zod Schema，用于左侧元素库一键插入）。 */
export const PRINCIPLE_TEMPLATE_DEFAULTS = {
  principle_token_stream: TOKEN_STREAM_DEFAULT_PROPS,
  principle_formula_stage: FORMULA_STAGE_DEFAULT_PROPS,
  get principle_matrix_grid() {
    return MATRIX_GRID_DEFAULT_PROPS;
  },
  get principle_distribution_compare() {
    return DISTRIBUTION_COMPARE_DEFAULT_PROPS;
  },
  principle_param_sweep: PRINCIPLE_PARAM_SWEEP_DEFAULTS satisfies PrincipleParamSweepProps,
  principle_timeline_bars: PRINCIPLE_TIMELINE_BARS_DEFAULTS satisfies PrincipleTimelineBarsProps,
} as const;

function toSceneProps(value: object): SceneProps {
  return Object.fromEntries(Object.entries(value));
}

interface PrincipleTemplateBuilderEntry {
  readonly buildCode: () => string;
  readonly getDefaults: () => SceneProps;
}

/** 原理模板源码与默认参数集中表（按需延迟读取，避免子模块互引时顶层求值顺序问题）。 */
const PRINCIPLE_TEMPLATE_BUILDERS: Record<PrincipleTemplateId, PrincipleTemplateBuilderEntry> = {
  principle_token_stream: {
    buildCode: () =>
      wrapPrincipleTemplateBody('principle_token_stream', TOKEN_STREAM_TEMPLATE_BODY),
    getDefaults: () => toSceneProps(TOKEN_STREAM_DEFAULT_PROPS),
  },
  principle_formula_stage: {
    buildCode: () =>
      wrapPrincipleTemplateBody('principle_formula_stage', FORMULA_STAGE_TEMPLATE_BODY),
    getDefaults: () => toSceneProps(FORMULA_STAGE_DEFAULT_PROPS),
  },
  principle_matrix_grid: {
    buildCode: () => wrapPrincipleTemplateBody('principle_matrix_grid', MATRIX_GRID_TEMPLATE_BODY),
    getDefaults: () => toSceneProps(MATRIX_GRID_DEFAULT_PROPS),
  },
  principle_distribution_compare: {
    buildCode: () =>
      wrapPrincipleTemplateBody(
        'principle_distribution_compare',
        DISTRIBUTION_COMPARE_TEMPLATE_BODY,
      ),
    getDefaults: () => toSceneProps(DISTRIBUTION_COMPARE_DEFAULT_PROPS),
  },
  principle_param_sweep: {
    buildCode: () => wrapPrincipleTemplateBody('principle_param_sweep', PRINCIPLE_PARAM_SWEEP_BODY),
    getDefaults: () => toSceneProps(PRINCIPLE_PARAM_SWEEP_DEFAULTS),
  },
  principle_timeline_bars: {
    buildCode: () =>
      wrapPrincipleTemplateBody('principle_timeline_bars', PRINCIPLE_TIMELINE_BARS_BODY),
    getDefaults: () => toSceneProps(PRINCIPLE_TIMELINE_BARS_DEFAULTS),
  },
};

/**
 * 构建原理模板产物（元数据、拼接共享底座后的源码、经严格校验的参数）。
 * - 未传 `customProps` 时使用默认演示参数（供工作台元素库一键插入）；
 * - 传入 `customProps` 时严格按注册表 Zod Schema 校验，不合法直接抛出字段级中文错误。
 */
export function buildPrincipleTemplate(
  templateId: PrincipleTemplateId,
  customProps?: Readonly<Record<string, unknown>>,
) {
  const meta = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
  if (!meta) throw new Error('未知原理模板：' + templateId);
  const builder = PRINCIPLE_TEMPLATE_BUILDERS[templateId];
  const rawProps = customProps === undefined ? builder.getDefaults() : customProps;
  const checked = validatePrincipleTemplateProps(templateId, rawProps);
  if (!checked.ok) throw new Error(checked.message);
  return {
    meta,
    code: builder.buildCode(),
    defaultProps: toSceneProps(checked.data),
  };
}
