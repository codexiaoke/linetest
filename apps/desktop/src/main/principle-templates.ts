/**
 * Linetest 原理模板库公共底座与内置原理模板实现。
 *
 * ============================================================================
 * 如何新增一个原理模板（面向后续 P2/P3 并行任务的接入指南）
 * ============================================================================
 *
 * 1. 契约注册（`packages/contracts/src/principle-templates.ts`）
 *    - 将新模板 ID 加入 `PRINCIPLE_TEMPLATE_IDS`（命名约定：`principle_<snake_case>`）；
 *    - 使用 `z.strictObject` 定义该模板的严格参数 Schema，每个字段写清楚中文 `describe` 与中文错误提示，
 *      并挂载共用节拍字段 `beats: PrincipleBeatsSchema.optional()`；
 *    - 在 `PRINCIPLE_TEMPLATE_PROP_SCHEMAS` 注册表补齐映射（`Record<PrincipleTemplateId, z.ZodTypeAny>`
 *      会在编译期强制穷尽检查）。
 *
 * 2. 目录登记（`packages/contracts/src/ipc.ts`）
 *    - 在 `SCENE_TEMPLATE_CATALOG` 中追加条目，设置 `category: 'principle'`、`runtime: 'canvas2d'`、
 *      合理默认时长 `durationTicks`（60,000 ticks/s）以及中文 `label` / `description`。
 *
 * 3. 默认参数、布局与源码（本文件 `apps/desktop/src/main/principle-templates.ts`）
 *    - 为新模板准备一组完整合法的 `defaultProps`（供左侧元素库点击插入时直接演示效果，
 *      必须通过对应 Zod Schema）；
 *    - 实现并导出纯布局计算函数 `compute<Name>Layout(width, height, props)`，
 *      所有关键元素包围盒必须严格落在 `computePrincipleLayout(width, height).safe` 之内，
 *      底部净空由 `@linetest/scene-runtime` 的 `computeSubtitleOccupiedBounds`（2 行字幕最坏占用 + 24px@1080p 间距）推导；
 *    - 编写 Canvas 2D 模板源码，通过 `wrapPrincipleTemplateBody(templateBody)` 自动拼接公共底座、多阶段 `stages` 调度与 `measureElements` 上报；
 *    - 严守帧确定性铁律：只消费 `ctx.timeSec` / `ctx.progress` / `ctx.width` / `ctx.height` / `ctx.theme` /
 *      `ctx.props`，禁止 `Math.random`、`Date`、`performance`、定时器以及外部/全局对象，
 *      也避免在代码标识符中出现沙箱禁用词（如 `location`、`process`、`self`、`window`、`global`）。
 *    - 在 `PRINCIPLE_TEMPLATE_BUILDERS` 映射表注册构造器（TypeScript 会强制穷尽检查）。
 *
 * 4. 界面图标与导演指南
 *    - 在 `apps/desktop/src/renderer/features/resources/PrimitivePreviewIcon.tsx` 补齐该模板的线稿图标；
 *    - 在 `apps/desktop/src/main/editing-guide.ts` 与 `skills/linetest-video-director/references/primitives-and-scenes.md`
 *      同步补齐参数说明与 JSON 示例（单测会强制校验两者逐字节一致，且独立 JSON 示例必须通过工具 Schema）。
 *
 * 5. 测试清单
 *    - 参数 Schema：合法参数通过；缺必填字段、类型错误、数组越界、非单调 `beats` 被拒绝并返回中文字段报错；
 *      通过 `propose_scene_template` 工具调用同样返回中文字段报错；
 *    - 帧确定性：同一帧重复渲染两次结果一致，乱序/倒序抽帧与顺序抽帧完全一致；
 *    - 布局安全区：16:9 与 9:16 视口下，所有关键元素包围盒均位于 `safe` 内且不侵入底部字幕区；
 *    - 节拍驱动：显式给定 `beats` 时，第 i 步在 `beats[i]` 之前未揭示、之后已揭示；省略 `beats` 时按时长均分；
 *    - 离屏实拍：16:9 与 9:16 下渲染 3 个关键时刻 PNG 并目检对比度、字号与留白。
 *
 * ============================================================================
 * 节拍时间轴 `beats` 换算约定
 * ============================================================================
 * - 单位：秒，相对当前片段起点，单调不减。
 * - 若有旁白词级时间戳（60,000 ticks/s），导演按以下公式换算：
 *     `beatSec = (word.startTick - clip.range.startTick) / 60000`
 * - 未传 `beats` 或长度不足时，由 `resolvePrincipleBeats` 按片段总时长均分补齐。
 */

import {
  formatSceneTemplateHeader,
  PRINCIPLE_STAGE_DIP_SEC,
  SCENE_TEMPLATE_CATALOG,
  validatePrincipleTemplateProps,
  type PrincipleFormulaStageProps,
  type PrincipleParamSweepProps,
  type PrincipleTemplateId,
  type PrincipleTimelineBarsProps,
  type PrincipleTokenStreamProps,
  type VideoToolInput,
} from '@linetest/contracts';
import { SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS } from '@linetest/scene-runtime';
import {
  computePrincipleLayout,
  derivePrincipleTheme,
  parseMathRuns,
  PRINCIPLE_STAGE_DIP_IN_START_RATIO,
  PRINCIPLE_STAGE_DIP_OUT_END_RATIO,
  PRINCIPLE_SUBTITLE_GAP_PX,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  principleBeatProgress,
  principleRamp,
  resolvePrincipleBeats,
  resolvePrincipleStageAtTime,
  wrapPrincipleTextLines,
  type MathRun,
  type PrincipleLayoutGrid,
  type PrinciplePalette,
  type PrincipleRect,
  type ResolvedPrincipleStageState,
} from './principle-template-base.js';
import {
  MATRIX_GRID_DEFAULT_PROPS,
  MATRIX_GRID_TEMPLATE_BODY,
} from './principle-template-matrix-grid.js';
import {
  DISTRIBUTION_COMPARE_DEFAULT_PROPS,
  DISTRIBUTION_COMPARE_TEMPLATE_BODY,
} from './principle-template-distribution-compare.js';
import {
  PRINCIPLE_PARAM_SWEEP_BODY,
  PRINCIPLE_PARAM_SWEEP_DEFAULTS,
} from './principle-template-param-sweep.js';
import {
  PRINCIPLE_TIMELINE_BARS_BODY,
  PRINCIPLE_TIMELINE_BARS_DEFAULTS,
} from './principle-template-timeline-bars.js';

export {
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
  type PrincipleLayoutGrid,
  type PrinciplePalette,
  type PrincipleRect,
  type ResolvedPrincipleStageState,
};

type SceneProps = VideoToolInput<'propose_custom_scene'>['props'];

/** 原理模板字号档位（按 1080p 短边折算：主标签/数值 >= 40px、次要说明 >= 28px、最小文字 >= 24px）。 */
export interface PrincipleFontSizes {
  readonly titlePx: number;
  readonly primaryPx: number;
  readonly secondaryPx: number;
  readonly minPx: number;
}

/** `principle_token_stream` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface TokenStreamLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly contextBox: PrincipleRect | null;
  readonly producerBox: PrincipleRect;
  readonly verifierBox: PrincipleRect | null;
  readonly streamBox: PrincipleRect;
  readonly tokenBoxes: readonly PrincipleRect[];
  readonly tokenRows: number;
  readonly tokenCols: number;
  readonly footerBox: PrincipleRect;
  readonly fontSizes: PrincipleFontSizes;
}

/** `principle_formula_stage` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface FormulaStageLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly stageBox: PrincipleRect;
  readonly mainFontPx: number;
  readonly lhsBox: PrincipleRect | null;
  readonly termBoxes: readonly PrincipleRect[];
  readonly noteBoxes: readonly (PrincipleRect | null)[];
  readonly resultBox: PrincipleRect | null;
  readonly fontSizes: PrincipleFontSizes;
}

function clampNum(v: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, v));
}

/** 返回 `principle_token_stream` 的规范节拍步数：N 个 token +（若含 verifier）验收与汇总 2 步。 */
export function tokenStreamStepCount(
  props: Pick<PrincipleTokenStreamProps, 'tokens' | 'verifier'>,
): number {
  return props.tokens.length + (props.verifier ? 2 : 0);
}

/** 计算 `principle_token_stream` 横竖屏下全部关键元素的包围盒（全部严格位于安全区内，竖屏纵向铺满主区）。 */
export function computeTokenStreamLayout(
  width: number,
  height: number,
  props: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>,
): TokenStreamLayout {
  const grid = computePrincipleLayout(width, height);
  const { main, portrait, unit } = grid;
  const n = Math.max(1, props.tokens.length);

  if (portrait) {
    const contextH = props.context ? Math.round(68 * unit) : 0;
    const contextBox: PrincipleRect | null = props.context
      ? { x: main.x, y: main.y, width: main.width, height: contextH }
      : null;

    const actorY = contextBox ? contextBox.y + contextBox.height + Math.round(18 * unit) : main.y;
    const actorH = Math.round(128 * unit);
    const actorGap = Math.round(18 * unit);
    const producerBox: PrincipleRect = props.verifier
      ? { x: main.x, y: actorY, width: (main.width - actorGap) / 2, height: actorH }
      : { x: main.x, y: actorY, width: main.width, height: actorH };
    const verifierBox: PrincipleRect | null = props.verifier
      ? {
          x: main.x + producerBox.width + actorGap,
          y: actorY,
          width: (main.width - actorGap) / 2,
          height: actorH,
        }
      : null;

    const footerH = Math.round(124 * unit);
    const footerBox: PrincipleRect = {
      x: main.x,
      y: main.y + main.height - footerH,
      width: main.width,
      height: footerH,
    };

    const streamTop = actorY + actorH + Math.round(20 * unit);
    const streamBottom = footerBox.y - Math.round(20 * unit);
    const streamH = Math.max(180 * unit, streamBottom - streamTop);
    const streamBox: PrincipleRect = {
      x: main.x,
      y: streamTop,
      width: main.width,
      height: streamH,
    };

    const padX = Math.round(20 * unit);
    const padY = Math.round(16 * unit);
    const innerX = streamBox.x + padX;
    const innerW = streamBox.width - padX * 2;
    const innerH = Math.max(120 * unit, streamBox.height - padY * 2);

    const tokenCols = n <= 4 ? 1 : 2;
    const tokenRows = Math.ceil(n / tokenCols);
    const colGap = tokenCols === 2 ? Math.round(28 * unit) : 0;
    const rowGap = Math.round((tokenRows >= 5 ? 12 : 18) * unit);
    const labelHead = Math.round((tokenRows >= 5 ? 26 : 30) * unit);
    const cellW = (innerW - colGap * (tokenCols - 1)) / tokenCols;
    const maxCardH = Math.round((n === 1 ? 320 : tokenCols === 1 ? 240 : 210) * unit);
    const availPerRow = (innerH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(44 * unit, Math.min(maxCardH, availPerRow - labelHead));
    const totalUsedH = tokenRows * (cardH + labelHead) + (tokenRows - 1) * rowGap;
    const startY = streamBox.y + padY + Math.max(0, (innerH - totalUsedH) / 2) + labelHead;

    const tokenBoxes: PrincipleRect[] = [];
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / tokenCols);
      const col = i % tokenCols;
      const itemsInRow = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
      const rowW = itemsInRow * cellW + (itemsInRow - 1) * colGap;
      const rowStartX = innerX + (innerW - rowW) / 2;
      tokenBoxes.push({
        x: rowStartX + col * (cellW + colGap),
        y: startY + row * (cardH + labelHead + rowGap),
        width: cellW,
        height: cardH,
      });
    }

    const fontSizes: PrincipleFontSizes = {
      titlePx: Math.round(46 * unit),
      primaryPx: Math.round((tokenCols === 1 ? 52 : tokenRows <= 4 ? 48 : 40) * unit),
      secondaryPx: Math.round(28 * unit),
      minPx: Math.round(24 * unit),
    };

    return {
      grid,
      header: grid.header,
      contextBox,
      producerBox,
      verifierBox,
      streamBox,
      tokenBoxes,
      tokenRows,
      tokenCols,
      footerBox,
      fontSizes,
    };
  }

  // 横屏 16:9：左侧前文 + 生成者/验证者模块，右侧 1~2 行 token 流水线，底部计时条或验收汇总栏。
  const footerH = Math.round(124 * unit);
  const footerGap = Math.round(24 * unit);
  const footerBox: PrincipleRect = {
    x: main.x,
    y: main.y + main.height - footerH,
    width: main.width,
    height: footerH,
  };
  const bodyTop = main.y;
  const bodyH = Math.max(200 * unit, footerBox.y - footerGap - bodyTop);

  const leftW = Math.round(main.width * 0.225);
  const leftGap = Math.round(main.width * 0.045);
  const streamX = main.x + leftW + leftGap;
  const streamW = main.x + main.width - streamX;
  const streamBox: PrincipleRect = {
    x: streamX,
    y: bodyTop,
    width: streamW,
    height: bodyH,
  };

  const contextH = props.context ? Math.round(58 * unit) : 0;
  const contextBox: PrincipleRect | null = props.context
    ? { x: main.x, y: bodyTop, width: leftW, height: contextH }
    : null;

  const actorZoneTop = contextBox
    ? contextBox.y + contextBox.height + Math.round(30 * unit)
    : bodyTop + Math.round(20 * unit);
  const actorZoneH = bodyTop + bodyH - actorZoneTop;
  let producerBox: PrincipleRect;
  let verifierBox: PrincipleRect | null = null;
  if (props.verifier) {
    const gapA = Math.round(22 * unit);
    const eachH = Math.min(Math.round(150 * unit), Math.max(100 * unit, (actorZoneH - gapA) / 2));
    const stackH = eachH * 2 + gapA;
    const startA = actorZoneTop + Math.max(0, (actorZoneH - stackH) / 2);
    producerBox = { x: main.x, y: startA, width: leftW, height: eachH };
    verifierBox = { x: main.x, y: startA + eachH + gapA, width: leftW, height: eachH };
  } else {
    const pH = Math.min(Math.round(192 * unit), Math.max(124 * unit, actorZoneH * 0.64));
    producerBox = {
      x: main.x,
      y: actorZoneTop + Math.max(0, (actorZoneH - pH) / 2),
      width: leftW,
      height: pH,
    };
  }

  const tokenRows = n <= 5 ? 1 : 2;
  const tokenCols = Math.ceil(n / tokenRows);
  const colGap = Math.round((tokenCols >= 5 ? 34 : 46) * unit);
  const labelHead = Math.round(36 * unit);
  const noteFoot = Math.round(40 * unit);
  const rowGap = tokenRows === 2 ? Math.round(24 * unit) : 0;

  const rawCardW = (streamW - colGap * (tokenCols - 1)) / tokenCols;
  const cardW = Math.min(Math.round(240 * unit), rawCardW);
  const maxCardH = Math.round((tokenRows === 1 ? 160 : 122) * unit);
  const availPerRow = (bodyH - rowGap * (tokenRows - 1)) / tokenRows;
  const cardH = Math.max(78 * unit, Math.min(maxCardH, availPerRow - labelHead - noteFoot));
  const rowBlockH = labelHead + cardH + noteFoot;
  const totalBlockH = tokenRows * rowBlockH + (tokenRows - 1) * rowGap;
  const blockTop = bodyTop + Math.max(0, (bodyH - totalBlockH) / 2);

  const tokenBoxes: PrincipleRect[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / tokenCols);
    const col = i % tokenCols;
    const rowCount = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
    const actualRowW = rowCount * cardW + (rowCount - 1) * colGap;
    const startX = streamX + Math.max(0, (streamW - actualRowW) / 2);
    tokenBoxes.push({
      x: startX + col * (cardW + colGap),
      y: blockTop + row * (rowBlockH + rowGap) + labelHead,
      width: cardW,
      height: cardH,
    });
  }

  const fontSizes: PrincipleFontSizes = {
    titlePx: Math.round(48 * unit),
    primaryPx: Math.round((tokenRows === 1 ? 48 : 42) * unit),
    secondaryPx: Math.round(28 * unit),
    minPx: Math.round(24 * unit),
  };

  return {
    grid,
    header: grid.header,
    contextBox,
    producerBox,
    verifierBox,
    streamBox,
    tokenBoxes,
    tokenRows,
    tokenCols,
    footerBox,
    fontSizes,
  };
}

