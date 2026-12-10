/**
 * Linetest 原理模板库零依赖纯函数基础模块。
 *
 * 独立存放几何类型、安全区网格计算（由 `@linetest/scene-runtime` 真实字幕占用上沿推导）、
 * 多阶段时间选择、主题派生、节拍求值、上下标解析与确定性折行算法，
 * 供 `principle-templates.ts` 与各 `principle-template-*.ts` 子模块共同引用，
 * 彻底消除子模块反向引用注册表引发的 ESM 循环依赖与重复拷贝。
 */

import { PRINCIPLE_STAGE_DIP_SEC, type AspectRatio } from '@linetest/contracts';
import { computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';

/** 模板安全区下沿与 2 行字幕上沿之间的最小视觉呼吸间距（1080p 短边基准像素）。 */
export const PRINCIPLE_SUBTITLE_GAP_PX = 24;

/** dip 过渡中旧阶段淡出结束的比例点（前半段淡出，保留对称纯底板谷底，避免任意帧两阶段叠影）。 */
export const PRINCIPLE_STAGE_DIP_OUT_END_RATIO = 0.44;
/** dip 过渡中新阶段淡入开始的比例点（后半段淡入，与淡出段严格互斥）。 */
export const PRINCIPLE_STAGE_DIP_IN_START_RATIO = 0.56;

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
  /** 2 行字幕在所有样式下最坏情况的占用区上沿 Y 像素（来自 `computeSubtitleOccupiedBounds`）。 */
  readonly subtitleTopPx: number;
  /** 模板安全区下沿到字幕上沿的呼吸间距（像素）。 */
  readonly subtitleGapPx: number;
  /** 从画幅底边扣除的总字幕净空高度（`subtitleBounds.bottomReservePx + subtitleGapPx`）。 */
  readonly subtitleReservePx: number;
  /** 全部前景内容必须遵守的安全边界（已扣除平台安全边距与底部字幕净空）。 */
  readonly safe: PrincipleRect;
  /** 顶部标题区。 */
  readonly header: PrincipleRect;
  /** 标题下方的主内容区。 */
  readonly main: PrincipleRect;
}

