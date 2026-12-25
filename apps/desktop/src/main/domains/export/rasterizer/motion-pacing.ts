import type { MotionInspection, RationalFps } from '@linetest/contracts';

/** 单帧局部闪断候选：在约 96×54 网格上捕获 4×4 连续块的前后相似、中帧突变。 */
export interface LocalFlashCandidate {
  readonly frame: number;
  /** 闪断中心在画幅中的归一化坐标 [x, y]。 */
  readonly region: [number, number];
}

/** 约 100 ms 采样的一帧灰度图，供节奏冷场分析计算 200 ms 变化面积。 */
export interface PacingSample {
  readonly frame: number;
  readonly timeSec: number;
  readonly luma: Uint8Array;
}

const FLASH_DIFF_THRESHOLD = 18;
const FLASH_NEIGHBOR_TOLERANCE = 10;
const FLASH_BLOCK_SIZE = 4;
const PACING_LUMA_THRESHOLD = 16;

/** 检测局部小块单帧闪烁（如角标、按钮或单行文字闪断 1 帧），补足全屏 10% 阈值盲区。 */
export function detectLocalFlash(
  before: Uint8Array,
  mid: Uint8Array,
  after: Uint8Array,
  size: { readonly width: number; readonly height: number },
): [number, number] | undefined {
  const { width, height } = size;
  const stride = Math.max(1, Math.floor(Math.max(width, height) / 96));
  const gw = Math.floor(width / stride);
  const gh = Math.floor(height / stride);
  if (gw < FLASH_BLOCK_SIZE || gh < FLASH_BLOCK_SIZE) return undefined;
  const vertical = new Uint16Array(gw);
  for (let gy = 0; gy < gh; gy++) {
    const row = gy * stride * width;
    let run = 0;
    for (let gx = 0; gx < gw; gx++) {
      const idx = row + gx * stride;
      const a = before[idx] ?? 0;
      const b = mid[idx] ?? 0;
      const c = after[idx] ?? 0;
      const hit =
        Math.abs(a - b) > FLASH_DIFF_THRESHOLD &&
        Math.abs(b - c) > FLASH_DIFF_THRESHOLD &&
        Math.abs(a - c) < FLASH_NEIGHBOR_TOLERANCE;
      if (!hit) {
        run = 0;
        vertical[gx] = 0;
        continue;
      }
      run += 1;
      if (run < FLASH_BLOCK_SIZE) continue;
      const next = (vertical[gx] ?? 0) + 1;
      vertical[gx] = next;
      if (next >= FLASH_BLOCK_SIZE) {
        const cx = Math.round(((gx - 1.5) / gw) * 1000) / 1000;
        const cy = Math.round(((gy - 1.5) / gh) * 1000) / 1000;
        return [Math.max(0, Math.min(1, cx)), Math.max(0, Math.min(1, cy))];
      }
    }
  }
  return undefined;
}

interface PacingDelta {
  readonly startSec: number;
  readonly endSec: number;
  readonly area: number;
  readonly center: number;
}

function measurePair(
  previous: Uint8Array,
  current: Uint8Array,
  width: number,
  height: number,
): { area: number; center: number } {
  const x0 = Math.floor(width / 4);
  const x1 = width - x0;
  const y0 = Math.floor(height / 4);
  const y1 = height - y0;
  let totalChanged = 0;
  let centerChanged = 0;
  let centerPixels = 0;
  for (let y = 0; y < height; y++) {
    const inY = y >= y0 && y < y1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const changed = Math.abs((previous[i] ?? 0) - (current[i] ?? 0)) > PACING_LUMA_THRESHOLD;
      if (changed) totalChanged++;
      const inCenter = inY && x >= x0 && x < x1;
      if (inCenter) centerPixels++;
      if (inCenter && changed) centerChanged++;
    }
  }
  return {
    area: totalChanged / Math.max(1, width * height),
    center: centerChanged / Math.max(1, centerPixels),
  };
}