/** 返回 `principle_formula_stage` 的规范节拍步数：标题 1 + 可选 lhs + N 个公式项 + 可选 result。 */
export function formulaStageStepCount(
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
): number {
  return 1 + (props.lhs ? 1 : 0) + props.terms.length + (props.result ? 1 : 0);
}

function estimateMathTextEm(text: string): number {
  const runs = parseMathRuns(text);
  let em = 0;
  const charEm = (s: string) => {
    let w = 0;
    for (const ch of s) {
      const code = ch.codePointAt(0) ?? 0;
      if (code >= 0x2e80) w += 1.02;
      else if (ch === ' ') w += 0.32;
      else w += 0.6;
    }
    return w;
  };
  for (const run of runs) {
    if (run.kind === 'text') em += charEm(run.value);
    else em += Math.max(charEm(run.sup ?? ''), charEm(run.sub ?? '')) * 0.64;
  }
  return Math.max(0.8, em);
}

/**
 * 计算 `principle_formula_stage` 横竖屏下公式主体、引线注释卡与结论栏的包围盒。
 * 1080p 横屏下公式主体字号不小于 64px（超宽多项目自动折行，绝不压扁字号）；
 * 竖屏下纵向铺满 `main` 区，且满足 1080p 主标签 >= 40px、次要说明 >= 28px、最小文字 >= 24px。
 */
export function computeFormulaStageLayout(
  width: number,
  height: number,
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
): FormulaStageLayout {
  const grid = computePrincipleLayout(width, height);
  const { main, portrait, unit } = grid;
  const terms = props.terms;
  const n = Math.max(1, terms.length);
  const hasNotes = terms.some((t) => Boolean(t.note));

  if (portrait) {
    const gapY = Math.round(18 * unit);
    const resultH = props.result ? Math.round(132 * unit) : 0;
    const resultBox: PrincipleRect | null = props.result
      ? {
          x: main.x,
          y: main.y + main.height - resultH,
          width: main.width,
          height: resultH,
        }
      : null;

    const lhsH = props.lhs ? Math.round(112 * unit) : 0;
    const lhsBox: PrincipleRect | null = props.lhs
      ? { x: main.x, y: main.y, width: main.width, height: lhsH }
      : null;

    const listTop = lhsBox ? lhsBox.y + lhsBox.height + gapY : main.y;
    const listBottom = resultBox ? resultBox.y - gapY : main.y + main.height;
    const listH = Math.max(180 * unit, listBottom - listTop);
    const stageBox: PrincipleRect = { x: main.x, y: listTop, width: main.width, height: listH };

    const stagePadX = Math.round(20 * unit);
    const stagePadY = Math.round(18 * unit);
    const innerX = stageBox.x + stagePadX;
    const innerW = stageBox.width - stagePadX * 2;
    const innerH = Math.max(120 * unit, stageBox.height - stagePadY * 2);

    const rowGap = Math.round((n >= 6 ? 12 : 16) * unit);
    const maxRowH = Math.round((n === 1 ? 480 : n === 2 ? 320 : 260) * unit);
    const rowH = Math.min(maxRowH, Math.max(56 * unit, (innerH - rowGap * (n - 1)) / n));
    const totalH = n * rowH + (n - 1) * rowGap;
    const startY = stageBox.y + stagePadY + Math.max(0, (innerH - totalH) / 2);

    const mainFontPx = Math.round(clampNum(rowH * 0.44, 42 * unit, 66 * unit));
    const termBoxes: PrincipleRect[] = [];
    const noteBoxes: (PrincipleRect | null)[] = [];

    for (let i = 0; i < n; i++) {
      const y = startY + i * (rowH + rowGap);
      const hasNote = Boolean(terms[i]?.note);
      if (hasNote) {
        const termW = Math.round(innerW * 0.43);
        const gapX = Math.round(22 * unit);
        const noteW = innerW - termW - gapX;
        termBoxes.push({ x: innerX, y, width: termW, height: rowH });
        noteBoxes.push({ x: innerX + termW + gapX, y, width: noteW, height: rowH });
      } else {
        termBoxes.push({ x: innerX, y, width: innerW, height: rowH });
        noteBoxes.push(null);
      }
    }

    // 竖屏 5 项以内说明卡字号不低于 28px@1080p（优先 30–34px），保持短片手机端高可读性。
    const fontSizes: PrincipleFontSizes = {
      titlePx: Math.round(46 * unit),
      primaryPx: mainFontPx,
      secondaryPx: Math.round((n <= 4 ? 34 : n <= 5 ? 30 : 28) * unit),
      minPx: Math.round(24 * unit),
    };

    return {
      grid,
      header: grid.header,
      stageBox,
      mainFontPx,
      lhsBox,
      termBoxes,
      noteBoxes,
      resultBox,
      fontSizes,
    };
  }

  // 横屏 16:9：上方大字号公式舞台（1080p 下 >= 64px），中下排布引线注释卡，底部结果高亮条。
  const resultH = props.result ? Math.round(104 * unit) : 0;
  const resultGap = props.result ? Math.round(22 * unit) : 0;
  const resultBox: PrincipleRect | null = props.result
    ? {
        x: main.x,
        y: main.y + main.height - resultH,
        width: main.width,
        height: resultH,
      }
    : null;

  const availH = (resultBox ? resultBox.y - resultGap : main.y + main.height) - main.y;
  const noteH = hasNotes ? Math.round(146 * unit) : 0;
  const leaderH = hasNotes ? Math.round(58 * unit) : 0;
  const stageH = hasNotes
    ? Math.max(180 * unit, availH - noteH - leaderH)
    : Math.max(240 * unit, availH);
  const stageBox: PrincipleRect = { x: main.x, y: main.y, width: main.width, height: stageH };

  // 公式主体字号基准：1080p 下 72px，多项目或较长文本保持 >= 64px 并按需折为两行。
  const minFont = Math.round(64 * unit);
  let mainFontPx = Math.round((n <= 4 ? 74 : 68) * unit);
  const padX = Math.round(32 * unit);
  const innerW = stageBox.width - padX * 2;
  const chipPadX = Math.round(26 * unit);
  const chipGap = Math.round(18 * unit);

  const lhsEm = props.lhs ? estimateMathTextEm(props.lhs) : 0;
  const termEms = terms.map((t) => estimateMathTextEm(t.text));
  const computeWidths = (fs: number) => {
    const lhsW = props.lhs ? Math.max(fs * 1.4, lhsEm * fs + chipPadX * 0.8) : 0;
    const tWs = termEms.map((em) => Math.max(fs * 1.5, em * fs + chipPadX * 2));
    return { lhsW, tWs };
  };

  // 先尝试单行放得下，若单行超出且缩到 64px 仍放不下，则自动拆两行以保住 >= 64px 大字号。
  let { lhsW, tWs } = computeWidths(mainFontPx);
  const totalSingleW =
    (lhsW > 0 ? lhsW + chipGap : 0) +
    tWs.reduce((sum, w) => sum + w, 0) +
    Math.max(0, n - 1) * chipGap;
  if (totalSingleW > innerW) {
    const scaled = Math.floor(mainFontPx * (innerW / totalSingleW));
    if (scaled >= minFont) {
      mainFontPx = scaled;
      ({ lhsW, tWs } = computeWidths(mainFontPx));
    } else {
      mainFontPx = minFont;
      ({ lhsW, tWs } = computeWidths(mainFontPx));
    }
  }

  // 将所有项（含可选 lhs）按行排布，并居中于 stageBox。
  interface RowEntry {
    readonly isLhs: boolean;
    readonly index: number;
    readonly width: number;
  }
  const entries: RowEntry[] = [];
  if (props.lhs) entries.push({ isLhs: true, index: -1, width: Math.min(lhsW, innerW) });
  tWs.forEach((w, idx) => entries.push({ isLhs: false, index: idx, width: Math.min(w, innerW) }));

  const rows: RowEntry[][] = [];
  let curRow: RowEntry[] = [];
  let curW = 0;
  for (const entry of entries) {
    const addW = curRow.length === 0 ? entry.width : chipGap + entry.width;
    if (curRow.length > 0 && curW + addW > innerW) {
      rows.push(curRow);
      curRow = [entry];
      curW = entry.width;
    } else {
      curRow.push(entry);
      curW += addW;
    }
  }
  if (curRow.length > 0) rows.push(curRow);

  const chipH = Math.min(
    Math.round(mainFontPx * 1.62),
    Math.max(
      Math.round(mainFontPx * 1.25),
      Math.floor(
        (stageBox.height - Math.round(28 * unit) - (rows.length - 1) * Math.round(18 * unit)) /
          rows.length,
      ),
    ),
  );
  const rowGapY = rows.length > 1 ? Math.round(18 * unit) : 0;
  const totalRowsH = rows.length * chipH + (rows.length - 1) * rowGapY;
  const rowsTop = stageBox.y + Math.max(Math.round(12 * unit), (stageBox.height - totalRowsH) / 2);

  let lhsBox: PrincipleRect | null = null;
  const termBoxes: PrincipleRect[] = new Array<PrincipleRect>(n);

  rows.forEach((row, rIdx) => {
    const rawRowW = row.reduce((s, e) => s + e.width, 0) + Math.max(0, row.length - 1) * chipGap;
    const compress = rawRowW > innerW ? innerW / rawRowW : 1;
    const effGap = chipGap * compress;
    const effRowW = rawRowW * compress;
    let cursorX = stageBox.x + (stageBox.width - effRowW) / 2;
    const y = rowsTop + rIdx * (chipH + rowGapY);
    for (const entry of row) {
      const w = entry.width * compress;
      const rect: PrincipleRect = { x: cursorX, y, width: w, height: chipH };
      if (entry.isLhs) lhsBox = rect;
      else termBoxes[entry.index] = rect;
      cursorX += w + effGap;
    }
  });

  // 引线注释卡按有 note 的项均分列宽排在公式舞台正下方，绝不互相重叠。
  const noteBoxes: (PrincipleRect | null)[] = new Array<PrincipleRect | null>(n).fill(null);
  const notedIndices = terms.map((t, i) => (t.note ? i : -1)).filter((i) => i >= 0);
  if (notedIndices.length > 0) {
    const noteTop = stageBox.y + stageBox.height + leaderH;
    const noteGap = Math.round(20 * unit);
    const maxNoteW = Math.round(420 * unit);
    const colW = Math.min(
      maxNoteW,
      (main.width - noteGap * (notedIndices.length - 1)) / notedIndices.length,
    );
    const totalNoteW = notedIndices.length * colW + (notedIndices.length - 1) * noteGap;
    const noteStartX = main.x + (main.width - totalNoteW) / 2;
    notedIndices.forEach((termIdx, posIdx) => {
      noteBoxes[termIdx] = {
        x: noteStartX + posIdx * (colW + noteGap),
        y: noteTop,
        width: colW,
        height: noteH,
      };
    });
  }

  const fontSizes: PrincipleFontSizes = {
    titlePx: Math.round(48 * unit),
    primaryPx: mainFontPx,
    secondaryPx: Math.round(28 * unit),
    minPx: Math.round(24 * unit),
  };

  return {
    grid,
    header: grid.header,
    stageBox,
    mainFontPx,
    lhsBox,
    termBoxes,
    noteBoxes,
    resultBox,
    fontSizes,
  };
}

/**
 * 所有原理模板共用的 Canvas 2D 绘图与节拍工具前置源码。
 * 拼接在每个原理模板源码顶部，遵守纯帧确定性边界（无外部 import、无随机数、无挂钟时间）。
 */