/** 多阶段原理模板在任意时刻 `timeSec` 的确定性 dip 过渡求值结果（任意帧至多只显示一个阶段）。 */
export interface ResolvedPrincipleStageState {
  /** 逻辑上已进入的当前阶段索引（`t >= stages[activeIndex].at` 的最大索引）。 */
  readonly activeIndex: number;
  /** 逻辑当前阶段内的局部时刻（秒，相对该阶段 `at`）。 */
  readonly activeLocalTimeSec: number;
  /** 逻辑当前阶段的总时长（秒）。 */
  readonly activeDurationSec: number;
  /**
   * 本帧唯一可见并绘制的阶段索引：
   * - `steady`：`activeIndex`（`alpha = 1`）；
   * - `fade_out`：`activeIndex - 1`（旧阶段定格淡出，`alpha` 由 1 缓动降至 0）；
   * - `dip_floor`：`null`（过渡谷底最暗点，`alpha = 0`，仅留背景底板不绘制任何阶段前景）；
   * - `fade_in`：`activeIndex`（新阶段淡入，`alpha` 由 0 缓动升至 1）。
   */
  readonly visibleIndex: number | null;
  /** 当前可见阶段的局部时刻（秒）；`visibleIndex === null` 时为 0。 */
  readonly visibleLocalTimeSec: number;
  /** 当前可见阶段的总时长（秒）；`visibleIndex === null` 时为 0.5。 */
  readonly visibleDurationSec: number;
  /** 当前帧所处过渡相位。 */
  readonly phase: 'steady' | 'fade_out' | 'dip_floor' | 'fade_in';
  /** 当前可见阶段的前景透明度（`0..1`）；`dip_floor` 为 0，`steady` 为 1。 */
  readonly alpha: number;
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

/** 中文避头（禁止出现在行首）的标点与后置符号集合。 */
export const PRINCIPLE_WRAP_NO_START_CHARS =
  '，。、；：！？）》】」』〉〕〗〙〛”’…—～·,.;:!?)]}%‰℃°';

/** 中文避尾（禁止孤立留在行尾）的开括号与前置符号集合。 */
export const PRINCIPLE_WRAP_NO_END_CHARS = '（《【「『〈〔〖〘〚“‘([{￥$¥£€';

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

/**
 * 根据多阶段 `stages` 与当前片段相对时刻 `timeSec` 确定性选择当前唯一可见阶段与 dip 过渡透明度。
 * 同一帧号乱序重复求值结果完全一致；若当前时刻处于相邻阶段切换窗口（默认 0.3 秒），
 * 则前半段定格淡出旧阶段、谷底仅保留稳定底板（不闪黑、无前景）、后半段缓动淡入新阶段，
 * 严格保证任意时刻至多只有一个阶段的前景可见，彻底消除两套标题/图表叠影。
 */
export function resolvePrincipleStageAtTime(
  stages: readonly { readonly at: number }[],
  timeSec: number,
  clipDurationSec: number,
  dipSec = PRINCIPLE_STAGE_DIP_SEC,
): ResolvedPrincipleStageState {
  const count = stages.length;
  const dur = Math.max(0.5, Number.isFinite(clipDurationSec) ? clipDurationSec : 6);
  const t = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  if (count <= 1) {
    const start0 = stages[0]?.at ?? 0;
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
    const stageAt = stages[i]?.at;
    if (stageAt !== undefined && t >= stageAt) activeIndex = i;
  }
  const stageDur = (idx: number) => {
    const start = stages[idx]?.at ?? 0;
    const nextStart = stages[idx + 1]?.at;
    const end = nextStart !== undefined ? nextStart : Math.max(start + 0.5, dur);
    return Math.max(0.5, end - start);
  };
  const activeStart = stages[activeIndex]?.at ?? 0;
  const activeDurationSec = stageDur(activeIndex);
  const activeLocalTimeSec = Math.max(0, t - activeStart);

  if (activeIndex > 0 && dipSec > 0) {
    const prevIdx = activeIndex - 1;
    const prevStart = stages[prevIdx]?.at ?? 0;
    const prevDur = Math.max(0.05, activeStart - prevStart);
    const dipDur = Math.min(dipSec, Math.max(0.05, Math.min(prevDur, activeDurationSec) * 0.5));
    const elapsed = t - activeStart;
    if (elapsed >= 0 && elapsed < dipDur) {
      const fadeOutEnd = dipDur * PRINCIPLE_STAGE_DIP_OUT_END_RATIO;
      const fadeInStart = dipDur * PRINCIPLE_STAGE_DIP_IN_START_RATIO;
      if (elapsed < fadeOutEnd) {
        const outAlpha = 1 - principleRamp(elapsed, 0, fadeOutEnd);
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
      const inAlpha = principleRamp(elapsed, fadeInStart, dipDur);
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

/**
 * 计算横竖屏响应式安全网格：
 * - 底部净空严格由 `computeSubtitleOccupiedBounds`（含 `paginateSubtitle` 最多 2 行与全字幕样式最坏高度）加呼吸间距推导，
 *   不再写死 18%/20%，保证任何字幕样式 2 行时模板 `safe` 区下沿始终位于字幕上沿之上至少 `PRINCIPLE_SUBTITLE_GAP_PX * unit`；
 * - 竖屏 9:16 同步遵守 `safeArea(9:16)` 左右与顶部平台控件预留区（左 6%、右 12%、顶 6%），与字幕居中轴完全对齐且零安全区误报。
 */
export function computePrincipleLayout(width: number, height: number): PrincipleLayoutGrid {
  const portrait = height > width;
  const aspectRatio: AspectRatio = portrait ? '9:16' : '16:9';
  const unit = Math.min(width, height) / 1080;
  const padLeft = width * (portrait ? 0.06 : 0.058);
  const padRight = width * (portrait ? 0.12 : 0.058);
  const padTop = height * (portrait ? 0.06 : 0.055);
  const subtitleBounds = computeSubtitleOccupiedBounds({
    aspectRatio,
    widthPx: width,
    heightPx: height,
  });
  const subtitleGapPx = PRINCIPLE_SUBTITLE_GAP_PX * unit;
  const subtitleReservePx = subtitleBounds.bottomReservePx + subtitleGapPx;
  const safe: PrincipleRect = {
    x: padLeft,
    y: padTop,
    width: width - padLeft - padRight,
    height: Math.max(80, height - padTop - subtitleReservePx),
  };
  const headerH = portrait ? height * 0.068 : height * 0.09;
  const headerGap = portrait ? height * 0.018 : height * 0.022;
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
  return {
    width,
    height,
    portrait,
    unit,
    subtitleTopPx: subtitleBounds.topPx,
    subtitleGapPx,
    subtitleReservePx,
    safe,
    header,
    main,
  };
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

interface WrapToken {
  readonly kind: 'space' | 'atom' | 'char';
  readonly text: string;
}

function isWrapAtomCore(ch: string): boolean {
  return /[A-Za-z0-9\u0391-\u03c9_]/.test(ch);
}

function isWrapAtomSuffix(ch: string): boolean {
  return ch === '%' || ch === '‰' || ch === '°' || ch === '℃' || ch === "'";
}

function isWrapAtomJoiner(ch: string): boolean {
  return '.:/\\-+*=^<>~|&−×÷±'.includes(ch);
}

function isWrapAsciiOpen(ch: string): boolean {
  return ch === '(' || ch === '[' || ch === '{';
}

function isWrapAsciiClose(ch: string): boolean {
  return ch === ')' || ch === ']' || ch === '}';
}

function isWrapSign(ch: string): boolean {
  return ch === '+' || ch === '-' || ch === '−' || ch === '±';
}

function tokenizeWrapParagraph(paragraph: string): WrapToken[] {
  const chars = Array.from(paragraph);
  const tokens: WrapToken[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch === undefined) break;
    if (/\s/.test(ch)) {
      while (i < chars.length && /\s/.test(chars[i] ?? '')) i++;
      tokens.push({ kind: 'space', text: ' ' });
      continue;
    }
    const nextCh = chars[i + 1];
    if (isWrapAtomCore(ch) || (isWrapSign(ch) && nextCh !== undefined && /[0-9]/.test(nextCh))) {
      let buf = ch;
      let parenDepth = 0;
      i++;
      while (i < chars.length) {
        const c = chars[i];
        if (c === undefined) break;
        if (isWrapAtomCore(c) || isWrapAtomSuffix(c)) {
          buf += c;
          i++;
          continue;
        }
        if (isWrapAsciiOpen(c)) {
          const after = chars[i + 1];
          if (
            after !== undefined &&
            (isWrapAtomCore(after) ||
              isWrapAsciiOpen(after) ||
              isWrapAsciiClose(after) ||
              isWrapSign(after))
          ) {
            buf += c;
            parenDepth++;
            i++;
            continue;
          }
          break;
        }
        if (isWrapAsciiClose(c)) {
          if (parenDepth > 0) {
            buf += c;
            parenDepth--;
            i++;
            continue;
          }
          break;
        }
        if (isWrapAtomJoiner(c) || (c === ',' && parenDepth > 0)) {
          const after = chars[i + 1];
          const after2 = chars[i + 2];
          if (
            after !== undefined &&
            (isWrapAtomCore(after) ||
              isWrapAsciiOpen(after) ||
              (isWrapSign(after) && after2 !== undefined && isWrapAtomCore(after2)))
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
}

function isWrapNoStart(tok: WrapToken | undefined): boolean {
  return (
    tok !== undefined && tok.kind === 'char' && PRINCIPLE_WRAP_NO_START_CHARS.includes(tok.text)
  );
}

function isWrapNoEnd(tok: WrapToken | undefined): boolean {
  return tok !== undefined && tok.kind === 'char' && PRINCIPLE_WRAP_NO_END_CHARS.includes(tok.text);
}

function trimWrapSpaces(toks: readonly WrapToken[]): WrapToken[] {
  let start = 0;
  let end = toks.length;
  while (start < end && toks[start]?.kind === 'space') start++;
  while (end > start && toks[end - 1]?.kind === 'space') end--;
  return toks.slice(start, end);
}

function joinWrapTokens(toks: readonly WrapToken[]): string {
  let out = '';
  for (const tok of toks) out += tok.text;
  return out;
}

function countNonSpaceTokens(toks: readonly WrapToken[]): number {
  let count = 0;
  for (const tok of toks) {
    if (tok.kind !== 'space') count++;
  }
  return count;
}

/**
 * 原理模板共享确定性折行纯函数（与 `PRINCIPLE_SHARED_PRELUDE` 中 `__pWrapTextLines` 逐规则同构）。
 *
 * 规则与不变量：
 * 1. 拉丁字母、数字、希腊符号与内联公式连续段（如 `14`、`100%`、`p(x)`、`q(x)=60%`）视作不可拆原子，
 *    仅当单个原子自身宽度超过 `maxWidth` 时才按字符硬拆；
 * 2. 遵循中文避头尾（禁则）：行首禁止出现标点与闭括号（`，。、；：！？）」』` 等），
 *    行尾禁止孤立残留开括号与前引号（`（「『“` 等）；
 * 3. 零随机数、零挂钟状态，空串返回 `[]`，单字符行宽与极窄行宽均保证有限步收敛且不丢字。
 */
export function wrapPrincipleTextLines(
  source: string,
  maxWidth: number,
  measureWidth: (text: string) => number,
): string[] {
  if (!source) return [];
  const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 0;
  const eps = 1e-6;
  const lines: string[] = [];

  const hardSplit = (text: string): string[] => {
    const cs = Array.from(text);
    const parts: string[] = [];
    let buf = '';
    for (const ch of cs) {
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

  const paragraphs = source.split(/\r?\n/);
  for (const paragraph of paragraphs) {
    const tokens = tokenizeWrapParagraph(paragraph);
    let cur: WrapToken[] = [];
    let pendingSpace = false;

    const flush = (toks: readonly WrapToken[]) => {
      const trimmed = trimWrapSpaces(toks);
      if (trimmed.length > 0) lines.push(joinWrapTokens(trimmed));
    };

    for (const tok of tokens) {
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
          for (let p = 0; p < parts.length - 1; p++) {
            const piece = parts[p];
            if (piece) lines.push(piece);
          }
          const last = parts[parts.length - 1];
          cur = last ? [{ kind: 'atom', text: last }] : [];
        }
        continue;
      }

      const candidate = pendingSpace
        ? [...cur, { kind: 'space', text: ' ' } as const, tok]
        : [...cur, tok];
      if (measureWidth(joinWrapTokens(candidate)) <= limit + eps) {
        cur = candidate;
        pendingSpace = false;
        continue;
      }

      // 发生行溢出：先尝试按中文避头尾规则从当前行尾拉回必要 token 到下一行。
      pendingSpace = false;
      const tokWidth = measureWidth(tok.text);

      // 子情形 1：新 token 自身已超过整行宽（超长原子），仅拉回行尾孤立开括号并与之合并硬拆。
      if (tokWidth > limit + eps) {
        const candCur = trimWrapSpaces(cur);
        const carry: WrapToken[] = [];
        while (countNonSpaceTokens(candCur) > 1 && isWrapNoEnd(candCur[candCur.length - 1])) {
          const popped = candCur.pop();
          if (popped) carry.unshift(popped);
          while (candCur.length > 0 && candCur[candCur.length - 1]?.kind === 'space') {
            candCur.pop();
          }
        }
        flush(candCur);
        const combined = joinWrapTokens(carry) + tok.text;
        const parts = hardSplit(combined);
        for (let p = 0; p < parts.length - 1; p++) {
          const piece = parts[p];
          if (piece) lines.push(piece);
        }
        const last = parts[parts.length - 1];
        cur = last ? [{ kind: 'atom', text: last }] : [];
        continue;
      }

      // 子情形 2：常规换行，按避头（新 token 不能落行首）与避尾（当前行尾不能留开括号）协同调整。
      const candCur = trimWrapSpaces(cur);
      const carry: WrapToken[] = [];
      let pulledForNoStart = false;

      if (isWrapNoStart(tok)) {
        // 至少拉回 1 个非空白 token 与当前行首禁则标点同组下移；若拉回的仍是禁则标点则继续前溯。
        while (countNonSpaceTokens(candCur) > 1) {
          const popped = candCur.pop();
          if (!popped) break;
          carry.unshift(popped);
          if (popped.kind !== 'space') {
            pulledForNoStart = true;
            if (!isWrapNoStart(popped)) break;
          }
        }
        while (candCur.length > 0 && candCur[candCur.length - 1]?.kind === 'space') {
          candCur.pop();
        }
      }

      // 无论是否触发避头，只要拉回后当前行尾暴露出开括号/开引号，就一并拉到下一行。
      while (countNonSpaceTokens(candCur) > 1 && isWrapNoEnd(candCur[candCur.length - 1])) {
        const popped = candCur.pop();
        if (popped) carry.unshift(popped);
        while (candCur.length > 0 && candCur[candCur.length - 1]?.kind === 'space') {
          candCur.pop();
        }
      }

      const nextLineTokens = trimWrapSpaces([...carry, tok]);
      const nextLineFits = measureWidth(joinWrapTokens(nextLineTokens)) <= limit + eps;

      if (carry.length > 0 && countNonSpaceTokens(candCur) >= 1 && nextLineFits) {
        flush(candCur);
        cur = nextLineTokens;
      } else if (isWrapNoStart(tok) && !pulledForNoStart && limit >= tokWidth * 2 - eps) {
        // 当前行仅剩单个宽原子且无法继续前溯时，仅在正常行宽下允许单标点悬挂于行尾，避免孤标点落行首。
        cur = [...trimWrapSpaces(cur), tok];
        flush(cur);
        cur = [];
      } else if (isWrapNoStart(tok) && pulledForNoStart && limit >= tokWidth * 2 - eps) {
        // 拉回的前一原子过宽导致「原子+标点」超宽时，退回悬挂于上一行尾。
        cur = [...trimWrapSpaces(cur), tok];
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
