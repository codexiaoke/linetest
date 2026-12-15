/**
 * 原理模板的节拍求值、多阶段 dip 过渡、安全区网格与坐标刻度纯函数模块。
 */

import { PRINCIPLE_STAGE_DIP_SEC, type AspectRatio } from '@linetest/contracts';
import { computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';
import {
  clampNum,
  PRINCIPLE_STAGE_DIP_IN_START_RATIO,
  PRINCIPLE_STAGE_DIP_OUT_END_RATIO,
  PRINCIPLE_SUBTITLE_GAP_PX,
  type PrincipleLayoutGrid,
  type PrincipleRect,
  type ResolvedPrincipleStageState,
} from './principle-types.js';

/** 节拍求值入参配置。 */
export interface PrincipleBeatSchedule {
  readonly beats: readonly number[] | undefined;
  readonly stepCount: number;
  readonly durationSec: number;
  readonly fadeSec?: number;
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

/**
 * 求第 `index` 步在时刻 `timeSec` 的揭示进度（0..1）。
 * 严格满足不变量：`timeSec < beats[index]` 时返回 `0`，`timeSec > beats[index]` 时平滑升至 `1`。
 */
export function principleBeatProgress(
  timeSec: number,
  index: number,
  schedule: PrincipleBeatSchedule,
): number {
  const fadeSec = schedule.fadeSec ?? 0.42;
  const resolved = resolvePrincipleBeats(schedule.beats, schedule.stepCount, schedule.durationSec);
  const start = resolved[index];
  if (start === undefined || timeSec < start) return 0;
  const next = resolved[index + 1] ?? Math.max(start + fadeSec, schedule.durationSec);
  const gap = Math.max(0.14, next - start);
  const span = Math.min(fadeSec, gap * 0.78);
  return principleRamp(timeSec, start, start + span);
}

function makeDipFloorState(active: {
  readonly activeIndex: number;
  readonly activeLocalTimeSec: number;
  readonly activeDurationSec: number;
}): ResolvedPrincipleStageState {
  return {
    ...active,
    visibleIndex: null,
    visibleLocalTimeSec: 0,
    visibleDurationSec: 0.5,
    phase: 'dip_floor',
    alpha: 0,
  };
}

function makeSteadyStageState(
  activeIndex: number,
  localTimeSec: number,
  durationSec: number,
): ResolvedPrincipleStageState {
  return {
    activeIndex,
    activeLocalTimeSec: localTimeSec,
    activeDurationSec: durationSec,
    visibleIndex: activeIndex,
    visibleLocalTimeSec: localTimeSec,
    visibleDurationSec: durationSec,
    phase: 'steady',
    alpha: 1,
  };
}

function findActiveStageIndex(stages: readonly { readonly at: number }[], t: number): number {
  let activeIndex = 0;
  for (let i = 1; i < stages.length; i++) {
    const stageAt = stages[i]?.at;
    if (stageAt !== undefined && t >= stageAt) activeIndex = i;
  }
  return activeIndex;
}

function stageDurationAt(
  stages: readonly { readonly at: number }[],
  idx: number,
  clipDur: number,
): number {
  const start = stages[idx]?.at ?? 0;
  const nextStart = stages[idx + 1]?.at;
  const end = nextStart !== undefined ? nextStart : Math.max(start + 0.5, clipDur);
  return Math.max(0.5, end - start);
}

function resolveStageDipTransition(
  stages: readonly { readonly at: number }[],
  active: {
    readonly activeIndex: number;
    readonly activeLocalTimeSec: number;
    readonly activeDurationSec: number;
    readonly activeStart: number;
    readonly timeSec: number;
    readonly clipDur: number;
    readonly dipSec: number;
  },
): ResolvedPrincipleStageState | null {
  const prevIdx = active.activeIndex - 1;
  const prevStart = stages[prevIdx]?.at ?? 0;
  const prevDur = Math.max(0.05, active.activeStart - prevStart);
  const dipDur = Math.min(
    active.dipSec,
    Math.max(0.05, Math.min(prevDur, active.activeDurationSec) * 0.5),
  );
  const elapsed = active.timeSec - active.activeStart;
  if (elapsed < 0 || elapsed >= dipDur) return null;

  const baseActive = {
    activeIndex: active.activeIndex,
    activeLocalTimeSec: active.activeLocalTimeSec,
    activeDurationSec: active.activeDurationSec,
  };
  const fadeOutEnd = dipDur * PRINCIPLE_STAGE_DIP_OUT_END_RATIO;
  const fadeInStart = dipDur * PRINCIPLE_STAGE_DIP_IN_START_RATIO;

  if (elapsed < fadeOutEnd) {
    const outAlpha = 1 - principleRamp(elapsed, 0, fadeOutEnd);
    if (outAlpha <= 0.001) return makeDipFloorState(baseActive);
    return {
      ...baseActive,
      visibleIndex: prevIdx,
      visibleLocalTimeSec: Math.max(0, active.activeStart - prevStart),
      visibleDurationSec: stageDurationAt(stages, prevIdx, active.clipDur),
      phase: 'fade_out',
      alpha: outAlpha,
    };
  }
  if (elapsed <= fadeInStart) return makeDipFloorState(baseActive);
  const inAlpha = principleRamp(elapsed, fadeInStart, dipDur);
  if (inAlpha <= 0.001) return makeDipFloorState(baseActive);
  return {
    ...baseActive,
    visibleIndex: active.activeIndex,
    visibleLocalTimeSec: active.activeLocalTimeSec,
    visibleDurationSec: active.activeDurationSec,
    phase: 'fade_in',
    alpha: inAlpha,
  };
}

/**
 * 根据多阶段 `stages` 与当前片段相对时刻 `timeSec` 确定性选择当前唯一可见阶段与 dip 过渡透明度。
 * 严格保证任意时刻至多只有一个阶段的前景可见，彻底消除两套标题/图表叠影。
 */
export function resolvePrincipleStageAtTime(
  stages: readonly { readonly at: number }[],
  timeSec: number,
  clipDurationSec: number,
  dipSec = PRINCIPLE_STAGE_DIP_SEC,
): ResolvedPrincipleStageState {
  const dur = Math.max(0.5, Number.isFinite(clipDurationSec) ? clipDurationSec : 6);
  const t = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  if (stages.length <= 1) {
    const start0 = stages[0]?.at ?? 0;
    return makeSteadyStageState(0, Math.max(0, t - start0), Math.max(0.5, dur - start0));
  }
  const activeIndex = findActiveStageIndex(stages, t);
  const activeStart = stages[activeIndex]?.at ?? 0;
  const activeDurationSec = stageDurationAt(stages, activeIndex, dur);
  const activeLocalTimeSec = Math.max(0, t - activeStart);

  if (activeIndex > 0 && dipSec > 0) {
    const transitioning = resolveStageDipTransition(stages, {
      activeIndex,
      activeLocalTimeSec,
      activeDurationSec,
      activeStart,
      timeSec: t,
      clipDur: dur,
      dipSec,
    });
    if (transitioning) return transitioning;
  }
  return makeSteadyStageState(activeIndex, activeLocalTimeSec, activeDurationSec);
}

/**
 * 计算横竖屏响应式安全网格：
 * 底部净空严格由 `computeSubtitleOccupiedBounds`（2 行字幕最坏占用）加呼吸间距推导。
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
  const header: PrincipleRect = { x: safe.x, y: safe.y, width: safe.width, height: headerH };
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

/** 确定性计算整洁坐标轴刻度数组，保证步长为 1 / 2 / 2.5 / 5 的十进制倍。 */
export function computeNiceAxisTicks(
  minVal: number,
  maxVal: number,
  targetCount = 5,
): { readonly min: number; readonly max: number; readonly ticks: readonly number[] } {
  const safeMin = Number.isFinite(minVal) ? minVal : 0;
  let safeMax = Number.isFinite(maxVal) ? maxVal : safeMin + 1;
  if (safeMax <= safeMin) safeMax = safeMin + 1;
  const span = safeMax - safeMin;
  const count = Math.max(2, Math.min(7, Math.round(targetCount)));
  const rawStep = span / Math.max(1, count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const niceMin = Math.floor(safeMin / step + 1e-9) * step;
  const niceMax = Math.ceil(safeMax / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = niceMin; v <= niceMax + step * 0.25 && ticks.length < 9; v += step) {
    const rounded = Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(6));
    ticks.push(rounded);
  }
  if (ticks.length < 2) return { min: niceMin, max: niceMax, ticks: [niceMin, niceMax] };
  return { min: ticks[0] ?? niceMin, max: ticks[ticks.length - 1] ?? niceMax, ticks };
}