export const PRINCIPLE_SHARED_PRELUDE = `// === Linetest 原理模板共享底座（自动注入，严禁引入挂钟或随机数） ===
const __pClamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const __pMix = (a, b, p) => a + (b - a) * p;
function __pRamp(t, a, b) {
  if (b <= a) return t >= a ? 1 : 0;
  const p = __pClamp((t - a) / (b - a), 0, 1);
  return p * p * (3 - 2 * p);
}
function __pEaseOutCubic(p) {
  const u = 1 - __pClamp(p, 0, 1);
  return 1 - u * u * u;
}
function __pClipDurationSec(ctx) {
  const num = ctx.fps && ctx.fps.numerator > 0 ? ctx.fps.numerator : 30;
  const den = ctx.fps && ctx.fps.denominator > 0 ? ctx.fps.denominator : 1;
  const total = typeof ctx.totalFrames === 'number' && ctx.totalFrames > 0 ? ctx.totalFrames : 180;
  return Math.max(0.5, (total * den) / num);
}
function __pClipTimeSec(ctx) {
  if (typeof ctx.timeSec === 'number' && Number.isFinite(ctx.timeSec)) return Math.max(0, ctx.timeSec);
  return __pClamp(ctx.progress || 0, 0, 1) * __pClipDurationSec(ctx);
}
function __pResolveBeats(beats, stepCount, durationSec) {
  const n = Math.max(1, Math.floor(stepCount));
  const dur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 6);
  const out = [];
  if (Array.isArray(beats) && beats.length > 0) {
    const take = Math.min(beats.length, n);
    for (let i = 0; i < take; i++) {
      const val = Number(beats[i]);
      const prev = i > 0 ? out[i - 1] : 0;
      out.push(Number.isFinite(val) ? Math.max(prev, val) : prev);
    }
    if (out.length < n) {
      const rem = n - out.length;
      const last = out[out.length - 1] || 0;
      const endTarget = Math.max(last + rem * 0.45, dur * 0.86);
      const step = (endTarget - last) / (rem + 1);
      for (let k = 1; k <= rem; k++) out.push(last + step * k);
    }
    return out;
  }
  const start = dur * 0.06;
  const end = dur * 0.84;
  if (n === 1) return [start];
  const span = Math.max(0.2, end - start);
  for (let i = 0; i < n; i++) out.push(start + (span * i) / n);
  return out;
}
function __pBeatProgress(timeSec, beats, index, stepCount, durationSec, fadeSec = 0.42) {
  const resolved = __pResolveBeats(beats, stepCount, durationSec);
  const start = resolved[index];
  if (start === undefined || timeSec < start) return 0;
  const next = resolved[index + 1] !== undefined ? resolved[index + 1] : Math.max(start + fadeSec, durationSec);
  const gap = Math.max(0.14, next - start);
  const span = Math.min(fadeSec, gap * 0.78);
  return __pRamp(timeSec, start, start + span);
}
function __pParseHex(hex, fb) {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  return fb;
}
function __pMixHex(a, b, ratio) {
  const ca = __pParseHex(a, [11, 16, 27]);
  const cb = __pParseHex(b, [248, 250, 252]);
  const p = __pClamp(ratio, 0, 1);
  const ch = (v) => Math.round(__pClamp(v, 0, 255)).toString(16).padStart(2, '0');
  return '#' + ch(ca[0] + (cb[0] - ca[0]) * p) + ch(ca[1] + (cb[1] - ca[1]) * p) + ch(ca[2] + (cb[2] - ca[2]) * p);
}
function __pRgba(hex, alpha) {
  const c = __pParseHex(hex, [56, 189, 248]);
  return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + __pClamp(alpha, 0, 1).toFixed(3) + ')';
}
function __pDeriveTheme(theme) {
  const bg = (theme && theme.background) || '#0b101b';
  const ink = (theme && theme.foreground) || '#f8fafc';
  const accent = (theme && theme.accent) || '#38bdf8';
  const rgb = __pParseHex(bg, [11, 16, 27]);
  const luma = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  const dark = luma < 0.46;
  const positive = dark ? '#4ade80' : '#15803d';
  const negative = dark ? '#fb7185' : '#dc2626';
  const warning = dark ? '#fbbf24' : '#b45309';
  const info = dark ? '#60a5fa' : '#2563eb';
  const fontFamily =
    theme && theme.fontFamily
      ? theme.fontFamily + ', "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
      : '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  return {
    dark,
    bg,
    bgTop: dark ? __pMixHex(bg, accent, 0.08) : __pMixHex(bg, '#ffffff', 0.35),
    bgBottom: dark ? __pMixHex(bg, '#04070d', 0.32) : __pMixHex(bg, ink, 0.03),
    ink,
    muted: __pMixHex(bg, ink, dark ? 0.68 : 0.62),
    subtle: __pMixHex(bg, ink, dark ? 0.44 : 0.46),
    accent,
    accentSoft: __pRgba(accent, dark ? 0.16 : 0.12),
    accentBorder: __pRgba(accent, dark ? 0.82 : 0.74),
    panel: dark ? __pMixHex(bg, '#dbeafe', 0.085) : __pMixHex(bg, '#ffffff', 0.72),
    panelAlt: dark ? __pMixHex(bg, '#dbeafe', 0.14) : __pMixHex(bg, ink, 0.055),
    edge: __pMixHex(bg, ink, dark ? 0.28 : 0.22),
    positive,
    positiveSoft: __pRgba(positive, dark ? 0.17 : 0.11),
    negative,
    negativeSoft: __pRgba(negative, dark ? 0.17 : 0.11),
    warning,
    warningSoft: __pRgba(warning, dark ? 0.18 : 0.12),
    info,
    infoSoft: __pRgba(info, dark ? 0.18 : 0.11),
    fontFamily,
  };
}
const __pSubReserveRatio16x9 = ${SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS['16:9']};
const __pSubReserveRatio9x16 = ${SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS['9:16']};
const __pSubGapAt1080 = ${PRINCIPLE_SUBTITLE_GAP_PX};
const __pStageDipSec = ${PRINCIPLE_STAGE_DIP_SEC};
const __pStageDipOutEndRatio = ${PRINCIPLE_STAGE_DIP_OUT_END_RATIO};
const __pStageDipInStartRatio = ${PRINCIPLE_STAGE_DIP_IN_START_RATIO};
function __pLayout(width, height) {
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const padLeft = width * (portrait ? 0.06 : 0.058);
  const padRight = width * (portrait ? 0.12 : 0.058);
  const padTop = height * (portrait ? 0.06 : 0.055);
  const subRatio = portrait ? __pSubReserveRatio9x16 : __pSubReserveRatio16x9;
  const subtitleGapPx = __pSubGapAt1080 * unit;
  const subtitleReservePx = height * subRatio + subtitleGapPx;
  const subtitleTopPx = Math.max(0, height - height * subRatio);
  const safe = {
    x: padLeft,
    y: padTop,
    width: width - padLeft - padRight,
    height: Math.max(80, height - padTop - subtitleReservePx),
  };
  const headerH = portrait ? height * 0.068 : height * 0.09;
  const headerGap = portrait ? height * 0.018 : height * 0.022;
  const header = { x: safe.x, y: safe.y, width: safe.width, height: headerH };
  const mainY = header.y + header.height + headerGap;
  const main = { x: safe.x, y: mainY, width: safe.width, height: Math.max(40, safe.y + safe.height - mainY) };
  return { width, height, portrait, unit, subtitleTopPx, subtitleGapPx, subtitleReservePx, safe, header, main };
}
function __pParseMath(source) {
  const runs = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      runs.push({ kind: 'text', value: buf });
      buf = '';
    }
  };
  const readGroup = (src, pos) => {
    if (pos >= src.length) return ['', pos];
    if (src[pos] === '{') {
      let depth = 1;
      let i = pos + 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      if (depth === 0) return [src.slice(pos + 1, i - 1), i];
      return [src.slice(pos + 1), src.length];
    }
    const ch = Array.from(src.slice(pos))[0] || '';
    return [ch, pos + ch.length];
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if ((ch === '^' || ch === '_') && i + 1 < source.length) {
      flush();
      let sup;
      let sub;
      while (i < source.length && (source[i] === '^' || source[i] === '_')) {
        const marker = source[i];
        const pair = readGroup(source, i + 1);
        if (marker === '^') sup = sup ? sup + pair[0] : pair[0];
        else sub = sub ? sub + pair[0] : pair[0];
        i = pair[1];
      }
      runs.push({ kind: 'script', sup, sub });
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return runs;
}
function __pScriptKerningTrim(g, prevText, baseSize, weight, family) {
  if (!prevText || /\\s$/.test(prevText)) return 0;
  g.font = weight + ' ' + Math.round(baseSize) + 'px ' + family;
  const m = g.measureText(prevText);
  if (typeof m.actualBoundingBoxRight === 'number' && Number.isFinite(m.actualBoundingBoxRight) && m.actualBoundingBoxRight > 0) {
    const trailing = m.width - m.actualBoundingBoxRight;
    if (trailing > baseSize * 0.02) {
      return Math.min(m.width * 0.42, Math.max(0, trailing - baseSize * 0.025));
    }
  }
  return baseSize * 0.04;
}
function __pMeasureMath(g, runs, baseSize, weight, family) {
  const scriptSize = Math.max(12, Math.round(baseSize * 0.56));
  let total = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.kind === 'text') {
      g.font = weight + ' ' + Math.round(baseSize) + 'px ' + family;
      total += g.measureText(run.value).width;
    } else {
      const prev = i > 0 ? runs[i - 1] : null;
      if (prev && prev.kind === 'text') {
        total -= __pScriptKerningTrim(g, prev.value, baseSize, weight, family);
      }
      g.font = weight + ' ' + scriptSize + 'px ' + family;
      const wSup = run.sup ? g.measureText(run.sup).width : 0;
      const wSub = run.sub ? g.measureText(run.sub).width : 0;
      total += Math.max(wSup, wSub) + baseSize * 0.015;
    }
  }
  return Math.max(0, total);
}
function __pDrawMath(g, str, cx, cy, baseSize, maxWidth, color, weight, family, align) {
  const runs = __pParseMath(String(str));
  let fs = baseSize;
  const rawW = __pMeasureMath(g, runs, fs, weight, family);
  if (maxWidth > 0 && rawW > maxWidth && rawW > 0) {
    fs = Math.max(16, Math.floor((fs * maxWidth) / rawW));
  }
  const drawW = __pMeasureMath(g, runs, fs, weight, family);
  const scriptSize = Math.max(12, Math.round(fs * 0.56));
  let x = align === 'left' ? cx : align === 'right' ? cx - drawW : cx - drawW / 2;
  g.fillStyle = color;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.kind === 'text') {
      g.font = weight + ' ' + Math.round(fs) + 'px ' + family;
      g.fillText(run.value, x, cy);
      x += g.measureText(run.value).width;
    } else {
      const prev = i > 0 ? runs[i - 1] : null;
      if (prev && prev.kind === 'text') {
        x -= __pScriptKerningTrim(g, prev.value, fs, weight, family);
      }
      g.font = weight + ' ' + scriptSize + 'px ' + family;
      const wSup = run.sup ? g.measureText(run.sup).width : 0;
      const wSub = run.sub ? g.measureText(run.sub).width : 0;
      if (run.sup) g.fillText(run.sup, x, cy - fs * 0.3);
      if (run.sub) g.fillText(run.sub, x, cy + fs * 0.28);
      x += Math.max(wSup, wSub) + fs * 0.015;
    }
  }
  return drawW;
}
function __pEstimateMathEm(text) {
  const runs = __pParseMath(String(text));
  const charEm = (s) => {
    let w = 0;
    for (const ch of s) {
      const code = ch.codePointAt(0) || 0;
      if (code >= 0x2e80) w += 1.02;
      else if (ch === ' ') w += 0.32;
      else w += 0.6;
    }
    return w;
  };
  let em = 0;
  for (const r of runs) {
    if (r.kind === 'text') em += charEm(r.value);
    else em += Math.max(charEm(r.sup || ''), charEm(r.sub || '')) * 0.58;
  }
  return Math.max(0.8, em);
}
function __pResolveStageAtTime(stages, timeSec, clipDurationSec, dipSec) {
  const count = stages.length;
  const dur = Math.max(0.5, Number.isFinite(clipDurationSec) ? clipDurationSec : 6);
  const t = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  if (count <= 1) {
    const start0 = stages[0] ? Number(stages[0].at) || 0 : 0;
    const local0 = Math.max(0, t - start0);
    const dur0 = Math.max(0.5, dur - start0);
    return {
      activeIndex: 0,
      activeLocalTimeSec: local0,
      activeDurationSec: dur0,
      visibleIndex: 0,
      visibleLocalTimeSec: local0,
      visibleDurationSec: dur0,
      phase: 'steady',
      alpha: 1,
    };
  }
  let activeIndex = 0;
  for (let i = 1; i < count; i++) {
    if (t >= Number(stages[i].at)) activeIndex = i;
  }
  const stageDur = (idx) => {
    const start = Number(stages[idx].at) || 0;
    const end = idx + 1 < count ? Number(stages[idx + 1].at) : Math.max(start + 0.5, dur);
    return Math.max(0.5, end - start);
  };
  const activeStart = Number(stages[activeIndex].at) || 0;
  const activeDurationSec = stageDur(activeIndex);
  const activeLocalTimeSec = Math.max(0, t - activeStart);
  if (activeIndex > 0 && dipSec > 0) {
    const prevIdx = activeIndex - 1;
    const prevStart = Number(stages[prevIdx].at) || 0;
    const prevDur = Math.max(0.05, activeStart - prevStart);
    const dipDur = Math.min(dipSec, Math.max(0.05, Math.min(prevDur, activeDurationSec) * 0.5));
    const elapsed = t - activeStart;
    if (elapsed >= 0 && elapsed < dipDur) {
      const fadeOutEnd = dipDur * __pStageDipOutEndRatio;
      const fadeInStart = dipDur * __pStageDipInStartRatio;
      if (elapsed < fadeOutEnd) {
        const outAlpha = 1 - __pRamp(elapsed, 0, fadeOutEnd);
        if (outAlpha > 0.001) {
          return {
            activeIndex,
            activeLocalTimeSec,
            activeDurationSec,
            visibleIndex: prevIdx,
            visibleLocalTimeSec: Math.max(0, activeStart - prevStart),
            visibleDurationSec: stageDur(prevIdx),
            phase: 'fade_out',
            alpha: outAlpha,
          };
        }
        return {
          activeIndex,
          activeLocalTimeSec,
          activeDurationSec,
          visibleIndex: null,
          visibleLocalTimeSec: 0,
          visibleDurationSec: 0.5,
          phase: 'dip_floor',
          alpha: 0,
        };
      }
      if (elapsed <= fadeInStart) {
        return {
          activeIndex,
          activeLocalTimeSec,
          activeDurationSec,
          visibleIndex: null,
          visibleLocalTimeSec: 0,
          visibleDurationSec: 0.5,
          phase: 'dip_floor',
          alpha: 0,
        };
      }
      const inAlpha = __pRamp(elapsed, fadeInStart, dipDur);
      if (inAlpha <= 0.001) {
        return {
          activeIndex,
          activeLocalTimeSec,
          activeDurationSec,
          visibleIndex: null,
          visibleLocalTimeSec: 0,
          visibleDurationSec: 0.5,
          phase: 'dip_floor',
          alpha: 0,
        };
      }
      return {
        activeIndex,
        activeLocalTimeSec,
        activeDurationSec,
        visibleIndex: activeIndex,
        visibleLocalTimeSec: activeLocalTimeSec,
        visibleDurationSec: activeDurationSec,
        phase: 'fade_in',
        alpha: inAlpha,
      };
    }
  }
  return {
    activeIndex,
    activeLocalTimeSec,
    activeDurationSec,
    visibleIndex: activeIndex,
    visibleLocalTimeSec: activeLocalTimeSec,
    visibleDurationSec: activeDurationSec,
    phase: 'steady',
    alpha: 1,
  };
}
let __pStageBuf = null;
let __pSkipStageBackground = false;
function __pCreateAlphaFallbackCtx(base, layerAlpha) {
  const stack = [1];
  let localAlpha = 1;
  base.globalAlpha = layerAlpha;
  return {
    get fillStyle() { return base.fillStyle; },
    set fillStyle(v) { base.fillStyle = v; },
    get strokeStyle() { return base.strokeStyle; },
    set strokeStyle(v) { base.strokeStyle = v; },
    get lineWidth() { return base.lineWidth; },
    set lineWidth(v) { base.lineWidth = v; },
    get lineCap() { return base.lineCap; },
    set lineCap(v) { base.lineCap = v; },
    get lineJoin() { return base.lineJoin; },
    set lineJoin(v) { base.lineJoin = v; },
    get font() { return base.font; },
    set font(v) { base.font = v; },
    get textAlign() { return base.textAlign; },
    set textAlign(v) { base.textAlign = v; },
    get textBaseline() { return base.textBaseline; },
    set textBaseline(v) { base.textBaseline = v; },
    get globalAlpha() { return localAlpha; },
    set globalAlpha(v) {
      localAlpha = __pClamp(Number(v), 0, 1);
      base.globalAlpha = localAlpha * layerAlpha;
    },
    save() {
      stack.push(localAlpha);
      base.save();
    },
    restore() {
      base.restore();
      localAlpha = stack.length > 1 ? stack.pop() : 1;
      base.globalAlpha = localAlpha * layerAlpha;
    },
    beginPath() { base.beginPath(); },
    closePath() { if (base.closePath) base.closePath(); },
    moveTo(x, y) { base.moveTo(x, y); },
    lineTo(x, y) { base.lineTo(x, y); },
    arc(x, y, r, a0, a1) { base.arc(x, y, r, a0, a1); },
    roundRect(x, y, w, h, r) { base.roundRect(x, y, w, h, r); },
    fillRect(x, y, w, h) { base.fillRect(x, y, w, h); },
    clearRect() {},
    fill() { base.fill(); },
    stroke() { base.stroke(); },
    setLineDash(d) { base.setLineDash(d); },
    measureText(s) { return base.measureText(s); },
    fillText(s, x, y, mw) {
      if (mw !== undefined) base.fillText(s, x, y, mw);
      else base.fillText(s, x, y);
    },
    createLinearGradient(x0, y0, x1, y1) { return base.createLinearGradient(x0, y0, x1, y1); },
    createRadialGradient(x0, y0, r0, x1, y1, r1) { return base.createRadialGradient(x0, y0, r0, x1, y1, r1); },
  };
}
function __pRenderWithStages(ctx, renderSingle) {
  const rawStages = ctx && ctx.props && Array.isArray(ctx.props.stages) ? ctx.props.stages : null;
  if (!rawStages || rawStages.length === 0) {
    return renderSingle(ctx);
  }
  const clipDur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);
  const st = __pResolveStageAtTime(rawStages, t, clipDur, __pStageDipSec);
  const fpsNum = ctx.fps && ctx.fps.numerator > 0 ? ctx.fps.numerator : 30;
  const fpsDen = ctx.fps && ctx.fps.denominator > 0 ? ctx.fps.denominator : 1;
  const buildStageCtx = (stageIdx, localTimeSec, stageDurSec, overrideCtx2d, overrideClear) => {
    const localTotalFrames = Math.max(1, Math.round((stageDurSec * fpsNum) / fpsDen));
    const localProgress = __pClamp(localTimeSec / Math.max(0.001, stageDurSec), 0, 1);
    return {
      ctx2d: overrideCtx2d || ctx.ctx2d,
      clear: overrideClear || ctx.clear,
      drawIcon: ctx.drawIcon,
      icons: ctx.icons,
      frameIndex: ctx.frameIndex,
      localFrame: Math.max(0, Math.round((localTimeSec * fpsNum) / fpsDen)),
      totalFrames: localTotalFrames,
      progress: localProgress,
      timeSec: localTimeSec,
      width: ctx.width,
      height: ctx.height,
      fps: ctx.fps,
      theme: ctx.theme,
      props: rawStages[stageIdx].props,
      motion: ctx.motion,
      rand: ctx.rand,
      assets: ctx.assets,
    };
  };
  if (st.phase === 'steady' || (st.visibleIndex !== null && st.alpha >= 0.999)) {
    const idx = st.visibleIndex !== null ? st.visibleIndex : st.activeIndex;
    return renderSingle(buildStageCtx(idx, st.visibleLocalTimeSec, st.visibleDurationSec));
  }
  // Dip 过渡窗口：先在主画布全不透明绘制稳定底板（保持背景不动、绝不闪黑），
  // 任意时刻至多仅绘制一个阶段的前景（前半旧阶段定格淡出、谷底仅留底板、后半新阶段缓动淡入）。
  const pal = __pDeriveTheme(ctx.theme);
  const layout = __pLayout(ctx.width, ctx.height);
  ctx.clear(pal.bg);
  ctx.ctx2d.save();
  __pCreatePen(ctx.ctx2d, pal, layout).background();
  ctx.ctx2d.restore();
  if (st.visibleIndex === null || st.alpha <= 0.001) {
    return;
  }
  const alpha = st.alpha;
  const noopClear = () => {};
  if (typeof OffscreenCanvas === 'function' && typeof ctx.ctx2d.drawImage === 'function') {
    if (!__pStageBuf || __pStageBuf.width !== ctx.width || __pStageBuf.height !== ctx.height) {
      __pStageBuf = new OffscreenCanvas(ctx.width, ctx.height);
    }
    const bg = __pStageBuf.getContext('2d');
    if (bg) {
      bg.setTransform(1, 0, 0, 1, 0, 0);
      bg.clearRect(0, 0, ctx.width, ctx.height);
      bg.save();
      __pSkipStageBackground = true;
      try {
        renderSingle(
          buildStageCtx(st.visibleIndex, st.visibleLocalTimeSec, st.visibleDurationSec, bg, noopClear),
        );
      } finally {
        __pSkipStageBackground = false;
      }
      bg.restore();
      ctx.ctx2d.save();
      ctx.ctx2d.globalAlpha = alpha;
      ctx.ctx2d.drawImage(__pStageBuf, 0, 0);
      ctx.ctx2d.restore();
      return;
    }
  }
  ctx.ctx2d.save();
  const alphaCtx = __pCreateAlphaFallbackCtx(ctx.ctx2d, alpha);
  __pSkipStageBackground = true;
  try {
    renderSingle(
      buildStageCtx(st.visibleIndex, st.visibleLocalTimeSec, st.visibleDurationSec, alphaCtx, noopClear),
    );
  } finally {
    __pSkipStageBackground = false;
  }
  ctx.ctx2d.restore();
}
function __pMeasurePrincipleElements(ctx) {
  const layout = __pLayout(ctx.width, ctx.height);
  // 原理模板底座始终整幅绘制不透明主题底板（含 dip 谷底），上报为 opaqueBackdrop 供排版检查识别对下层的完全遮蔽。
  const backdrop = {
    id: 'principle_backdrop',
    box: { x: 0, y: 0, width: ctx.width, height: ctx.height },
    opaqueBackdrop: true,
  };
  const rawStages = ctx && ctx.props && Array.isArray(ctx.props.stages) ? ctx.props.stages : null;
  if (!rawStages || rawStages.length === 0) {
    return [
      backdrop,
      { id: 'principle_header', box: layout.header },
      { id: 'principle_main', box: layout.main },
    ];
  }
  const clipDur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);
  const st = __pResolveStageAtTime(rawStages, t, clipDur, __pStageDipSec);
  // Dip 过渡谷底（alpha=0）仅剩底板无可见前景；淡出/淡入期仅上报当前唯一可见阶段的内容框。
  if (st.visibleIndex === null || st.alpha <= 0.001) {
    return [backdrop];
  }
  const prefix = 'principle_stage_' + st.visibleIndex;
  return [
    backdrop,
    { id: prefix + '_header', box: layout.header },
    { id: prefix + '_main', box: layout.main },
  ];
}
const __pWrapNoStart = '${PRINCIPLE_WRAP_NO_START_CHARS}';
const __pWrapNoEnd = '${PRINCIPLE_WRAP_NO_END_CHARS}';
function __pWrapTextLines(source, maxWidth, measureWidth) {
  const str = String(source || '');
  if (!str) return [];
  const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 0;
  const eps = 1e-6;
  const isCore = (ch) => /[A-Za-z0-9\\u0391-\\u03c9_]/.test(ch);
  const isSuffix = (ch) => ch === '%' || ch === '‰' || ch === '°' || ch === '℃' || ch === "'";
  const isJoiner = (ch) => '.:/\\\\-+*=^<>~|&−×÷±'.includes(ch);
  const isAsciiOpen = (ch) => ch === '(' || ch === '[' || ch === '{';
  const isAsciiClose = (ch) => ch === ')' || ch === ']' || ch === '}';
  const isSign = (ch) => ch === '+' || ch === '-' || ch === '−' || ch === '±';
  const isNoStart = (tok) => Boolean(tok && tok.kind === 'char' && __pWrapNoStart.includes(tok.text));
  const isNoEnd = (tok) => Boolean(tok && tok.kind === 'char' && __pWrapNoEnd.includes(tok.text));
  const trimSpaces = (toks) => {
    let sIdx = 0;
    let eIdx = toks.length;
    while (sIdx < eIdx && toks[sIdx].kind === 'space') sIdx++;
    while (eIdx > sIdx && toks[eIdx - 1].kind === 'space') eIdx--;
    return toks.slice(sIdx, eIdx);
  };
  const joinToks = (toks) => {
    let out = '';
    for (let i = 0; i < toks.length; i++) out += toks[i].text;
    return out;
  };
  const countNonSpace = (toks) => {
    let cnt = 0;
    for (let i = 0; i < toks.length; i++) if (toks[i].kind !== 'space') cnt++;
    return cnt;
  };
  const tokenize = (paragraph) => {
    const chars = Array.from(paragraph);
    const tokens = [];
    let i = 0;
    while (i < chars.length) {
      const ch = chars[i];
      if (/\\s/.test(ch)) {
        while (i < chars.length && /\\s/.test(chars[i])) i++;
        tokens.push({ kind: 'space', text: ' ' });
        continue;
      }
      const nextCh = chars[i + 1];
      if (isCore(ch) || (isSign(ch) && nextCh !== undefined && /[0-9]/.test(nextCh))) {
        let buf = ch;
        let parenDepth = 0;
        i++;
        while (i < chars.length) {
          const c = chars[i];
          if (isCore(c) || isSuffix(c)) {
            buf += c;
            i++;
            continue;
          }
          if (isAsciiOpen(c)) {
            const after = chars[i + 1];
            if (after !== undefined && (isCore(after) || isAsciiOpen(after) || isAsciiClose(after) || isSign(after))) {
              buf += c;
              parenDepth++;
              i++;
              continue;
            }
            break;
          }
          if (isAsciiClose(c)) {
            if (parenDepth > 0) {
              buf += c;
              parenDepth--;
              i++;
              continue;
            }
            break;
          }
          if (isJoiner(c) || (c === ',' && parenDepth > 0)) {
            const after = chars[i + 1];
            const after2 = chars[i + 2];
            if (
              after !== undefined &&
              (isCore(after) || isAsciiOpen(after) || (isSign(after) && after2 !== undefined && isCore(after2)))
            ) {
              buf += c;
              i++;
              continue;
            }
            break;
          }
          break;
        }
        tokens.push({ kind: 'atom', text: buf });
        continue;
      }
      tokens.push({ kind: 'char', text: ch });
      i++;
    }
    return tokens;
  };
  const hardSplit = (txt) => {
    const cs = Array.from(txt);
    const parts = [];
    let buf = '';
    for (let i = 0; i < cs.length; i++) {
      const ch = cs[i];
      if (buf && measureWidth(buf + ch) > limit + eps) {
        parts.push(buf);
        buf = ch;
      } else {
        buf += ch;
      }
    }
    if (buf) parts.push(buf);
    return parts;
  };
  const lines = [];
  const paragraphs = str.split(/\\r?\\n/);
  for (let pi = 0; pi < paragraphs.length; pi++) {
    const tokens = tokenize(paragraphs[pi]);
    let cur = [];
    let pendingSpace = false;
    const flush = (toks) => {
      const trimmed = trimSpaces(toks);
      if (trimmed.length > 0) lines.push(joinToks(trimmed));
    };
    for (let ti = 0; ti < tokens.length; ti++) {
      const tok = tokens[ti];
      if (tok.kind === 'space') {
        if (cur.length > 0) pendingSpace = true;
        continue;
      }
      if (cur.length === 0) {
        pendingSpace = false;
        if (measureWidth(tok.text) <= limit + eps) {
          cur = [tok];
        } else {
          const parts = hardSplit(tok.text);
          for (let p = 0; p < parts.length - 1; p++) lines.push(parts[p]);
          const last = parts[parts.length - 1];
          cur = last ? [{ kind: 'atom', text: last }] : [];
        }
        continue;
      }
      const candidate = pendingSpace ? cur.concat([{ kind: 'space', text: ' ' }, tok]) : cur.concat([tok]);
      if (measureWidth(joinToks(candidate)) <= limit + eps) {
        cur = candidate;
        pendingSpace = false;
        continue;
      }
      pendingSpace = false;
      const tokWidth = measureWidth(tok.text);
      if (tokWidth > limit + eps) {
        const candCur = trimSpaces(cur);
        const carry = [];
        while (countNonSpace(candCur) > 1 && isNoEnd(candCur[candCur.length - 1])) {
          carry.unshift(candCur.pop());
          while (candCur.length > 0 && candCur[candCur.length - 1].kind === 'space') candCur.pop();
        }
        flush(candCur);
        const parts = hardSplit(joinToks(carry) + tok.text);
        for (let p = 0; p < parts.length - 1; p++) lines.push(parts[p]);
        const last = parts[parts.length - 1];
        cur = last ? [{ kind: 'atom', text: last }] : [];
        continue;
      }
      const candCur = trimSpaces(cur);
      const carry = [];
      let pulledForNoStart = false;
      if (isNoStart(tok)) {
        while (countNonSpace(candCur) > 1) {
          const popped = candCur.pop();
          carry.unshift(popped);
          if (popped.kind !== 'space') {
            pulledForNoStart = true;
            if (!isNoStart(popped)) break;
          }
        }
        while (candCur.length > 0 && candCur[candCur.length - 1].kind === 'space') candCur.pop();
      }
      while (countNonSpace(candCur) > 1 && isNoEnd(candCur[candCur.length - 1])) {
        carry.unshift(candCur.pop());
        while (candCur.length > 0 && candCur[candCur.length - 1].kind === 'space') candCur.pop();
      }
      const nextLineTokens = trimSpaces(carry.concat([tok]));
      const nextLineFits = measureWidth(joinToks(nextLineTokens)) <= limit + eps;
      if (carry.length > 0 && countNonSpace(candCur) >= 1 && nextLineFits) {
        flush(candCur);
        cur = nextLineTokens;
      } else if (isNoStart(tok) && !pulledForNoStart && limit >= tokWidth * 2 - eps) {
        cur = trimSpaces(cur).concat([tok]);
        flush(cur);
        cur = [];
      } else if (isNoStart(tok) && pulledForNoStart && limit >= tokWidth * 2 - eps) {
        cur = trimSpaces(cur).concat([tok]);
        flush(cur);
        cur = [];
      } else {
        flush(cur);
        cur = [tok];
      }
    }
    flush(cur);
  }
  return lines;
}
function __pCreatePen(g, pal, layout) {
  const u = layout.unit;
  function fontStr(size, weight, family) {
    return (weight || 600) + ' ' + Math.max(10, Math.round(size)) + 'px ' + (family || pal.fontFamily);
  }
  function fitSize(str, maxWidth, maxSize, minSize, weight, family) {
    const s = String(str);
    let sz = Math.max(minSize || 12, maxSize);
    const floor = Math.max(10, minSize || 12);
    if (!maxWidth || maxWidth <= 0) return sz;
    g.font = fontStr(sz, weight, family);
    const measured = g.measureText(s).width;
    if (measured <= maxWidth || measured <= 0) return sz;
    sz = Math.max(floor, Math.floor((sz * maxWidth) / measured));
    return sz;
  }
  function text(str, x, y, opts) {
    const o = opts || {};
    const s = String(str);
    const weight = o.weight || 600;
    const family = o.family || pal.fontFamily;
    const size = o.maxWidth ? fitSize(s, o.maxWidth, o.size || 30 * u, o.minSize || 14 * u, weight, family) : o.size || 30 * u;
    g.font = fontStr(size, weight, family);
    g.fillStyle = o.color || pal.ink;
    g.textAlign = o.align || 'left';
    g.textBaseline = o.baseline || 'middle';
    if (o.maxWidth && o.maxWidth > 0) g.fillText(s, x, y, o.maxWidth);
    else g.fillText(s, x, y);
    return size;
  }
  function wrappedText(str, x, y, maxW, maxH, opts) {
    const o = opts || {};
    const s = String(str);
    const weight = o.weight || 500;
    const family = o.family || pal.fontFamily;
    let sz = o.size || 28 * u;
    const minSz = o.minSize || 24 * u;
    const maxLines = o.maxLines || 2;
    const splitLines = (fontSize) => {
      g.font = fontStr(fontSize, weight, family);
      return __pWrapTextLines(s, maxW, (txt) => g.measureText(txt).width);
    };
    let lines = splitLines(sz);
    while (lines.length > maxLines && sz > minSz) {
      sz = Math.max(minSz, sz - 2 * u);
      lines = splitLines(sz);
    }
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      const tailChars = Array.from(lines[maxLines - 1] || '');
      if (tailChars.length > 1) {
        tailChars.pop();
        while (tailChars.length > 1 && (__pWrapNoEnd.includes(tailChars[tailChars.length - 1]) || tailChars[tailChars.length - 1] === ' ')) {
          tailChars.pop();
        }
        lines[maxLines - 1] = tailChars.join('') + '…';
      }
    }
    const lineH = sz * 1.32;
    const totalH = lines.length * lineH;
    const startY = y - totalH / 2 + lineH / 2;
    g.font = fontStr(sz, weight, family);
    g.fillStyle = o.color || pal.muted;
    g.textAlign = o.align || 'center';
    g.textBaseline = 'middle';
    lines.forEach((ln, idx) => g.fillText(ln, x, startY + idx * lineH, maxW));
  }
  function box(x, y, w, h, opts) {
    const o = opts || {};
    const r = o.radius !== undefined ? o.radius : 14 * u;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    if (o.fill) {
      g.fillStyle = o.fill;
      g.fill();
    }
    if (o.stroke) {
      g.lineWidth = o.lineWidth || 2.2 * u;
      g.strokeStyle = o.stroke;
      g.stroke();
    }
  }
  function highlightStroke(x, y, w, h, color, radius, lw) {
    const r = radius !== undefined ? radius : 14 * u;
    const baseLw = lw || 3 * u;
    g.save();
    g.beginPath();
    g.roundRect(x - 4 * u, y - 4 * u, w + 8 * u, h + 8 * u, r + 4 * u);
    g.strokeStyle = __pRgba(color, pal.dark ? 0.32 : 0.24);
    g.lineWidth = baseLw * 2;
    g.stroke();
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.strokeStyle = color;
    g.lineWidth = baseLw;
    g.stroke();
    g.restore();
  }
  function chip(label, x, y, w, h, opts) {
    const o = opts || {};
    box(x, y, w, h, {
      fill: o.fill || pal.panel,
      stroke: o.stroke || pal.edge,
      radius: o.radius !== undefined ? o.radius : 14 * u,
      lineWidth: o.lineWidth || 2.4 * u,
    });
    text(label, x + w / 2, y + h / 2, {
      size: o.fontSize || 34 * u,
      minSize: o.minSize || 16 * u,
      color: o.color || pal.ink,
      align: 'center',
      weight: o.weight || 700,
      maxWidth: w - (o.padX || 22 * u),
    });
  }
  function line(x1, y1, x2, y2, color, lw, dash) {
    g.save();
    if (dash) g.setLineDash(dash);
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokeStyle = color || pal.edge;
    g.lineWidth = lw || 3 * u;
    g.stroke();
    g.restore();
  }
  function dot(x, y, r, color) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = color || pal.accent;
    g.fill();
  }
  function arrow(x1, y1, x2, y2, color, lw, headSize) {
    const c = color || pal.accent;
    const w = lw || 3.6 * u;
    const sz = headSize || 12 * u;
    line(x1, y1, x2, y2, c, w);
    const ang = Math.atan2(y2 - y1, x2 - x1);
    line(x2, y2, x2 - sz * Math.cos(ang - 0.52), y2 - sz * Math.sin(ang - 0.52), c, w);
    line(x2, y2, x2 - sz * Math.cos(ang + 0.52), y2 - sz * Math.sin(ang + 0.52), c, w);
  }
  function background() {
    if (__pSkipStageBackground) return;
    const grad = g.createLinearGradient(0, 0, layout.width, layout.height);
    grad.addColorStop(0, pal.bgTop);
    grad.addColorStop(0.65, pal.bg);
    grad.addColorStop(1, pal.bgBottom);
    g.fillStyle = grad;
    g.fillRect(0, 0, layout.width, layout.height);
    const glow = g.createRadialGradient(
      layout.width * 0.25,
      layout.height * 0.2,
      10 * u,
      layout.width * 0.25,
      layout.height * 0.2,
      Math.max(layout.width, layout.height) * 0.58,
    );
    glow.addColorStop(0, __pRgba(pal.accent, pal.dark ? 0.11 : 0.06));
    glow.addColorStop(1, __pRgba(pal.accent, 0));
    g.fillStyle = glow;
    g.fillRect(0, 0, layout.width, layout.height);
    const step = Math.round(56 * u);
    g.fillStyle = __pRgba(pal.ink, pal.dark ? 0.055 : 0.05);
    for (let x = step; x < layout.width; x += step) {
      for (let y = step; y < layout.height; y += step) {
        g.fillRect(x, y, 2 * u, 2 * u);
      }
    }
  }
  function head(title, statusLabel) {
    const h = layout.header;
    const cy = h.y + h.height / 2;
    const barH = Math.min(h.height * 0.64, 48 * u);
    box(h.x, cy - barH / 2, 8 * u, barH, { fill: pal.accent, radius: 4 * u });
    const statusW = statusLabel ? Math.min(h.width * 0.3, 256 * u) : 0;
    const titleMaxW = h.width - 28 * u - (statusW ? statusW + 20 * u : 0);
    text(title, h.x + 26 * u, cy, {
      size: (layout.portrait ? 46 : 48) * u,
      minSize: 28 * u,
      color: pal.ink,
      align: 'left',
      weight: 800,
      maxWidth: titleMaxW,
    });
    if (statusLabel) {
      const pillH = Math.min(h.height * 0.58, 48 * u);
      chip(statusLabel, h.x + h.width - statusW, cy - pillH / 2, statusW, pillH, {
        fill: pal.accentSoft,
        stroke: pal.accentBorder,
        color: pal.accent,
        fontSize: 24 * u,
        minSize: 24 * u,
        radius: pillH / 2,
        weight: 700,
      });
    }
  }
  return { fontStr, fitSize, text, wrappedText, box, highlightStroke, chip, line, dot, arrow, background, head };
}
`;

