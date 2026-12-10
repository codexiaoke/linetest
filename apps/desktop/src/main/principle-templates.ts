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
 *      不得进入底部字幕安全区（横屏底部 18%，竖屏底部 20%）；
 *    - 编写 Canvas 2D 模板源码，通过 `PRINCIPLE_SHARED_PRELUDE + '\n' + templateBody` 拼接公共绘图工具集；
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
  SCENE_TEMPLATE_CATALOG,
  validatePrincipleTemplateProps,
  type PrincipleFormulaStageProps,
  type PrincipleParamSweepProps,
  type PrincipleTemplateId,
  type PrincipleTimelineBarsProps,
  type PrincipleTokenStreamProps,
  type VideoToolInput,
} from '@linetest/contracts';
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

type SceneProps = VideoToolInput<'propose_custom_scene'>['props'];

/** 二维矩形包围盒，用于布局计算与安全区单元测试。 */
export interface PrincipleRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 原理模板横竖屏响应式布局网格。 */
export interface PrincipleLayoutGrid {
  readonly width: number;
  readonly height: number;
  readonly portrait: boolean;
  /** 以 1080 短边为 1.0 的比例因子，确保 720p/1080p/4K 相对视觉尺度一致。 */
  readonly unit: number;
  /** 底部字幕安全区高度（横屏 18%，竖屏 20%）。 */
  readonly subtitleReservePx: number;
  /** 全部前景内容必须遵守的安全边界（已扣除四周边距与底部字幕净空）。 */
  readonly safe: PrincipleRect;
  /** 顶部标题区。 */
  readonly header: PrincipleRect;
  /** 标题下方的主内容区。 */
  readonly main: PrincipleRect;
}

/** 由作品 `theme` 派生的完整语义调色板，兼容暗底与亮底成片主题的高对比度要求。 */
export interface PrinciplePalette {
  readonly dark: boolean;
  readonly bg: string;
  readonly bgTop: string;
  readonly bgBottom: string;
  readonly ink: string;
  readonly muted: string;
  readonly subtle: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly accentBorder: string;
  readonly panel: string;
  readonly panelAlt: string;
  readonly edge: string;
  readonly positive: string;
  readonly positiveSoft: string;
  readonly negative: string;
  readonly negativeSoft: string;
  readonly warning: string;
  readonly warningSoft: string;
  readonly info: string;
  readonly infoSoft: string;
  readonly fontFamily: string;
}

/** 简单上下标解析分段结果。 */
export type MathRun =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'script'; readonly sup?: string; readonly sub?: string };

/** `principle_token_stream` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface TokenStreamLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly contextBox: PrincipleRect | null;
  readonly producerBox: PrincipleRect;
  readonly verifierBox: PrincipleRect | null;
  readonly tokenBoxes: readonly PrincipleRect[];
  readonly tokenRows: number;
  readonly tokenCols: number;
  readonly footerBox: PrincipleRect;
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
}

function clampNum(v: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, v));
}

/** 平滑缓动函数（Hermite smoothstep），t<=a 返回 0，t>=b 返回 1。 */
export function principleRamp(t: number, a: number, b: number): number {
  if (b <= a) return t >= a ? 1 : 0;
  const p = clampNum((t - a) / (b - a), 0, 1);
  return p * p * (3 - 2 * p);
}

/**
 * 解析原理模板的每一步揭示时刻（秒，相对片段起点）。
 * - 若 `beats` 为空或未提供：按片段总时长在 `[0.06*dur, 0.84*dur]` 区间内均分 `stepCount` 步；
 * - 若 `beats` 已提供但长度少于 `stepCount`：保留已有时刻，并在剩余有效时长内均分补齐后续步骤。
 */
export function resolvePrincipleBeats(
  beats: readonly number[] | undefined,
  stepCount: number,
  durationSec: number,
): number[] {
  const n = Math.max(1, Math.floor(stepCount));
  const dur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 6);
  const out: number[] = [];
  if (Array.isArray(beats) && beats.length > 0) {
    const take = Math.min(beats.length, n);
    for (let i = 0; i < take; i++) {
      const val = Number(beats[i]);
      const prev = i > 0 ? (out[i - 1] ?? 0) : 0;
      out.push(Number.isFinite(val) ? Math.max(prev, val) : prev);
    }
    if (out.length < n) {
      const rem = n - out.length;
      const last = out[out.length - 1] ?? 0;
      const endTarget = Math.max(last + rem * 0.45, dur * 0.86);
      const step = (endTarget - last) / (rem + 1);
      for (let k = 1; k <= rem; k++) {
        out.push(last + step * k);
      }
    }
    return out;
  }
  const start = dur * 0.06;
  const end = dur * 0.84;
  if (n === 1) return [start];
  const span = Math.max(0.2, end - start);
  for (let i = 0; i < n; i++) {
    out.push(start + (span * i) / n);
  }
  return out;
}

/**
 * 求第 `index` 步在时刻 `timeSec` 的揭示进度（0..1）。
 * 严格满足不变量：`timeSec < beats[index]` 时返回 `0`，`timeSec > beats[index]` 时平滑升至 `1`。
 */
