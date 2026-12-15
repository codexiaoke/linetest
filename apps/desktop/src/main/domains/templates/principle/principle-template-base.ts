/**
 * Linetest 原理模板库零依赖纯函数基础门面模块。
 *
 * 汇总几何类型、安全区网格、多阶段时间选择、主题派生、节拍求值、
 * 上下标解析与确定性折行算法，供 `principle-templates.ts` 与各子模块共同引用。
 */

export {
  clampNum,
  PRINCIPLE_STAGE_DIP_IN_START_RATIO,
  PRINCIPLE_STAGE_DIP_OUT_END_RATIO,
  PRINCIPLE_SUBTITLE_GAP_PX,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  principleRectsOverlap,
  type MathRun,
  type PrincipleFontSizes,
  type PrincipleLayoutGrid,
  type PrinciplePalette,
  type PrincipleRect,
  type ResolvedPrincipleStageState,
} from './principle-types.js';

export { derivePrincipleTheme } from './principle-theme.js';

export {
  computeNiceAxisTicks,
  computePrincipleLayout,
  principleBeatProgress,
  principleRamp,
  resolvePrincipleBeats,
  resolvePrincipleStageAtTime,
  type PrincipleBeatSchedule,
} from './principle-motion.js';

export { parseMathRuns, wrapPrincipleTextLines } from './principle-text-wrap.js';