const tokenStreamBody = `export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || 'Token 序列流水线');
  const contextText = typeof props.context === 'string' && props.context.trim() ? props.context.trim() : '';
  const producer = String(props.producer || '草稿模型');
  const verifier = typeof props.verifier === 'string' && props.verifier.trim() ? props.verifier.trim() : '';
  const rawTokens = Array.isArray(props.tokens) && props.tokens.length > 0 ? props.tokens.slice(0, 12) : [];
  const tokens = rawTokens.map((item) => ({
    text: String(item && item.text ? item.text : ''),
    state: String(item && item.state ? item.state : 'draft'),
    note: item && typeof item.note === 'string' && item.note.trim() ? item.note.trim() : '',
  }));
  const n = Math.max(1, tokens.length);
  const beats = Array.isArray(props.beats) ? props.beats : undefined;
  const totalSteps = n + (verifier ? 2 : 0);
  const resolved = __pResolveBeats(beats, totalSteps, dur);

  // 第 0..n-1 步为逐个 token 吐出；若有 verifier，第 n 步为验收扫描，第 n+1 步为汇总结论。
  const firstBeat = resolved[0] !== undefined ? resolved[0] : 0.4;
  const ctxEnter = __pRamp(t, 0, Math.max(0.28, Math.min(0.85, firstBeat * 0.85 || 0.45)));
  const tokenProgress = tokens.map((_, i) => __pBeatProgress(t, beats, i, totalSteps, dur, 0.45));
  const emittedCount = tokenProgress.reduce((acc, p) => acc + (p > 0.01 ? 1 : 0), 0);

  const verifyBeat = verifier ? resolved[n] : Infinity;
  const summaryBeat = verifier ? resolved[n + 1] : Infinity;
  const verifySpan = verifier ? Math.max(0.45, Math.min(1.6, (summaryBeat - verifyBeat) * 0.9 || 1.0)) : 1;
  const verifyGlobal = verifier && t >= verifyBeat ? __pRamp(t, verifyBeat, verifyBeat + verifySpan) : 0;
  const summaryEnter = verifier ? __pBeatProgress(t, beats, n + 1, totalSteps, dur, 0.48) : 0;

  const firstRejectedIdx = tokens.findIndex((tk) => tk.state === 'rejected');
  let acceptedCount = 0;
  let resampledCount = 0;
  tokens.forEach((tk, i) => {
    if (tk.state === 'resampled') {
      resampledCount += 1;
    } else if (tk.state === 'accepted' && (firstRejectedIdx < 0 || i < firstRejectedIdx)) {
      acceptedCount += 1;
    }
  });

  const statusTag = !verifier
    ? emittedCount >= n
      ? '草稿完成 · ' + n + ' 格'
      : '逐格生成 ' + emittedCount + '/' + n
    : summaryEnter > 0.2
      ? '验收完成'
      : verifyGlobal > 0
        ? verifier + ' 验收中'
        : emittedCount > 0
          ? producer + ' 起草中'
          : '输入前文';

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();
  pen.head(title, statusTag);

  const main = layout.main;
  const portrait = layout.portrait;

  // 计算横竖屏下所有主要模块包围盒（与 computeTokenStreamLayout 严格一致）。
  let contextBox = null;
  let producerBox;
  let verifierBox = null;
  let streamBox;
  let footerBox;
  let tokenBoxes = [];
  let tokenCols = 1;
  let tokenRows = 1;

  if (portrait) {
    const contextH = contextText ? Math.round(68 * u) : 0;
    if (contextText) contextBox = { x: main.x, y: main.y, width: main.width, height: contextH };
    const actorY = contextBox ? contextBox.y + contextBox.height + Math.round(18 * u) : main.y;
    const actorH = Math.round(128 * u);
    const actorGap = Math.round(18 * u);
    producerBox = verifier
      ? { x: main.x, y: actorY, width: (main.width - actorGap) / 2, height: actorH }
      : { x: main.x, y: actorY, width: main.width, height: actorH };
    if (verifier) {
      verifierBox = {
        x: main.x + producerBox.width + actorGap,
        y: actorY,
        width: (main.width - actorGap) / 2,
        height: actorH,
      };
    }
    const footerH = Math.round(124 * u);
    footerBox = { x: main.x, y: main.y + main.height - footerH, width: main.width, height: footerH };
    const streamTop = actorY + actorH + Math.round(20 * u);
    const streamBottom = footerBox.y - Math.round(20 * u);
    const streamH = Math.max(180 * u, streamBottom - streamTop);
    streamBox = { x: main.x, y: streamTop, width: main.width, height: streamH };
    const padX = Math.round(20 * u);
    const padY = Math.round(16 * u);
    const innerX = streamBox.x + padX;
    const innerW = streamBox.width - padX * 2;
    const innerH = Math.max(120 * u, streamBox.height - padY * 2);
    tokenCols = n <= 4 ? 1 : 2;
    tokenRows = Math.ceil(n / tokenCols);
    const colGap = tokenCols === 2 ? Math.round(28 * u) : 0;
    const rowGap = Math.round((tokenRows >= 5 ? 12 : 18) * u);
    const labelHead = Math.round((tokenRows >= 5 ? 26 : 30) * u);
    const cellW = (innerW - colGap * (tokenCols - 1)) / tokenCols;
    const maxCardH = Math.round((n === 1 ? 320 : tokenCols === 1 ? 240 : 210) * u);
    const availPerRow = (innerH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(44 * u, Math.min(maxCardH, availPerRow - labelHead));
    const totalUsedH = tokenRows * (cardH + labelHead) + (tokenRows - 1) * rowGap;
    const startY = streamBox.y + padY + Math.max(0, (innerH - totalUsedH) / 2) + labelHead;
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / tokenCols);
      const col = i % tokenCols;
      const itemsInRow = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
      const rowW = itemsInRow * cellW + (itemsInRow - 1) * colGap;
      const rowStartX = innerX + (innerW - rowW) / 2;
      tokenBoxes.push({
        x: rowStartX + col * (cellW + colGap),
        y: startY + row * (cardH + labelHead + rowGap),
        width: cellW,
        height: cardH,
      });
    }
  } else {
    const footerH = Math.round(124 * u);
    const footerGap = Math.round(24 * u);
    footerBox = { x: main.x, y: main.y + main.height - footerH, width: main.width, height: footerH };
    const bodyTop = main.y;
    const bodyH = Math.max(200 * u, footerBox.y - footerGap - bodyTop);
    const leftW = Math.round(main.width * 0.225);
    const leftGap = Math.round(main.width * 0.045);
    const streamX = main.x + leftW + leftGap;
    const streamW = main.x + main.width - streamX;
    streamBox = { x: streamX, y: bodyTop, width: streamW, height: bodyH };
    const contextH = contextText ? Math.round(58 * u) : 0;
    if (contextText) contextBox = { x: main.x, y: bodyTop, width: leftW, height: contextH };
    const actorZoneTop = contextBox ? contextBox.y + contextBox.height + Math.round(30 * u) : bodyTop + Math.round(20 * u);
    const actorZoneH = bodyTop + bodyH - actorZoneTop;
    if (verifier) {
      const gapA = Math.round(22 * u);
      const eachH = Math.min(Math.round(150 * u), Math.max(100 * u, (actorZoneH - gapA) / 2));
      const stackH = eachH * 2 + gapA;
      const startA = actorZoneTop + Math.max(0, (actorZoneH - stackH) / 2);
      producerBox = { x: main.x, y: startA, width: leftW, height: eachH };
      verifierBox = { x: main.x, y: startA + eachH + gapA, width: leftW, height: eachH };
    } else {
      const pH = Math.min(Math.round(192 * u), Math.max(124 * u, actorZoneH * 0.64));
      producerBox = { x: main.x, y: actorZoneTop + Math.max(0, (actorZoneH - pH) / 2), width: leftW, height: pH };
    }
    tokenRows = n <= 5 ? 1 : 2;
    tokenCols = Math.ceil(n / tokenRows);
    const colGap = Math.round((tokenCols >= 5 ? 34 : 46) * u);
    const labelHead = Math.round(36 * u);
    const noteFoot = Math.round(40 * u);
    const rowGap = tokenRows === 2 ? Math.round(24 * u) : 0;
    const rawCardW = (streamW - colGap * (tokenCols - 1)) / tokenCols;
    const cardW = Math.min(Math.round(240 * u), rawCardW);
    const maxCardH = Math.round((tokenRows === 1 ? 160 : 122) * u);
    const availPerRow = (bodyH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(78 * u, Math.min(maxCardH, availPerRow - labelHead - noteFoot));
    const rowBlockH = labelHead + cardH + noteFoot;
    const totalBlockH = tokenRows * rowBlockH + (tokenRows - 1) * rowGap;
    const blockTop = bodyTop + Math.max(0, (bodyH - totalBlockH) / 2);
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / tokenCols);
      const col = i % tokenCols;
      const rowCount = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
      const actualRowW = rowCount * cardW + (rowCount - 1) * colGap;
      const startX = streamX + Math.max(0, (streamW - actualRowW) / 2);
      tokenBoxes.push({
        x: startX + col * (cardW + colGap),
        y: blockTop + row * (rowBlockH + rowGap) + labelHead,
        width: cardW,
        height: cardH,
      });
    }
  }

  // 竖屏下为序列主舞台绘制通栏底板，令画面纵向结构紧凑饱满。
  if (portrait) {
    pen.box(streamBox.x, streamBox.y, streamBox.width, streamBox.height, {
      fill: __pRgba(pal.panel, 0.42),
      stroke: __pRgba(pal.edge, 0.55),
      radius: 22 * u,
      lineWidth: 2 * u,
    });
  }

  // 1. 绘制前文输入栏与信号引导线。
  if (contextBox) {
    g.save();
    g.globalAlpha = 0.25 + 0.75 * ctxEnter;
    pen.box(contextBox.x, contextBox.y, contextBox.width, contextBox.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 14 * u,
      lineWidth: 2 * u,
    });
    pen.text('给定前文 · ' + contextText, contextBox.x + 20 * u, contextBox.y + contextBox.height / 2, {
      size: 28 * u,
      minSize: 24 * u,
      color: pal.muted,
      align: 'left',
      weight: 600,
      maxWidth: contextBox.width - 40 * u,
    });
    const midX = producerBox.x + producerBox.width * 0.5;
    const yStart = contextBox.y + contextBox.height;
    const yEnd = producerBox.y - 6 * u;
    if (yEnd > yStart + 6 * u) {
      pen.line(midX, yStart, midX, yEnd, pal.edge, 3.2 * u);
      if (ctxEnter > 0.05 && ctxEnter < 0.99) {
        pen.dot(midX, __pMix(yStart, yEnd, ctxEnter), 6 * u, pal.accent);
      }
    }
    g.restore();
  }

  // 2. 绘制生成者模块（带芯片引脚装饰与进度刻度灯）。
  const drawChipPins = (b, col) => {
    const pinLen = 8 * u;
    const countX = 5;
    for (let i = 0; i < countX; i++) {
      const px = b.x + b.width * (0.18 + (0.64 * i) / (countX - 1));
      pen.line(px, b.y - pinLen, px, b.y, col, 3 * u);
      pen.line(px, b.y + b.height, px, b.y + b.height + pinLen, col, 3 * u);
    }
  };
  const producerActive = emittedCount > 0 && verifyGlobal < 0.1;
  drawChipPins(producerBox, producerActive ? pal.accent : pal.edge);
  pen.box(producerBox.x, producerBox.y, producerBox.width, producerBox.height, {
    fill: pal.panel,
    stroke: producerActive ? pal.accent : pal.edge,
    radius: 18 * u,
    lineWidth: (producerActive ? 3.2 : 2.2) * u,
  });
  pen.box(
    producerBox.x + 12 * u,
    producerBox.y + 12 * u,
    producerBox.width - 24 * u,
    producerBox.height - 24 * u,
    {
      fill: pal.panelAlt,
      stroke: __pRgba(pal.accent, producerActive ? 0.45 : 0.18),
      radius: 11 * u,
      lineWidth: 1.6 * u,
    },
  );
  pen.text(producer, producerBox.x + producerBox.width / 2, producerBox.y + producerBox.height * 0.4, {
    size: (portrait ? 42 : 40) * u,
    minSize: 28 * u,
    color: pal.ink,
    align: 'center',
    weight: 800,
    maxWidth: producerBox.width - 36 * u,
  });
  const barCount = Math.min(n, 8);
  const barGap = 8 * u;
  const barAreaW = Math.min(producerBox.width - 56 * u, barCount * 30 * u);
  const barW = Math.max(8 * u, (barAreaW - barGap * (barCount - 1)) / barCount);
  const barStartX = producerBox.x + (producerBox.width - (barCount * barW + (barCount - 1) * barGap)) / 2;
  const barY = producerBox.y + producerBox.height * 0.72;
  for (let i = 0; i < barCount; i++) {
    const lit = i < Math.ceil((emittedCount / n) * barCount);
    pen.box(barStartX + i * (barW + barGap), barY, barW, 9 * u, {
      fill: lit ? pal.accent : pal.edge,
      radius: 4.5 * u,
    });
  }

  // 3. 若配置了验证者，绘制验证者模块并在验收阶段高亮。
  if (verifierBox) {
    const vActive = verifyGlobal > 0;
    if (vActive) {
      pen.highlightStroke(verifierBox.x, verifierBox.y, verifierBox.width, verifierBox.height, pal.positive, 18 * u, 3 * u);
    }
    pen.box(verifierBox.x, verifierBox.y, verifierBox.width, verifierBox.height, {
      fill: vActive ? pal.positiveSoft : pal.panel,
      stroke: vActive ? pal.positive : pal.edge,
      radius: 18 * u,
      lineWidth: (vActive ? 3.2 : 2) * u,
    });
    pen.text(verifier, verifierBox.x + verifierBox.width / 2, verifierBox.y + verifierBox.height * 0.38, {
      size: (portrait ? 42 : 40) * u,
      minSize: 28 * u,
      color: vActive ? pal.ink : pal.muted,
      align: 'center',
      weight: 800,
      maxWidth: verifierBox.width - 32 * u,
    });
    pen.text(vActive ? '并行验收' : '等待验收', verifierBox.x + verifierBox.width / 2, verifierBox.y + verifierBox.height * 0.73, {
      size: 28 * u,
      minSize: 24 * u,
      color: vActive ? pal.positive : pal.subtle,
      align: 'center',
      weight: 600,
      maxWidth: verifierBox.width - 32 * u,
    });
  }

  // 横屏从生成者指向首个 token 的主输入箭头。
  if (!portrait && tokenBoxes[0]) {
    const first = tokenBoxes[0];
    const ax1 = producerBox.x + producerBox.width + 12 * u;
    const ax2 = first.x - 14 * u;
    const ay = producerBox.y + producerBox.height / 2;
    if (ax2 > ax1 + 12 * u) {
      pen.arrow(ax1, ay, ax2, ay, emittedCount > 0 ? pal.accent : pal.edge, 4 * u, 13 * u);
    }
  }

  // 4. 绘制每个 token 格位、卡片、因果箭头与验收状态徽章。
  const tokenPrimarySz = (portrait ? (tokenCols === 1 ? 52 : tokenRows <= 4 ? 48 : 40) : tokenRows === 1 ? 48 : 42) * u;
  for (let i = 0; i < n; i++) {
    const tk = tokens[i];
    const box = tokenBoxes[i];
    const reveal = tokenProgress[i];

    // 验收阶段按序给每个 token 计算独立扫描进度。
    const stepDelay = verifier ? (i / Math.max(1, n)) * 0.65 : 1;
    const verifyP = verifier && verifyGlobal > 0 ? __pRamp(verifyGlobal, stepDelay, stepDelay + 0.35) : 0;
    const isAfterReject = firstRejectedIdx >= 0 && i > firstRejectedIdx && tk.state !== 'resampled';

    // 槽位顶标签与底座虚框。
    const slotLabel = '第 ' + (i + 1) + ' 格';
    pen.text(slotLabel, box.x + box.width / 2, box.y - (portrait ? (tokenRows >= 5 ? 14 : 16) : 18) * u, {
      size: 24 * u,
      minSize: 24 * u,
      color: reveal > 0 ? pal.muted : pal.subtle,
      align: 'center',
      weight: 600,
    });
    pen.box(box.x, box.y, box.width, box.height, {
      fill: __pRgba(pal.panel, 0.48),
      stroke: __pRgba(pal.edge, 0.55),
      radius: 14 * u,
      lineWidth: 1.8 * u,
    });

    if (reveal > 0) {
      const slide = (1 - __pEaseOutCubic(reveal)) * (portrait ? 16 : 22) * u;
      const drawX = portrait ? box.x : box.x - slide;
      const drawY = portrait ? box.y - slide * 0.6 : box.y;

      // 计算当前视觉语义色（草稿 -> 验收通过 / 拒绝 / 作废 / 补采）。
      let cardFill = pal.accentSoft;
      let cardStroke = pal.accent;
      let textColor = pal.ink;
      let cardAlpha = reveal;
      let badgeSymbol = '';
      let badgeColor = '';

      const applyState = verifier ? verifyP > 0.35 : tk.state !== 'draft';
      if (applyState) {
        if (isAfterReject) {
          cardFill = pal.panel;
          cardStroke = pal.edge;
          textColor = pal.subtle;
          cardAlpha = reveal * (1 - 0.58 * (verifier ? verifyP : 1));
          badgeSymbol = '作废';
          badgeColor = pal.subtle;
        } else if (tk.state === 'accepted') {
          cardFill = pal.positiveSoft;
          cardStroke = pal.positive;
          badgeSymbol = '✓';
          badgeColor = pal.positive;
        } else if (tk.state === 'rejected') {
          cardFill = pal.negativeSoft;
          cardStroke = pal.negative;
          badgeSymbol = '✗';
          badgeColor = pal.negative;
        } else if (tk.state === 'resampled') {
          cardFill = pal.infoSoft;
          cardStroke = pal.info;
          badgeSymbol = '补采';
          badgeColor = pal.info;
        }
      }

      // 可选短注释：含 verifier 时在验收扫到该格后再显示（避免起草期剧透）；无 verifier 时随 token 一起显示。
      const noteAlpha = verifier ? (verifyP > 0.35 ? __pClamp((verifyP - 0.35) / 0.45, 0, 1) * (isAfterReject ? 0.65 : 1) : 0) : cardAlpha;
      const showInlinePortraitNote = portrait && Boolean(tk.note) && box.height >= 136 * u;

      g.save();
      g.globalAlpha = cardAlpha;
      pen.box(drawX, drawY, box.width, box.height, {
        fill: cardFill,
        stroke: cardStroke,
        radius: 16 * u,
        lineWidth: 3 * u,
      });
      pen.text(tk.text, drawX + box.width / 2, drawY + box.height * (showInlinePortraitNote ? 0.42 : 0.5), {
        size: tokenPrimarySz,
        minSize: 24 * u,
        color: textColor,
        align: 'center',
        weight: 800,
        maxWidth: box.width - 32 * u,
      });

      // 被拒绝之后的后续草稿加斜划删除线。
      if (applyState && isAfterReject) {
        pen.line(
          drawX + box.width * 0.16,
          drawY + box.height * 0.78,
          drawX + box.width * 0.84,
          drawY + box.height * 0.22,
          pal.negative,
          4 * u,
        );
      }

      // 右上角验收徽章（✓ / ✗ / 补采 / 作废）。
      if (badgeSymbol && badgeColor) {
        g.save();
        if (isAfterReject) g.globalAlpha = Math.max(cardAlpha, 0.78);
        const isIcon = badgeSymbol.length === 1;
        const bw = (isIcon ? 38 : 74) * u;
        const bh = 34 * u;
        const bx = drawX + box.width - bw - 8 * u;
        const by = drawY + 8 * u;
        pen.box(bx, by, bw, bh, {
          fill: badgeColor,
          radius: bh / 2,
        });
        pen.text(badgeSymbol, bx + bw / 2, by + bh / 2, {
          size: 24 * u,
          minSize: 24 * u,
          color: pal.dark ? '#08111c' : '#ffffff',
          align: 'center',
          weight: 800,
        });
        g.restore();
      }
      g.restore();

      if (showInlinePortraitNote && noteAlpha > 0.01) {
        g.save();
        g.globalAlpha = noteAlpha;
        pen.text(tk.note, drawX + box.width / 2, drawY + box.height * 0.78, {
          size: 28 * u,
          minSize: 24 * u,
          color: applyState && tk.state === 'rejected' ? pal.negative : pal.muted,
          align: 'center',
          weight: 600,
          maxWidth: box.width - 28 * u,
        });
        g.restore();
      }

      if (tk.note && !portrait && noteAlpha > 0.01) {
        g.save();
        g.globalAlpha = noteAlpha;
        pen.text(tk.note, box.x + box.width / 2, box.y + box.height + 22 * u, {
          size: 28 * u,
          minSize: 24 * u,
          color: applyState && tk.state === 'rejected' ? pal.negative : pal.muted,
          align: 'center',
          weight: 600,
          maxWidth: box.width + 20 * u,
        });
        g.restore();
      }
    }

    // 因果箭头连接相邻 token。
    if (i < n - 1 && reveal > 0.35) {
      const nextBox = tokenBoxes[i + 1];
      const sameRow = Math.abs(box.y - nextBox.y) < 4;
      const reach = __pClamp((reveal - 0.35) / 0.5, 0, 1);
      const arrowCol = verifyP > 0.35 && isAfterReject ? pal.edge : pal.accent;
      if (sameRow && nextBox.x > box.x + box.width + 10 * u) {
        const x1 = box.x + box.width + 6 * u;
        const x2 = __pMix(x1, nextBox.x - 8 * u, reach);
        const cy = box.y + box.height / 2;
        if (x2 > x1 + 6 * u) pen.arrow(x1, cy, x2, cy, arrowCol, 3.6 * u, 10 * u);
      } else if (portrait && tokenCols === 1 && nextBox.y > box.y + box.height + 26 * u) {
        const cx = box.x + box.width / 2;
        const y1 = box.y + box.height + 4 * u;
        const y2 = __pMix(y1, nextBox.y - 30 * u, reach);
        if (y2 > y1 + 4 * u) pen.arrow(cx, y1, cx, y2, arrowCol, 3.2 * u, 9 * u);
      }
    }
  }

  // 5. 底部单步计时刻度条 / 最终验收汇总栏（严格位于安全区内，绝不触碰字幕区）。
  const showSummary = verifier && summaryEnter > 0.01;
  if (!showSummary || summaryEnter < 0.99) {
    g.save();
    g.globalAlpha = showSummary ? 1 - summaryEnter : 1;
    pen.box(footerBox.x, footerBox.y, footerBox.width, footerBox.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 18 * u,
      lineWidth: 2 * u,
    });
    const labelW = portrait ? 156 * u : 180 * u;
    const rightStatW = portrait ? 176 * u : 220 * u;
    const trackX0 = footerBox.x + labelW;
    const trackX1 = footerBox.x + footerBox.width - rightStatW;
    const baseY = footerBox.y + footerBox.height * 0.58;
    const peakH = footerBox.height * 0.32;
    pen.text('单步计时', footerBox.x + 22 * u, footerBox.y + footerBox.height * 0.5, {
      size: 28 * u,
      minSize: 24 * u,
      color: pal.muted,
      align: 'left',
      weight: 700,
    });
    pen.line(trackX0, baseY, trackX1, baseY, pal.edge, 2.5 * u);
    const segW = (trackX1 - trackX0) / n;
    for (let i = 0; i < n; i++) {
      const p = tokenProgress[i];
      const sx = trackX0 + i * segW;
      if (p > 0) {
        const pts = [
          [sx + segW * 0.06, baseY],
          [sx + segW * 0.24, baseY],
          [sx + segW * 0.34, baseY - peakH],
          [sx + segW * 0.56, baseY - peakH],
          [sx + segW * 0.66, baseY],
          [sx + segW * 0.94, baseY],
        ];
        for (let j = 0; j < pts.length - 1; j++) {
          const q = __pClamp(p * 5 - j, 0, 1);
          if (q > 0) {
            pen.line(
              pts[j][0],
              pts[j][1],
              __pMix(pts[j][0], pts[j + 1][0], q),
              __pMix(pts[j][1], pts[j + 1][1], q),
              pal.warning,
              3.5 * u,
            );
          }
        }
        if (p > 0.2 && p < 0.95) pen.dot(sx + segW * 0.45, baseY - peakH, 6 * u, pal.warning);
      }
      pen.text('t' + (i + 1), sx + segW * 0.48, footerBox.y + footerBox.height * 0.82, {
        size: 24 * u,
        minSize: 24 * u,
        color: p > 0.5 ? pal.warning : pal.subtle,
        align: 'center',
        weight: 600,
        maxWidth: Math.max(24 * u, segW - 4 * u),
      });
    }
    pen.text(emittedCount + ' / ' + n + ' 步', trackX1 + rightStatW * 0.5, footerBox.y + footerBox.height * 0.5, {
      size: 40 * u,
      minSize: 28 * u,
      color: pal.warning,
      align: 'center',
      weight: 800,
      maxWidth: rightStatW - 18 * u,
    });
    g.restore();
  }

  if (showSummary) {
    g.save();
    g.globalAlpha = summaryEnter;
    const summaryText =
      resampledCount > 0
        ? '通过 ' + acceptedCount + ' 个 + 补 ' + resampledCount + ' 个'
        : '通过 ' + acceptedCount + ' 个';
    pen.highlightStroke(footerBox.x, footerBox.y, footerBox.width, footerBox.height, pal.positive, 18 * u, 3 * u);
    pen.box(footerBox.x, footerBox.y, footerBox.width, footerBox.height, {
      fill: pal.positiveSoft,
      stroke: pal.positive,
      radius: 18 * u,
      lineWidth: 2.8 * u,
    });
    const tagW = portrait ? 164 * u : 178 * u;
    const tagH = 50 * u;
    pen.chip('本轮汇总', footerBox.x + 24 * u, footerBox.y + (footerBox.height - tagH) / 2, tagW, tagH, {
      fill: pal.positive,
      stroke: pal.positive,
      color: pal.dark ? '#08111c' : '#ffffff',
      fontSize: 26 * u,
      minSize: 24 * u,
      radius: tagH / 2,
      weight: 800,
    });
    pen.text(summaryText, footerBox.x + tagW + 46 * u, footerBox.y + footerBox.height / 2, {
      size: (portrait ? 42 : 44) * u,
      minSize: 28 * u,
      color: pal.ink,
      align: 'left',
      weight: 800,
      maxWidth: footerBox.width - tagW - 72 * u,
    });
    g.restore();
  }

  g.restore();
}
`;