export function principleBeatProgress(
  timeSec: number,
  beats: readonly number[] | undefined,
  index: number,
  stepCount: number,
  durationSec: number,
  fadeSec = 0.42,
): number {
  const resolved = resolvePrincipleBeats(beats, stepCount, durationSec);
  const start = resolved[index];
  if (start === undefined || timeSec < start) return 0;
  const next = resolved[index + 1] ?? Math.max(start + fadeSec, durationSec);
  const gap = Math.max(0.14, next - start);
  const span = Math.min(fadeSec, gap * 0.78);
  return principleRamp(timeSec, start, start + span);
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  if (clean.length === 3) {
    const c0 = clean.charAt(0);
    const c1 = clean.charAt(1);
    const c2 = clean.charAt(2);
    const r = parseInt(c0 + c0, 16);
    const g = parseInt(c1 + c1, 16);
    const b = parseInt(c2 + c2, 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  return fallback;
}

function rgbToHex(r: number, g: number, b: number): string {
  const ch = (n: number) =>
    Math.round(clampNum(n, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

function mixHexColor(a: string, b: string, ratio: number): string {
  const [ar, ag, ab] = parseHexRgb(a, [11, 16, 27]);
  const [br, bg, bb] = parseHexRgb(b, [248, 250, 252]);
  const p = clampNum(ratio, 0, 1);
  return rgbToHex(ar + (br - ar) * p, ag + (bg - ag) * p, ab + (bb - ab) * p);
}

function rgbaColor(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex, [56, 189, 248]);
  return `rgba(${r}, ${g}, ${b}, ${clampNum(alpha, 0, 1).toFixed(3)})`;
}

/** 从作品成片主题派生高对比度语义色板，同时覆盖暗底与亮底主题。 */
export function derivePrincipleTheme(theme: {
  readonly background: string;
  readonly foreground: string;
  readonly accent: string;
  readonly fontFamily?: string;
}): PrinciplePalette {
  const [br, bg, bb] = parseHexRgb(theme.background, [11, 16, 27]);
  const luma = (0.2126 * br + 0.7152 * bg + 0.0722 * bb) / 255;
  const dark = luma < 0.46;
  const positive = dark ? '#4ade80' : '#15803d';
  const negative = dark ? '#fb7185' : '#dc2626';
  const warning = dark ? '#fbbf24' : '#b45309';
  const info = dark ? '#60a5fa' : '#2563eb';
  return {
    dark,
    bg: theme.background,
    bgTop: dark
      ? mixHexColor(theme.background, theme.accent, 0.08)
      : mixHexColor(theme.background, '#ffffff', 0.35),
    bgBottom: dark
      ? mixHexColor(theme.background, '#04070d', 0.32)
      : mixHexColor(theme.background, theme.foreground, 0.03),
    ink: theme.foreground,
    muted: mixHexColor(theme.background, theme.foreground, dark ? 0.68 : 0.62),
    subtle: mixHexColor(theme.background, theme.foreground, dark ? 0.44 : 0.46),
    accent: theme.accent,
    accentSoft: rgbaColor(theme.accent, dark ? 0.16 : 0.12),
    accentBorder: rgbaColor(theme.accent, dark ? 0.82 : 0.74),
    panel: dark
      ? mixHexColor(theme.background, '#dbeafe', 0.085)
      : mixHexColor(theme.background, '#ffffff', 0.72),
    panelAlt: dark
      ? mixHexColor(theme.background, '#dbeafe', 0.14)
      : mixHexColor(theme.background, theme.foreground, 0.055),
    edge: mixHexColor(theme.background, theme.foreground, dark ? 0.28 : 0.22),
    positive,
    positiveSoft: rgbaColor(positive, dark ? 0.17 : 0.11),
    negative,
    negativeSoft: rgbaColor(negative, dark ? 0.17 : 0.11),
    warning,
    warningSoft: rgbaColor(warning, dark ? 0.18 : 0.12),
    info,
    infoSoft: rgbaColor(info, dark ? 0.18 : 0.11),
    fontFamily: theme.fontFamily
      ? `${theme.fontFamily}, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
      : '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  };
}

/** 计算横竖屏响应式安全网格，底部固定为字幕留出 18%（横屏）或 20%（竖屏）净空。 */
export function computePrincipleLayout(width: number, height: number): PrincipleLayoutGrid {
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const padX = width * (portrait ? 0.065 : 0.058);
  const padTop = height * (portrait ? 0.058 : 0.055);
  const subtitleReservePx = height * (portrait ? 0.2 : 0.18);
  const safe: PrincipleRect = {
    x: padX,
    y: padTop,
    width: width - padX * 2,
    height: height - padTop - subtitleReservePx,
  };
  const headerH = portrait ? height * 0.072 : height * 0.092;
  const headerGap = portrait ? height * 0.022 : height * 0.024;
  const header: PrincipleRect = {
    x: safe.x,
    y: safe.y,
    width: safe.width,
    height: headerH,
  };
  const mainY = header.y + header.height + headerGap;
  const main: PrincipleRect = {
    x: safe.x,
    y: mainY,
    width: safe.width,
    height: Math.max(40, safe.y + safe.height - mainY),
  };
  return { width, height, portrait, unit, subtitleReservePx, safe, header, main };
}

/**
 * 解析公式中的简单上下标标记（支持 `x^2`、`x_i`、`α^{k+1}`、`p_{target}` 及同一底数的 `x_i^2`）。
 * 遇到未闭合花括号时按字面文本容错处理，永不抛异常。
 */
export function parseMathRuns(source: string): MathRun[] {
  const runs: MathRun[] = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      runs.push({ kind: 'text', value: buf });
      buf = '';
    }
  };
  const readGroup = (src: string, pos: number): [string, number] => {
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
    const ch = Array.from(src.slice(pos))[0] ?? '';
    return [ch, pos + ch.length];
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if ((ch === '^' || ch === '_') && i + 1 < source.length) {
      flush();
      let sup: string | undefined;
      let sub: string | undefined;
      while (i < source.length && (source[i] === '^' || source[i] === '_')) {
        const marker = source[i];
        const [val, nextPos] = readGroup(source, i + 1);
        if (marker === '^') sup = sup ? sup + val : val;
        else sub = sub ? sub + val : val;
        i = nextPos;
      }
      runs.push({
        kind: 'script',
        ...(sup !== undefined ? { sup } : {}),
        ...(sub !== undefined ? { sub } : {}),
      });
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return runs;
}

/** 返回 `principle_token_stream` 的规范节拍步数：N 个 token +（若含 verifier）验收与汇总 2 步。 */
export function tokenStreamStepCount(
  props: Pick<PrincipleTokenStreamProps, 'tokens' | 'verifier'>,
): number {
  return props.tokens.length + (props.verifier ? 2 : 0);
}

/** 计算 `principle_token_stream` 横竖屏下全部关键元素的包围盒（全部严格位于安全区内）。 */
export function computeTokenStreamLayout(
  width: number,
  height: number,
  props: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>,
): TokenStreamLayout {
  const grid = computePrincipleLayout(width, height);
  const { main, portrait, unit } = grid;
  const n = Math.max(1, props.tokens.length);

  if (portrait) {
    const contextH = props.context ? Math.round(58 * unit) : 0;
    const contextBox: PrincipleRect | null = props.context
      ? { x: main.x, y: main.y, width: main.width, height: contextH }
      : null;

    const actorY = contextBox ? contextBox.y + contextBox.height + Math.round(28 * unit) : main.y;
    const actorH = Math.round(108 * unit);
    const actorGap = Math.round(20 * unit);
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

    const footerH = Math.round(112 * unit);
    const footerBox: PrincipleRect = {
      x: main.x,
      y: main.y + main.height - footerH,
      width: main.width,
      height: footerH,
    };

    const streamTop = actorY + actorH + Math.round(34 * unit);
    const streamBottom = footerBox.y - Math.round(24 * unit);
    const streamH = Math.max(120 * unit, streamBottom - streamTop);

    const tokenCols = n <= 4 ? 1 : 2;
    const tokenRows = Math.ceil(n / tokenCols);
    const colGap = tokenCols === 2 ? Math.round(38 * unit) : 0;
    const rowGap = Math.round((tokenRows >= 5 ? 16 : 26) * unit);
    const labelHead = Math.round((tokenRows >= 5 ? 20 : 26) * unit);
    const cellW = (main.width - colGap * (tokenCols - 1)) / tokenCols;
    const maxCardH = Math.round((tokenCols === 1 ? 136 : 114) * unit);
    const availPerRow = (streamH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(54 * unit, Math.min(maxCardH, availPerRow - labelHead));
    const totalUsedH = tokenRows * (cardH + labelHead) + (tokenRows - 1) * rowGap;
    const startY = streamTop + Math.max(0, (streamH - totalUsedH) / 2) + labelHead;

    const tokenBoxes: PrincipleRect[] = [];
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / tokenCols);
      const col = i % tokenCols;
      const itemsInRow = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
      const rowW = itemsInRow * cellW + (itemsInRow - 1) * colGap;
      const rowStartX = main.x + (main.width - rowW) / 2;
      tokenBoxes.push({
        x: rowStartX + col * (cellW + colGap),
        y: startY + row * (cardH + labelHead + rowGap),
        width: cellW,
        height: cardH,
      });
    }

    return {
      grid,
      header: grid.header,
      contextBox,
      producerBox,
      verifierBox,
      tokenBoxes,
      tokenRows,
      tokenCols,
      footerBox,
    };
  }

  // 横屏 16:9：左侧前文 + 生成者/验证者模块，右侧 1~2 行 token 流水线，底部计时条或验收汇总栏。
  const footerH = Math.round(118 * unit);
  const footerGap = Math.round(28 * unit);
  const footerBox: PrincipleRect = {
    x: main.x,
    y: main.y + main.height - footerH,
    width: main.width,
    height: footerH,
  };
  const bodyTop = main.y;
  const bodyH = Math.max(200 * unit, footerBox.y - footerGap - bodyTop);

  const leftW = Math.round(main.width * 0.215);
  const leftGap = Math.round(main.width * 0.048);
  const streamX = main.x + leftW + leftGap;
  const streamW = main.x + main.width - streamX;

  const contextH = props.context ? Math.round(52 * unit) : 0;
  const contextBox: PrincipleRect | null = props.context
    ? { x: main.x, y: bodyTop, width: leftW, height: contextH }
    : null;

  const actorZoneTop = contextBox
    ? contextBox.y + contextBox.height + Math.round(34 * unit)
    : bodyTop + Math.round(24 * unit);
  const actorZoneH = bodyTop + bodyH - actorZoneTop;
  let producerBox: PrincipleRect;
  let verifierBox: PrincipleRect | null = null;
  if (props.verifier) {
    const gapA = Math.round(24 * unit);
    const eachH = Math.min(Math.round(146 * unit), Math.max(96 * unit, (actorZoneH - gapA) / 2));
    const stackH = eachH * 2 + gapA;
    const startA = actorZoneTop + Math.max(0, (actorZoneH - stackH) / 2);
    producerBox = { x: main.x, y: startA, width: leftW, height: eachH };
    verifierBox = { x: main.x, y: startA + eachH + gapA, width: leftW, height: eachH };
  } else {
    const pH = Math.min(Math.round(188 * unit), Math.max(120 * unit, actorZoneH * 0.64));
    producerBox = {
      x: main.x,
      y: actorZoneTop + Math.max(0, (actorZoneH - pH) / 2),
      width: leftW,
      height: pH,
    };
  }

  const tokenRows = n <= 5 ? 1 : 2;
  const tokenCols = Math.ceil(n / tokenRows);
  const colGap = Math.round((tokenCols >= 5 ? 36 : 48) * unit);
  const labelHead = Math.round(34 * unit);
  const noteFoot = Math.round(34 * unit);
  const rowGap = tokenRows === 2 ? Math.round(28 * unit) : 0;

  const rawCardW = (streamW - colGap * (tokenCols - 1)) / tokenCols;
  const cardW = Math.min(Math.round(240 * unit), rawCardW);
  const maxCardH = Math.round((tokenRows === 1 ? 156 : 114) * unit);
  const availPerRow = (bodyH - rowGap * (tokenRows - 1)) / tokenRows;
  const cardH = Math.max(76 * unit, Math.min(maxCardH, availPerRow - labelHead - noteFoot));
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

  return {
    grid,
    header: grid.header,
    contextBox,
    producerBox,
    verifierBox,
    tokenBoxes,
    tokenRows,
    tokenCols,
    footerBox,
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
 * 1080p 横屏下公式主体字号不小于 64px（超宽多项目自动折行，绝不压扁字号）。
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
    const resultH = props.result ? Math.round(112 * unit) : 0;
    const resultBox: PrincipleRect | null = props.result
      ? {
          x: main.x,
          y: main.y + main.height - resultH,
          width: main.width,
          height: resultH,
        }
      : null;

    const lhsH = props.lhs ? Math.round(108 * unit) : 0;
    const lhsBox: PrincipleRect | null = props.lhs
      ? { x: main.x, y: main.y, width: main.width, height: lhsH }
      : null;

    const listTop = lhsBox ? lhsBox.y + lhsBox.height + gapY : main.y;
    const listBottom = resultBox ? resultBox.y - gapY : main.y + main.height;
    const listH = Math.max(120 * unit, listBottom - listTop);
    const stageBox: PrincipleRect = { x: main.x, y: listTop, width: main.width, height: listH };

    const rowGap = Math.round((n >= 6 ? 12 : 18) * unit);
    const maxRowH = Math.round(168 * unit);
    const rowH = Math.min(maxRowH, Math.max(66 * unit, (listH - rowGap * (n - 1)) / n));
    const totalH = n * rowH + (n - 1) * rowGap;
    const startY = listTop + Math.max(0, (listH - totalH) / 2);

    const mainFontPx = Math.round(clampNum(rowH * 0.42, 42 * unit, 66 * unit));
    const termBoxes: PrincipleRect[] = [];
    const noteBoxes: (PrincipleRect | null)[] = [];

    for (let i = 0; i < n; i++) {
      const y = startY + i * (rowH + rowGap);
      const hasNote = Boolean(terms[i]?.note);
      if (hasNote) {
        const termW = Math.round(main.width * 0.48);
        const gapX = Math.round(28 * unit);
        const noteW = main.width - termW - gapX;
        termBoxes.push({ x: main.x, y, width: termW, height: rowH });
        noteBoxes.push({ x: main.x + termW + gapX, y, width: noteW, height: rowH });
      } else {
        termBoxes.push({ x: main.x, y, width: main.width, height: rowH });
        noteBoxes.push(null);
      }
    }

    return {
      grid,
      header: grid.header,
      stageBox,
      mainFontPx,
      lhsBox,
      termBoxes,
      noteBoxes,
      resultBox,
    };
  }

  // 横屏 16:9：上方大字号公式舞台（1080p 下 >= 64px），中下排布引线注释卡，底部结果高亮条。
  const resultH = props.result ? Math.round(104 * unit) : 0;
  const resultGap = props.result ? Math.round(24 * unit) : 0;
  const resultBox: PrincipleRect | null = props.result
    ? {
        x: main.x,
        y: main.y + main.height - resultH,
        width: main.width,
        height: resultH,
      }
    : null;

  const availH = (resultBox ? resultBox.y - resultGap : main.y + main.height) - main.y;
  const noteH = hasNotes ? Math.round(132 * unit) : 0;
  const leaderH = hasNotes ? Math.round(64 * unit) : 0;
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
    const maxNoteW = Math.round(360 * unit);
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

  return {
    grid,
    header: grid.header,
    stageBox,
    mainFontPx,
    lhsBox,
    termBoxes,
    noteBoxes,
    resultBox,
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
function __pLayout(width, height) {
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const padX = width * (portrait ? 0.065 : 0.058);
  const padTop = height * (portrait ? 0.058 : 0.055);
  const subtitleReservePx = height * (portrait ? 0.2 : 0.18);
  const safe = { x: padX, y: padTop, width: width - padX * 2, height: height - padTop - subtitleReservePx };
  const headerH = portrait ? height * 0.072 : height * 0.092;
  const headerGap = portrait ? height * 0.022 : height * 0.024;
  const header = { x: safe.x, y: safe.y, width: safe.width, height: headerH };
  const mainY = header.y + header.height + headerGap;
  const main = { x: safe.x, y: mainY, width: safe.width, height: Math.max(40, safe.y + safe.height - mainY) };
  return { width, height, portrait, unit, subtitleReservePx, safe, header, main };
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
    let sz = o.size || 24 * u;
    const minSz = o.minSize || 15 * u;
    const maxLines = o.maxLines || 2;
    const splitLines = (fontSize) => {
      g.font = fontStr(fontSize, weight, family);
      const chars = Array.from(s);
      const lines = [];
      let cur = '';
      for (const ch of chars) {
        const test = cur + ch;
        if (g.measureText(test).width > maxW && cur.length > 0) {
          lines.push(cur);
          cur = ch;
        } else {
          cur = test;
        }
      }
      if (cur) lines.push(cur);
      return lines;
    };
    let lines = splitLines(sz);
    while (lines.length > maxLines && sz > minSz) {
      sz = Math.max(minSz, sz - 2 * u);
      lines = splitLines(sz);
    }
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      const tail = lines[maxLines - 1];
      lines[maxLines - 1] = tail.length > 1 ? tail.slice(0, tail.length - 1) + '…' : tail;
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
    const statusW = statusLabel ? Math.min(h.width * 0.28, 240 * u) : 0;
    const titleMaxW = h.width - 28 * u - (statusW ? statusW + 20 * u : 0);
    text(title, h.x + 26 * u, cy, {
      size: (layout.portrait ? 44 : 48) * u,
      minSize: 24 * u,
      color: pal.ink,
      align: 'left',
      weight: 800,
      maxWidth: titleMaxW,
    });
    if (statusLabel) {
      const pillH = Math.min(h.height * 0.56, 44 * u);
      chip(statusLabel, h.x + h.width - statusW, cy - pillH / 2, statusW, pillH, {
        fill: pal.accentSoft,
        stroke: pal.accentBorder,
        color: pal.accent,
        fontSize: 22 * u,
        minSize: 14 * u,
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
  let footerBox;
  let tokenBoxes = [];
  let tokenCols = 1;
  let tokenRows = 1;

  if (portrait) {
    const contextH = contextText ? Math.round(58 * u) : 0;
    if (contextText) contextBox = { x: main.x, y: main.y, width: main.width, height: contextH };
    const actorY = contextBox ? contextBox.y + contextBox.height + Math.round(28 * u) : main.y;
    const actorH = Math.round(108 * u);
    const actorGap = Math.round(20 * u);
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
    const footerH = Math.round(112 * u);
    footerBox = { x: main.x, y: main.y + main.height - footerH, width: main.width, height: footerH };
    const streamTop = actorY + actorH + Math.round(34 * u);
    const streamBottom = footerBox.y - Math.round(24 * u);
    const streamH = Math.max(120 * u, streamBottom - streamTop);
    tokenCols = n <= 4 ? 1 : 2;
    tokenRows = Math.ceil(n / tokenCols);
    const colGap = tokenCols === 2 ? Math.round(38 * u) : 0;
    const rowGap = Math.round((tokenRows >= 5 ? 16 : 26) * u);
    const labelHead = Math.round((tokenRows >= 5 ? 20 : 26) * u);
    const cellW = (main.width - colGap * (tokenCols - 1)) / tokenCols;
    const maxCardH = Math.round((tokenCols === 1 ? 136 : 114) * u);
    const availPerRow = (streamH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(54 * u, Math.min(maxCardH, availPerRow - labelHead));
    const totalUsedH = tokenRows * (cardH + labelHead) + (tokenRows - 1) * rowGap;
    const startY = streamTop + Math.max(0, (streamH - totalUsedH) / 2) + labelHead;
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / tokenCols);
      const col = i % tokenCols;
      const itemsInRow = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
      const rowW = itemsInRow * cellW + (itemsInRow - 1) * colGap;
      const rowStartX = main.x + (main.width - rowW) / 2;
      tokenBoxes.push({
        x: rowStartX + col * (cellW + colGap),
        y: startY + row * (cardH + labelHead + rowGap),
        width: cellW,
        height: cardH,
      });
    }
  } else {
    const footerH = Math.round(118 * u);
    const footerGap = Math.round(28 * u);
    footerBox = { x: main.x, y: main.y + main.height - footerH, width: main.width, height: footerH };
    const bodyTop = main.y;
    const bodyH = Math.max(200 * u, footerBox.y - footerGap - bodyTop);
    const leftW = Math.round(main.width * 0.215);
    const leftGap = Math.round(main.width * 0.048);
    const streamX = main.x + leftW + leftGap;
    const streamW = main.x + main.width - streamX;
    const contextH = contextText ? Math.round(52 * u) : 0;
    if (contextText) contextBox = { x: main.x, y: bodyTop, width: leftW, height: contextH };
    const actorZoneTop = contextBox ? contextBox.y + contextBox.height + Math.round(34 * u) : bodyTop + Math.round(24 * u);
    const actorZoneH = bodyTop + bodyH - actorZoneTop;
    if (verifier) {
      const gapA = Math.round(24 * u);
      const eachH = Math.min(Math.round(146 * u), Math.max(96 * u, (actorZoneH - gapA) / 2));
      const stackH = eachH * 2 + gapA;
      const startA = actorZoneTop + Math.max(0, (actorZoneH - stackH) / 2);
      producerBox = { x: main.x, y: startA, width: leftW, height: eachH };
      verifierBox = { x: main.x, y: startA + eachH + gapA, width: leftW, height: eachH };
    } else {
      const pH = Math.min(Math.round(188 * u), Math.max(120 * u, actorZoneH * 0.64));
      producerBox = { x: main.x, y: actorZoneTop + Math.max(0, (actorZoneH - pH) / 2), width: leftW, height: pH };
    }
    tokenRows = n <= 5 ? 1 : 2;
    tokenCols = Math.ceil(n / tokenRows);
    const colGap = Math.round((tokenCols >= 5 ? 36 : 48) * u);
    const labelHead = Math.round(34 * u);
    const noteFoot = Math.round(34 * u);
    const rowGap = tokenRows === 2 ? Math.round(28 * u) : 0;
    const rawCardW = (streamW - colGap * (tokenCols - 1)) / tokenCols;
    const cardW = Math.min(Math.round(240 * u), rawCardW);
    const maxCardH = Math.round((tokenRows === 1 ? 156 : 114) * u);
    const availPerRow = (bodyH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(76 * u, Math.min(maxCardH, availPerRow - labelHead - noteFoot));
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

  // 1. 绘制前文输入栏与信号引导线。
  if (contextBox) {
    g.save();
    g.globalAlpha = 0.25 + 0.75 * ctxEnter;
    pen.box(contextBox.x, contextBox.y, contextBox.width, contextBox.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 12 * u,
      lineWidth: 2 * u,
    });
    pen.text('给定前文 · ' + contextText, contextBox.x + 18 * u, contextBox.y + contextBox.height / 2, {
      size: 23 * u,
      minSize: 15 * u,
      color: pal.muted,
      align: 'left',
      weight: 600,
      maxWidth: contextBox.width - 36 * u,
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
  pen.text(producer, producerBox.x + producerBox.width / 2, producerBox.y + producerBox.height * 0.42, {
    size: (portrait ? 30 : 34) * u,
    minSize: 18 * u,
    color: pal.ink,
    align: 'center',
    weight: 800,
    maxWidth: producerBox.width - 36 * u,
  });
  const barCount = Math.min(n, 8);
  const barGap = 8 * u;
  const barAreaW = Math.min(producerBox.width - 56 * u, barCount * 28 * u);
  const barW = Math.max(8 * u, (barAreaW - barGap * (barCount - 1)) / barCount);
  const barStartX = producerBox.x + (producerBox.width - (barCount * barW + (barCount - 1) * barGap)) / 2;
  const barY = producerBox.y + producerBox.height * 0.72;
  for (let i = 0; i < barCount; i++) {
    const lit = i < Math.ceil((emittedCount / n) * barCount);
    pen.box(barStartX + i * (barW + barGap), barY, barW, 8 * u, {
      fill: lit ? pal.accent : pal.edge,
      radius: 4 * u,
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
    pen.text(verifier, verifierBox.x + verifierBox.width / 2, verifierBox.y + verifierBox.height * 0.42, {
      size: (portrait ? 30 : 34) * u,
      minSize: 18 * u,
      color: vActive ? pal.ink : pal.muted,
      align: 'center',
      weight: 800,
      maxWidth: verifierBox.width - 32 * u,
    });
    pen.text(vActive ? '并行验收' : '等待验收', verifierBox.x + verifierBox.width / 2, verifierBox.y + verifierBox.height * 0.74, {
      size: 20 * u,
      minSize: 14 * u,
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
    pen.text(slotLabel, box.x + box.width / 2, box.y - (portrait ? 13 : 18) * u, {
      size: (portrait ? 18 : 22) * u,
      minSize: 13 * u,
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

      g.save();
      g.globalAlpha = cardAlpha;
      pen.box(drawX, drawY, box.width, box.height, {
        fill: cardFill,
        stroke: cardStroke,
        radius: 14 * u,
        lineWidth: 3 * u,
      });
      pen.text(tk.text, drawX + box.width / 2, drawY + box.height / 2, {
        size: (portrait ? (tokenCols === 1 ? 42 : 34) : tokenRows === 1 ? 48 : 38) * u,
        minSize: 18 * u,
        color: textColor,
        align: 'center',
        weight: 800,
        maxWidth: box.width - 28 * u,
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
        const bw = (isIcon ? 34 : 58) * u;
        const bh = 30 * u;
        const bx = drawX + box.width - bw - 8 * u;
        const by = drawY + 8 * u;
        pen.box(bx, by, bw, bh, {
          fill: badgeColor,
          radius: bh / 2,
        });
        pen.text(badgeSymbol, bx + bw / 2, by + bh / 2, {
          size: (isIcon ? 20 : 16) * u,
          minSize: 12 * u,
          color: pal.dark ? '#08111c' : '#ffffff',
          align: 'center',
          weight: 800,
        });
        g.restore();
      }
      g.restore();

      // 可选短注释：含 verifier 时在验收扫到该格后再显示（避免起草期剧透）；无 verifier 时随 token 一起显示。
      const noteAlpha = verifier ? (verifyP > 0.35 ? __pClamp((verifyP - 0.35) / 0.45, 0, 1) * (isAfterReject ? 0.65 : 1) : 0) : cardAlpha;
      if (tk.note && !portrait && noteAlpha > 0.01) {
        g.save();
        g.globalAlpha = noteAlpha;
        pen.text(tk.note, box.x + box.width / 2, box.y + box.height + 18 * u, {
          size: 19 * u,
          minSize: 13 * u,
          color: applyState && tk.state === 'rejected' ? pal.negative : pal.muted,
          align: 'center',
          weight: 600,
          maxWidth: box.width + 16 * u,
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
      } else if (portrait && tokenCols === 1 && nextBox.y > box.y + box.height + 14 * u) {
        const cx = box.x + box.width / 2;
        const y1 = box.y + box.height + 4 * u;
        const y2 = __pMix(y1, nextBox.y - 22 * u, reach);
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
      radius: 16 * u,
      lineWidth: 2 * u,
    });
    const labelW = portrait ? 130 * u : 168 * u;
    const rightStatW = portrait ? 148 * u : 210 * u;
    const trackX0 = footerBox.x + labelW;
    const trackX1 = footerBox.x + footerBox.width - rightStatW;
    const baseY = footerBox.y + footerBox.height * 0.62;
    const peakH = footerBox.height * 0.34;
    pen.text('单步计时', footerBox.x + 22 * u, footerBox.y + footerBox.height * 0.5, {
      size: (portrait ? 22 : 25) * u,
      minSize: 15 * u,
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
      pen.text('t' + (i + 1), sx + segW * 0.48, footerBox.y + footerBox.height * 0.84, {
        size: 18 * u,
        minSize: 12 * u,
        color: p > 0.5 ? pal.warning : pal.subtle,
        align: 'center',
        weight: 600,
      });
    }
    pen.text(emittedCount + ' / ' + n + ' 步', trackX1 + rightStatW * 0.5, footerBox.y + footerBox.height * 0.5, {
      size: (portrait ? 30 : 38) * u,
      minSize: 18 * u,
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
    pen.highlightStroke(footerBox.x, footerBox.y, footerBox.width, footerBox.height, pal.positive, 16 * u, 3 * u);
    pen.box(footerBox.x, footerBox.y, footerBox.width, footerBox.height, {
      fill: pal.positiveSoft,
      stroke: pal.positive,
      radius: 16 * u,
      lineWidth: 2.8 * u,
    });
    const tagW = portrait ? 136 * u : 168 * u;
    pen.chip('本轮汇总', footerBox.x + 22 * u, footerBox.y + (footerBox.height - 46 * u) / 2, tagW, 46 * u, {
      fill: pal.positive,
      stroke: pal.positive,
      color: pal.dark ? '#08111c' : '#ffffff',
      fontSize: 22 * u,
      radius: 23 * u,
      weight: 800,
    });
    pen.text(summaryText, footerBox.x + tagW + 46 * u, footerBox.y + footerBox.height / 2, {
      size: (portrait ? 34 : 42) * u,
      minSize: 20 * u,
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

const formulaStageBody = `function __pParseMath(source) {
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
function __pMeasureMath(g, runs, baseSize, weight, family) {
  const scriptSize = Math.max(12, Math.round(baseSize * 0.58));
  let total = 0;
  for (const run of runs) {
    if (run.kind === 'text') {
      g.font = weight + ' ' + Math.round(baseSize) + 'px ' + family;
      total += g.measureText(run.value).width;
    } else {
      g.font = weight + ' ' + scriptSize + 'px ' + family;
      const wSup = run.sup ? g.measureText(run.sup).width : 0;
      const wSub = run.sub ? g.measureText(run.sub).width : 0;
      total += Math.max(wSup, wSub) + baseSize * 0.04;
    }
  }
  return total;
}
function __pDrawMath(g, str, cx, cy, baseSize, maxWidth, color, weight, family) {
  const runs = __pParseMath(String(str));
  let fs = baseSize;
  const rawW = __pMeasureMath(g, runs, fs, weight, family);
  if (maxWidth > 0 && rawW > maxWidth && rawW > 0) {
    fs = Math.max(18, Math.floor((fs * maxWidth) / rawW));
  }
  const drawW = __pMeasureMath(g, runs, fs, weight, family);
  const scriptSize = Math.max(12, Math.round(fs * 0.58));
  let x = cx - drawW / 2;
  g.fillStyle = color;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  for (const run of runs) {
    if (run.kind === 'text') {
      g.font = weight + ' ' + Math.round(fs) + 'px ' + family;
      g.fillText(run.value, x, cy);
      x += g.measureText(run.value).width;
    } else {
      g.font = weight + ' ' + scriptSize + 'px ' + family;
      const wSup = run.sup ? g.measureText(run.sup).width : 0;
      const wSub = run.sub ? g.measureText(run.sub).width : 0;
      if (run.sup) g.fillText(run.sup, x, cy - fs * 0.34);
      if (run.sub) g.fillText(run.sub, x, cy + fs * 0.32);
      x += Math.max(wSup, wSub) + fs * 0.04;
    }
  }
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
    else em += Math.max(charEm(r.sup || ''), charEm(r.sub || '')) * 0.64;
  }
  return Math.max(0.8, em);
}
export function renderFrame(ctx) {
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
    // 竖屏 9:16：纵向堆叠，每个公式项占一行并右侧/下方配引线注释。
    const gapY = Math.round(18 * u);
    const resultH = resultText ? Math.round(112 * u) : 0;
    const resultBox = resultText
      ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
      : null;
    const lhsH = lhs ? Math.round(108 * u) : 0;
    const lhsBox = lhs ? { x: main.x, y: main.y, width: main.width, height: lhsH } : null;
    const listTop = lhsBox ? lhsBox.y + lhsBox.height + gapY : main.y;
    const listBottom = resultBox ? resultBox.y - gapY : main.y + main.height;
    const listH = Math.max(120 * u, listBottom - listTop);
    const rowGap = Math.round((n >= 6 ? 12 : 18) * u);
    const rowH = Math.min(Math.round(168 * u), Math.max(66 * u, (listH - rowGap * (n - 1)) / n));
    const totalH = n * rowH + (n - 1) * rowGap;
    const startY = listTop + Math.max(0, (listH - totalH) / 2);
    const mainFontPx = Math.round(__pClamp(rowH * 0.42, 42 * u, 66 * u));

    if (lhsBox && lhsP > 0) {
      g.save();
      g.globalAlpha = lhsP;
      pen.box(lhsBox.x, lhsBox.y, lhsBox.width, lhsBox.height, {
        fill: pal.panel,
        stroke: pal.edge,
        radius: 16 * u,
        lineWidth: 2.2 * u,
      });
      __pDrawMath(
        g,
        lhs,
        lhsBox.x + lhsBox.width / 2,
        lhsBox.y + lhsBox.height / 2,
        mainFontPx,
        lhsBox.width - 40 * u,
        pal.ink,
        700,
        pal.fontFamily,
      );
      g.restore();
    }

    for (let i = 0; i < n; i++) {
      const p = termP[i];
      if (p <= 0) continue;
      const item = terms[i];
      const tc = toneColors(item.tone);
      const y = startY + i * (rowH + rowGap);
      const lift = (1 - __pEaseOutCubic(p)) * 14 * u;
      g.save();
      g.globalAlpha = p;
      if (item.note) {
        const termW = Math.round(main.width * 0.48);
        const gapX = Math.round(28 * u);
        const noteW = main.width - termW - gapX;
        const tBox = { x: main.x, y: y + lift, width: termW, height: rowH };
        const nBox = { x: main.x + termW + gapX, y: y + lift, width: noteW, height: rowH };
        pen.box(tBox.x, tBox.y, tBox.width, tBox.height, {
          fill: tc.bg,
          stroke: tc.fg,
          radius: 16 * u,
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
        pen.line(tBox.x + tBox.width, ly, nBox.x, ly, tc.fg, 3 * u);
        pen.dot(tBox.x + tBox.width, ly, 5 * u, tc.fg);
        pen.box(nBox.x, nBox.y, nBox.width, nBox.height, {
          fill: pal.panel,
          stroke: pal.edge,
          radius: 14 * u,
          lineWidth: 2 * u,
        });
        pen.wrappedText(item.note, nBox.x + nBox.width / 2, nBox.y + nBox.height / 2, nBox.width - 28 * u, nBox.height - 18 * u, {
          size: 25 * u,
          minSize: 16 * u,
          color: pal.ink,
          weight: 600,
          maxLines: 3,
        });
      } else {
        pen.box(main.x, y + lift, main.width, rowH, {
          fill: tc.bg,
          stroke: tc.fg,
          radius: 16 * u,
          lineWidth: 3 * u,
        });
        __pDrawMath(
          g,
          item.text,
          main.x + main.width / 2,
          y + lift + rowH / 2,
          mainFontPx,
          main.width - 40 * u,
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
      __pDrawMath(
        g,
        resultText,
        resultBox.x + resultBox.width / 2,
        ry + resultBox.height / 2,
        Math.round(44 * u),
        resultBox.width - 44 * u,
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
  const resultGap = resultText ? Math.round(24 * u) : 0;
  const resultBox = resultText
    ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
    : null;
  const availH = (resultBox ? resultBox.y - resultGap : main.y + main.height) - main.y;
  const noteH = hasNotes ? Math.round(132 * u) : 0;
  const leaderH = hasNotes ? Math.round(64 * u) : 0;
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
    const maxNoteW = Math.round(360 * u);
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
            size: 26 * u,
            minSize: 16 * u,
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

/** 原理模板源码与默认参数集中表（按需延迟读取，避免子模块互引时顶层求值顺序问题）；新增原理模板须同步在此登记。 */
const PRINCIPLE_TEMPLATE_BUILDERS: Record<PrincipleTemplateId, PrincipleTemplateBuilderEntry> = {
  principle_token_stream: {
    buildCode: () => `${PRINCIPLE_SHARED_PRELUDE}\n${tokenStreamBody}`,
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_token_stream as unknown as SceneProps,
  },
  principle_formula_stage: {
    buildCode: () => `${PRINCIPLE_SHARED_PRELUDE}\n${formulaStageBody}`,
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_formula_stage as unknown as SceneProps,
  },
  principle_matrix_grid: {
    buildCode: () => `${PRINCIPLE_SHARED_PRELUDE}\n${MATRIX_GRID_TEMPLATE_BODY}`,
    getDefaults: () => MATRIX_GRID_DEFAULT_PROPS as unknown as SceneProps,
  },
  principle_distribution_compare: {
    buildCode: () => `${PRINCIPLE_SHARED_PRELUDE}\n${DISTRIBUTION_COMPARE_TEMPLATE_BODY}`,
    getDefaults: () => DISTRIBUTION_COMPARE_DEFAULT_PROPS as unknown as SceneProps,
  },
  principle_param_sweep: {
    buildCode: () => `${PRINCIPLE_SHARED_PRELUDE}\n${PRINCIPLE_PARAM_SWEEP_BODY}`,
    getDefaults: () => PRINCIPLE_TEMPLATE_DEFAULTS.principle_param_sweep as unknown as SceneProps,
  },
  principle_timeline_bars: {
    buildCode: () => `${PRINCIPLE_SHARED_PRELUDE}\n${PRINCIPLE_TIMELINE_BARS_BODY}`,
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