function roundSec(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundPct(ratio: number): number {
  return Math.round(ratio * 10000) / 100;
}

function summarizeWindow(deltas: readonly PacingDelta[], lo: number, hi: number) {
  let sum = 0;
  for (let i = lo; i < hi; i++) sum += deltas[i]?.area ?? 0;
  return {
    fromSec: roundSec(deltas[lo]?.startSec ?? 0),
    toSec: roundSec(deltas[hi - 1]?.endSec ?? 0),
    meanChangedPct: roundPct(sum / Math.max(1, hi - lo)),
  };
}

function buildQuietMask(deltas: readonly PacingDelta[]): boolean[] {
  const quiet = deltas.map((d) => d.area < 0.035 && d.center < 0.085);
  // 桥接单次 100 ms 的轻微波动，避免光标闪烁把长冷场切碎。
  for (let i = 1; i + 1 < quiet.length; i++) {
    const bridged = !quiet[i] && quiet[i - 1] && quiet[i + 1] && (deltas[i]?.area ?? 1) < 0.065;
    if (bridged) quiet[i] = true;
  }
  return quiet;
}

function collectLulls(deltas: readonly PacingDelta[]) {
  const quiet = buildQuietMask(deltas);
  const lulls: NonNullable<MotionInspection['pacing']>['lulls'] = [];
  let start = -1;
  for (let i = 0; i <= quiet.length; i++) {
    const isQuiet = Boolean(quiet[i]);
    if (isQuiet && start < 0) start = i;
    if (isQuiet || start < 0) continue;
    const spanSec = (deltas[i - 1]?.endSec ?? 0) - (deltas[start]?.startSec ?? 0);
    if (spanSec >= 1.2) lulls.push(summarizeWindow(deltas, start, i));
    start = -1;
  }
  return lulls.sort((a, b) => b.toSec - b.fromSec - (a.toSec - a.fromSec)).slice(0, 5);
}

function collectExtremes(deltas: readonly PacingDelta[]) {
  const width = 13;
  if (deltas.length < width) return { weakestWindows: [] };
  const costs = Array.from({ length: deltas.length - width + 1 }, (_, start) => {
    let total = 0;
    for (let j = start; j < start + width; j++) {
      const d = deltas[j];
      total += 0.72 * (d?.area ?? 0) + 0.28 * (d?.center ?? 0);
    }
    return total / width;
  });
  const indices = costs.map((_, i) => i).sort((a, b) => (costs[a] ?? 0) - (costs[b] ?? 0));
  const picked: number[] = [];
  for (const idx of indices) {
    if (picked.every((other) => Math.abs(idx - other) >= width)) picked.push(idx);
    if (picked.length === 2) break;
  }
  const strongestIdx = indices.at(-1);
  return {
    weakestWindows: picked.map((i) => summarizeWindow(deltas, i, i + width)),
    ...(strongestIdx !== undefined
      ? { strongestWindow: summarizeWindow(deltas, strongestIdx, strongestIdx + width) }
      : {}),
  };
}

/** 借鉴 tempo.py 按约 200 ms 间隔统计全屏与中央阅读区变化，定位持续冷场与最弱节奏窗口。 */
export function analyzeMotionPacing(
  samples: readonly PacingSample[],
  size: { readonly width: number; readonly height: number },
): MotionInspection['pacing'] | undefined {
  if (samples.length < 4) return undefined;
  const raw: PacingDelta[] = [];
  for (let i = 2; i < samples.length; i++) {
    const prev = samples[i - 2];
    const curr = samples[i];
    if (!prev || !curr) continue;
    const { area, center } = measurePair(prev.luma, curr.luma, size.width, size.height);
    raw.push({ startSec: prev.timeSec, endSec: curr.timeSec, area, center });
  }
  if (raw.length < 2) return undefined;
  const sorted = raw.map((d) => d.area).sort((a, b) => a - b);
  const medianArea = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const quietCount = raw.filter((d) => d.area < 0.01).length;
  const { weakestWindows, strongestWindow } = collectExtremes(raw);
  return {
    medianChangedPct: roundPct(medianArea),
    quietFractionPct: roundPct(quietCount / raw.length),
    lulls: collectLulls(raw),
    weakestWindows,
    ...(strongestWindow ? { strongestWindow } : {}),
  };
}

/** 根据有理帧率计算约 100 ms 一次的节奏采样步长。 */
export function pacingStepFrames(fps: RationalFps): number {
  const rate = fps.denominator > 0 ? fps.numerator / fps.denominator : 30;
  return Math.max(1, Math.round(rate * 0.1));
}