const formulaStageBody = `export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || '公式推演舞台');
  const lhs = typeof props.lhs === 'string' && props.lhs.trim() ? props.lhs.trim() : '';
  const rawTerms = Array.isArray(props.terms) && props.terms.length > 0 ? props.terms.slice(0, 8) : [];
  const terms = rawTerms.map((item) => ({
    text: String(item && item.text ? item.text : ''),
    note: item && typeof item.note === 'string' && item.note.trim() ? item.note.trim() : '',
    tone: String(item && item.tone ? item.tone : 'accent'),
  }));
  const resultText = typeof props.result === 'string' && props.result.trim() ? props.result.trim() : '';
  const beats = Array.isArray(props.beats) ? props.beats : undefined;

  const n = Math.max(1, terms.length);
  const lhsStepIdx = lhs ? 1 : -1;
  const firstTermStepIdx = lhs ? 2 : 1;
  const resultStepIdx = resultText ? firstTermStepIdx + n : -1;
  const totalSteps = 1 + (lhs ? 1 : 0) + n + (resultText ? 1 : 0);

  const titleP = __pBeatProgress(t, beats, 0, totalSteps, dur, 0.42);
  const lhsP = lhsStepIdx >= 0 ? __pBeatProgress(t, beats, lhsStepIdx, totalSteps, dur, 0.42) : 0;
  const termP = terms.map((_, i) => __pBeatProgress(t, beats, firstTermStepIdx + i, totalSteps, dur, 0.46));
  const resultP = resultStepIdx >= 0 ? __pBeatProgress(t, beats, resultStepIdx, totalSteps, dur, 0.48) : 0;

  const toneColors = (tone) => {
    if (tone === 'positive') return { fg: pal.positive, bg: pal.positiveSoft };
    if (tone === 'negative') return { fg: pal.negative, bg: pal.negativeSoft };
    if (tone === 'neutral') return { fg: pal.muted, bg: pal.panelAlt };
    return { fg: pal.accent, bg: pal.accentSoft };
  };

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();

  // 1. 标题按第 0 步节拍出现。
  if (titleP > 0) {
    g.save();
    g.globalAlpha = titleP;
    const activeCount = termP.reduce((s, p) => s + (p > 0.01 ? 1 : 0), 0);
    const badge = resultP > 0.2 ? '结论' : activeCount > 0 ? '拆解 ' + activeCount + '/' + n : '公式舞台';
    pen.head(title, badge);
    g.restore();
  }

  const main = layout.main;
  const portrait = layout.portrait;
  const hasNotes = terms.some((item) => Boolean(item.note));

  if (portrait) {
    // 竖屏 9:16：纵向铺满 main 区，每个公式项占一行并配引线注释卡，结论栏贴齐安全区底部。
    const gapY = Math.round(18 * u);
    const resultH = resultText ? Math.round(132 * u) : 0;
    const resultBox = resultText
      ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
      : null;
    const lhsH = lhs ? Math.round(112 * u) : 0;
    const lhsBox = lhs ? { x: main.x, y: main.y, width: main.width, height: lhsH } : null;
    const listTop = lhsBox ? lhsBox.y + lhsBox.height + gapY : main.y;
    const listBottom = resultBox ? resultBox.y - gapY : main.y + main.height;
    const listH = Math.max(180 * u, listBottom - listTop);
    const stageBox = { x: main.x, y: listTop, width: main.width, height: listH };

    const stagePadX = Math.round(20 * u);
    const stagePadY = Math.round(18 * u);
    const innerX = stageBox.x + stagePadX;
    const innerW = stageBox.width - stagePadX * 2;
    const innerH = Math.max(120 * u, stageBox.height - stagePadY * 2);

    const rowGap = Math.round((n >= 6 ? 12 : 16) * u);
    const maxRowH = Math.round((n === 1 ? 480 : n === 2 ? 320 : 260) * u);
    const rowH = Math.min(maxRowH, Math.max(56 * u, (innerH - rowGap * (n - 1)) / n));
    const totalH = n * rowH + (n - 1) * rowGap;
    const startY = stageBox.y + stagePadY + Math.max(0, (innerH - totalH) / 2);
    const mainFontPx = Math.round(__pClamp(rowH * 0.44, 42 * u, 66 * u));
    const noteFontPx = Math.round((n <= 4 ? 34 : n <= 5 ? 30 : 28) * u);
    const noteMinFontPx = Math.round((n <= 5 ? 28 : 24) * u);

    // 竖屏公式拆解区底板（与横屏公式舞台视觉语言一致，保证主区视觉饱满）。
    pen.box(stageBox.x, stageBox.y, stageBox.width, stageBox.height, {
      fill: __pRgba(pal.panel, 0.42),
      stroke: __pRgba(pal.edge, 0.55),
      radius: 22 * u,
      lineWidth: 2 * u,
    });
    pen.box(stageBox.x + stageBox.width * 0.16, stageBox.y + 2 * u, stageBox.width * 0.68, 4 * u, {
      fill: pal.accent,
      radius: 2 * u,
    });

    if (lhsBox && lhsP > 0) {
      g.save();
      g.globalAlpha = lhsP;
      pen.box(lhsBox.x, lhsBox.y, lhsBox.width, lhsBox.height, {
        fill: pal.panel,
        stroke: pal.edge,
        radius: 18 * u,
        lineWidth: 2.2 * u,
      });
      __pDrawMath(
        g,
        lhs,
        lhsBox.x + lhsBox.width / 2,
        lhsBox.y + lhsBox.height / 2,
        Math.max(mainFontPx, Math.round(56 * u)),
        lhsBox.width - 44 * u,
        pal.ink,
        800,
        pal.fontFamily,
      );
      g.restore();
    }

    for (let i = 0; i < n; i++) {
      const p = termP[i];
      const item = terms[i];
      const tc = toneColors(item.tone);
      const y = startY + i * (rowH + rowGap);
      if (p <= 0) {
        pen.box(innerX, y, innerW, rowH, {
          fill: __pRgba(pal.panelAlt, 0.28),
          stroke: __pRgba(pal.edge, 0.28),
          radius: 16 * u,
          lineWidth: 1.6 * u,
        });
        continue;
      }
      const lift = (1 - __pEaseOutCubic(p)) * 14 * u;
      g.save();
      g.globalAlpha = p;
      if (item.note) {
        const termW = Math.round(innerW * 0.43);
        const gapX = Math.round(22 * u);
        const noteW = innerW - termW - gapX;
        const tBox = { x: innerX, y: y + lift, width: termW, height: rowH };
        const nBox = { x: innerX + termW + gapX, y: y + lift, width: noteW, height: rowH };
        pen.box(tBox.x, tBox.y, tBox.width, tBox.height, {
          fill: tc.bg,
          stroke: tc.fg,
          radius: 18 * u,
          lineWidth: 3 * u,
        });
        __pDrawMath(
          g,
          item.text,
          tBox.x + tBox.width / 2,
          tBox.y + tBox.height / 2,
          mainFontPx,
          tBox.width - 28 * u,
          item.tone === 'neutral' ? pal.ink : tc.fg,
          800,
          pal.fontFamily,
        );
        const ly = tBox.y + tBox.height / 2;
        pen.line(tBox.x + tBox.width, ly, nBox.x, ly, tc.fg, 3.2 * u);
        pen.dot(tBox.x + tBox.width, ly, 5.5 * u, tc.fg);
        pen.box(nBox.x, nBox.y, nBox.width, nBox.height, {
          fill: pal.panel,
          stroke: pal.edge,
          radius: 16 * u,
          lineWidth: 2 * u,
        });
        pen.box(nBox.x + 16 * u, nBox.y + 3 * u, nBox.width - 32 * u, 4 * u, {
          fill: tc.fg,
          radius: 2 * u,
        });
        pen.wrappedText(item.note, nBox.x + nBox.width / 2, nBox.y + nBox.height * 0.53, nBox.width - 28 * u, nBox.height - 20 * u, {
          size: noteFontPx,
          minSize: noteMinFontPx,
          color: pal.ink,
          weight: 600,
          maxLines: rowH >= 190 * u ? 4 : rowH >= 120 * u ? 3 : 2,
        });
      } else {
        pen.box(innerX, y + lift, innerW, rowH, {
          fill: tc.bg,
          stroke: tc.fg,
          radius: 18 * u,
          lineWidth: 3 * u,
        });
        __pDrawMath(
          g,
          item.text,
          innerX + innerW / 2,
          y + lift + rowH / 2,
          mainFontPx,
          innerW - 44 * u,
          item.tone === 'neutral' ? pal.ink : tc.fg,
          800,
          pal.fontFamily,
        );
      }
      g.restore();
    }

    if (resultBox && resultP > 0) {
      g.save();
      g.globalAlpha = resultP;
      const lift = (1 - __pEaseOutCubic(resultP)) * 18 * u;
      const ry = resultBox.y + lift;
      pen.highlightStroke(resultBox.x, ry, resultBox.width, resultBox.height, pal.accent, 18 * u, 3.2 * u);
      pen.box(resultBox.x, ry, resultBox.width, resultBox.height, {
        fill: pal.accentSoft,
        stroke: pal.accent,
        radius: 18 * u,
        lineWidth: 3 * u,
      });
      const tagW = 128 * u;
      const tagH = 38 * u;
      pen.chip('结论', resultBox.x + (resultBox.width - tagW) / 2, ry + 16 * u, tagW, tagH, {
        fill: pal.accent,
        stroke: pal.accent,
        color: pal.dark ? '#08111c' : '#ffffff',
        fontSize: 24 * u,
        minSize: 24 * u,
        radius: tagH / 2,
        weight: 800,
      });
      __pDrawMath(
        g,
        resultText,
        resultBox.x + resultBox.width / 2,
        ry + resultBox.height * 0.68,
        Math.round(44 * u),
        resultBox.width - 48 * u,
        pal.ink,
        800,
        pal.fontFamily,
      );
      g.restore();
    }
    g.restore();
    return;
  }

  // 横屏 16:9：公式大字号舞台（1080p >= 64px）+ 折线引线注释 + 结论高亮条。
  const resultH = resultText ? Math.round(104 * u) : 0;
  const resultGap = resultText ? Math.round(22 * u) : 0;
  const resultBox = resultText
    ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
    : null;
  const availH = (resultBox ? resultBox.y - resultGap : main.y + main.height) - main.y;
  const noteH = hasNotes ? Math.round(146 * u) : 0;
  const leaderH = hasNotes ? Math.round(58 * u) : 0;
  const stageH = hasNotes ? Math.max(180 * u, availH - noteH - leaderH) : Math.max(240 * u, availH);
  const stageBox = { x: main.x, y: main.y, width: main.width, height: stageH };

  // 公式舞台底板。
  pen.box(stageBox.x, stageBox.y, stageBox.width, stageBox.height, {
    fill: pal.panel,
    stroke: pal.edge,
    radius: 22 * u,
    lineWidth: 2.2 * u,
  });
  pen.box(stageBox.x + stageBox.width * 0.15, stageBox.y + 2 * u, stageBox.width * 0.7, 4 * u, {
    fill: pal.accent,
    radius: 2 * u,
  });

  const minFont = Math.round(64 * u);
  let mainFontPx = Math.round((n <= 4 ? 74 : 68) * u);
  const padX = Math.round(32 * u);
  const innerW = stageBox.width - padX * 2;
  const chipPadX = Math.round(26 * u);
  const chipGap = Math.round(18 * u);
  const lhsEm = lhs ? __pEstimateMathEm(lhs) : 0;
  const termEms = terms.map((item) => __pEstimateMathEm(item.text));
  const computeWidths = (fs) => {
    const lW = lhs ? Math.max(fs * 1.4, lhsEm * fs + chipPadX * 0.8) : 0;
    const tWs = termEms.map((em) => Math.max(fs * 1.5, em * fs + chipPadX * 2));
    return { lW, tWs };
  };
  let sizes = computeWidths(mainFontPx);
  const totalSingleW =
    (sizes.lW > 0 ? sizes.lW + chipGap : 0) +
    sizes.tWs.reduce((sum, w) => sum + w, 0) +
    Math.max(0, n - 1) * chipGap;
  if (totalSingleW > innerW) {
    const scaled = Math.floor((mainFontPx * innerW) / totalSingleW);
    mainFontPx = scaled >= minFont ? scaled : minFont;
    sizes = computeWidths(mainFontPx);
  }

  const entries = [];
  if (lhs) entries.push({ isLhs: true, index: -1, width: Math.min(sizes.lW, innerW) });
  sizes.tWs.forEach((w, idx) => entries.push({ isLhs: false, index: idx, width: Math.min(w, innerW) }));

  const rows = [];
  let curRow = [];
  let curW = 0;
  for (const entry of entries) {
    const addW = curRow.length === 0 ? entry.width : chipGap + entry.width;
    if (curRow.length > 0 && curW + addW > innerW) {
      rows.push(curRow);
      curRow = [entry];
      curW = entry.width;
    } else {
      curRow.push(entry);
      curW += addW;
    }
  }
  if (curRow.length > 0) rows.push(curRow);

  const chipH = Math.min(
    Math.round(mainFontPx * 1.62),
    Math.max(
      Math.round(mainFontPx * 1.25),
      Math.floor((stageBox.height - Math.round(28 * u) - (rows.length - 1) * Math.round(18 * u)) / rows.length),
    ),
  );
  const rowGapY = rows.length > 1 ? Math.round(18 * u) : 0;
  const totalRowsH = rows.length * chipH + (rows.length - 1) * rowGapY;
  const rowsTop = stageBox.y + Math.max(Math.round(12 * u), (stageBox.height - totalRowsH) / 2);

  let lhsBox = null;
  const termBoxes = new Array(n);
  rows.forEach((row, rIdx) => {
    const rawRowW = row.reduce((s, e) => s + e.width, 0) + Math.max(0, row.length - 1) * chipGap;
    const compress = rawRowW > innerW ? innerW / rawRowW : 1;
    const effGap = chipGap * compress;
    const effRowW = rawRowW * compress;
    let cursorX = stageBox.x + (stageBox.width - effRowW) / 2;
    const y = rowsTop + rIdx * (chipH + rowGapY);
    for (const entry of row) {
      const w = entry.width * compress;
      const rect = { x: cursorX, y, width: w, height: chipH };
      if (entry.isLhs) lhsBox = rect;
      else termBoxes[entry.index] = rect;
      cursorX += w + effGap;
    }
  });

  // 2. 绘制等式左边（按第 1 步节拍出现）。
  if (lhsBox && lhsP > 0) {
    g.save();
    g.globalAlpha = lhsP;
    __pDrawMath(
      g,
      lhs,
      lhsBox.x + lhsBox.width / 2,
      lhsBox.y + lhsBox.height / 2,
      mainFontPx,
      lhsBox.width - 12 * u,
      pal.ink,
      800,
      pal.fontFamily,
    );
    g.restore();
  }

  // 计算下方注释卡包围盒。
  const noteBoxes = new Array(n).fill(null);
  const notedIndices = [];
  terms.forEach((item, idx) => {
    if (item.note) notedIndices.push(idx);
  });
  if (notedIndices.length > 0) {
    const noteTop = stageBox.y + stageBox.height + leaderH;
    const noteGap = Math.round(20 * u);
    const maxNoteW = Math.round(420 * u);
    const colW = Math.min(maxNoteW, (main.width - noteGap * (notedIndices.length - 1)) / notedIndices.length);
    const totalNoteW = notedIndices.length * colW + (notedIndices.length - 1) * noteGap;
    const noteStartX = main.x + (main.width - totalNoteW) / 2;
    notedIndices.forEach((termIdx, posIdx) => {
      noteBoxes[termIdx] = {
        x: noteStartX + posIdx * (colW + noteGap),
        y: noteTop,
        width: colW,
        height: noteH,
      };
    });
  }

  // 3. 逐项点亮公式项并画出折线引线与注释卡。
  for (let i = 0; i < n; i++) {
    const p = termP[i];
    const item = terms[i];
    const tBox = termBoxes[i];
    if (!tBox) continue;
    const tc = toneColors(item.tone);
    const isLatest = p > 0 && (i === n - 1 ? resultP < 0.1 : termP[i + 1] < 0.1);

    if (p > 0) {
      g.save();
      g.globalAlpha = p;
      const lift = (1 - __pEaseOutCubic(p)) * 12 * u;
      const drawY = tBox.y + lift;
      if (isLatest) {
        pen.highlightStroke(tBox.x, drawY, tBox.width, tBox.height, tc.fg, 16 * u, 3 * u);
      }
      pen.box(tBox.x, drawY, tBox.width, tBox.height, {
        fill: tc.bg,
        stroke: tc.fg,
        radius: 16 * u,
        lineWidth: (isLatest ? 3.4 : 2.4) * u,
      });
      __pDrawMath(
        g,
        item.text,
        tBox.x + tBox.width / 2,
        drawY + tBox.height / 2,
        mainFontPx,
        tBox.width - 20 * u,
        item.tone === 'neutral' ? pal.ink : tc.fg,
        800,
        pal.fontFamily,
      );

      // 引线与下方注释卡。
      const nBox = noteBoxes[i];
      if (nBox && item.note) {
        const sx = tBox.x + tBox.width / 2;
        const sy = drawY + tBox.height;
        const ex = nBox.x + nBox.width / 2;
        const ey = nBox.y;
        const elbowY = stageBox.y + stageBox.height + leaderH * (0.36 + (i % 2) * 0.24);
        const seg1 = __pClamp(p * 2.2, 0, 1);
        const seg2 = __pClamp((p - 0.35) * 2.2, 0, 1);
        const seg3 = __pClamp((p - 0.58) * 2.4, 0, 1);
        pen.dot(sx, sy, 5.5 * u, tc.fg);
        pen.line(sx, sy, sx, __pMix(sy, elbowY, seg1), tc.fg, 3 * u);
        if (seg2 > 0) pen.line(sx, elbowY, __pMix(sx, ex, seg2), elbowY, tc.fg, 3 * u);
        if (seg3 > 0) {
          pen.line(ex, elbowY, ex, __pMix(elbowY, ey, seg3), tc.fg, 3 * u);
          if (seg3 > 0.85) pen.dot(ex, ey, 5 * u, tc.fg);
        }
        const cardP = __pClamp((p - 0.25) / 0.75, 0, 1);
        if (cardP > 0) {
          g.save();
          g.globalAlpha = cardP;
          pen.box(nBox.x, nBox.y, nBox.width, nBox.height, {
            fill: pal.panel,
            stroke: isLatest ? tc.fg : pal.edge,
            radius: 14 * u,
            lineWidth: (isLatest ? 2.8 : 2) * u,
          });
          pen.box(nBox.x + 16 * u, nBox.y + 3 * u, nBox.width - 32 * u, 4 * u, {
            fill: tc.fg,
            radius: 2 * u,
          });
          pen.wrappedText(item.note, nBox.x + nBox.width / 2, nBox.y + nBox.height * 0.54, nBox.width - 30 * u, nBox.height - 24 * u, {
            size: 28 * u,
            minSize: 24 * u,
            color: pal.ink,
            weight: 600,
            maxLines: 3,
          });
          g.restore();
        }
      }
      g.restore();
    } else {
      // 未揭示前显示极淡的占位槽，让观众预期公式结构。
      pen.box(tBox.x, tBox.y, tBox.width, tBox.height, {
        fill: __pRgba(pal.panelAlt, 0.32),
        stroke: __pRgba(pal.edge, 0.3),
        radius: 16 * u,
        lineWidth: 1.6 * u,
      });
    }
  }

  // 4. 最终结论高亮栏。
  if (resultBox && resultP > 0) {
    g.save();
    g.globalAlpha = resultP;
    const lift = (1 - __pEaseOutCubic(resultP)) * 18 * u;
    const ry = resultBox.y + lift;
    pen.highlightStroke(resultBox.x, ry, resultBox.width, resultBox.height, pal.accent, 18 * u, 3.2 * u);
    pen.box(resultBox.x, ry, resultBox.width, resultBox.height, {
      fill: pal.accentSoft,
      stroke: pal.accent,
      radius: 18 * u,
      lineWidth: 3 * u,
    });
    const tagW = 132 * u;
    pen.chip('结论', resultBox.x + 24 * u, ry + (resultBox.height - 48 * u) / 2, tagW, 48 * u, {
      fill: pal.accent,
      stroke: pal.accent,
      color: pal.dark ? '#08111c' : '#ffffff',
      fontSize: 24 * u,
      minSize: 24 * u,
      radius: 24 * u,
      weight: 800,
    });
    __pDrawMath(
      g,
      resultText,
      resultBox.x + tagW + 44 * u + (resultBox.width - tagW - 68 * u) / 2,
      ry + resultBox.height / 2,
      Math.round(46 * u),
      resultBox.width - tagW - 76 * u,
      pal.ink,
      800,
      pal.fontFamily,
    );
    g.restore();
  }

  g.restore();
}
`;

/** 原理模板默认演示参数（均严格符合对应 Zod Schema，用于左侧元素库一键插入）。 */
export const PRINCIPLE_TEMPLATE_DEFAULTS = {
  principle_token_stream: {
    title: '投机解码：草稿生成与并行验收',
    context: '天气预报：今天多云，',
    producer: '草稿模型',
    verifier: '大模型',
    tokens: [
      { text: '明天', state: 'accepted', note: 'p ≥ q 直接通过' },
      { text: '转', state: 'accepted', note: 'p ≥ q 直接通过' },
      { text: '晴', state: 'rejected', note: '高估被拒' },
      { text: '。', state: 'draft', note: '后续作废' },
      { text: '阴', state: 'resampled', note: '正差额补采' },
    ],
  } satisfies PrincipleTokenStreamProps,
  principle_formula_stage: {
    title: '投机解码的接受概率',
    lhs: 'P_{acc}(x) =',
    terms: [
      { text: 'min(1,', note: '接受概率上限为 100%，不会溢出', tone: 'neutral' },
      { text: 'p(x)', note: '大模型给出的目标分布概率', tone: 'positive' },
      { text: '÷ q(x))', note: '草稿模型的提议分布概率', tone: 'accent' },
    ],
    result: '当 q(x) = 60%, p(x) = 30% 时，P_{acc} = 50%',
  } satisfies PrincipleFormulaStageProps,
  get principle_matrix_grid() {
    return MATRIX_GRID_DEFAULT_PROPS;
  },
  get principle_distribution_compare() {
    return DISTRIBUTION_COMPARE_DEFAULT_PROPS;
  },
  principle_param_sweep: PRINCIPLE_PARAM_SWEEP_DEFAULTS satisfies PrincipleParamSweepProps,
  principle_timeline_bars: PRINCIPLE_TIMELINE_BARS_DEFAULTS satisfies PrincipleTimelineBarsProps,
} as const;

interface PrincipleTemplateBuilderEntry {
  readonly buildCode: () => string;
  readonly getDefaults: () => SceneProps;
}

/**
 * 将单阶段原理模板源码包装为支持通用 `stages`（多状态切换 + 0.3s 先淡出再淡入确定性 dip 过渡）与
 * `measureElements`（仅上报当前可见阶段的真实前景内容框）的完整可执行源码，并在首行写入机器可读版本标记。
 */
function wrapPrincipleTemplateBody(templateId: PrincipleTemplateId, templateBody: string): string {
  const singleStageMarker = 'export function renderFrame(ctx)';
  if (!templateBody.includes(singleStageMarker)) {
    throw new Error('原理模板源码缺少 export function renderFrame(ctx) 入口');
  }
  const header = formatSceneTemplateHeader(templateId);
  const wrappedBody = templateBody.replace(singleStageMarker, 'function __pRenderSingleStage(ctx)');
  return `${header}\n${PRINCIPLE_SHARED_PRELUDE}\n${wrappedBody}\nexport function renderFrame(ctx) {\n  return __pRenderWithStages(ctx, __pRenderSingleStage);\n}\nexport function measureElements(ctx) {\n  return __pMeasurePrincipleElements(ctx);\n}\n`;
}

/** 原理模板源码与默认参数集中表（按需延迟读取，避免子模块互引时顶层求值顺序问题）；新增原理模板须同步在此登记。 */
const PRINCIPLE_TEMPLATE_BUILDERS: Record<PrincipleTemplateId, PrincipleTemplateBuilderEntry> = {
  principle_token_stream: {
    buildCode: () => wrapPrincipleTemplateBody('principle_token_stream', tokenStreamBody),
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_token_stream as unknown as SceneProps,
  },
  principle_formula_stage: {
    buildCode: () => wrapPrincipleTemplateBody('principle_formula_stage', formulaStageBody),
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_formula_stage as unknown as SceneProps,
  },
  principle_matrix_grid: {
    buildCode: () => wrapPrincipleTemplateBody('principle_matrix_grid', MATRIX_GRID_TEMPLATE_BODY),
    getDefaults: () => MATRIX_GRID_DEFAULT_PROPS as unknown as SceneProps,
  },
  principle_distribution_compare: {
    buildCode: () =>
      wrapPrincipleTemplateBody(
        'principle_distribution_compare',
        DISTRIBUTION_COMPARE_TEMPLATE_BODY,
      ),
    getDefaults: () => DISTRIBUTION_COMPARE_DEFAULT_PROPS as unknown as SceneProps,
  },
  principle_param_sweep: {
    buildCode: () => wrapPrincipleTemplateBody('principle_param_sweep', PRINCIPLE_PARAM_SWEEP_BODY),
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_param_sweep as unknown as SceneProps,
  },
  principle_timeline_bars: {
    buildCode: () =>
      wrapPrincipleTemplateBody('principle_timeline_bars', PRINCIPLE_TIMELINE_BARS_BODY),
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_timeline_bars as unknown as SceneProps,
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
    defaultProps: checked.data as unknown as SceneProps,
  };
}
