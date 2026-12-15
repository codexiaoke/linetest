import type { TickRange, WorkCommand } from '@linetest/contracts';
import {
  clampTrimRange,
  command,
  resolveNonOverlappingStart,
  type Timing,
} from '../../shared/model';

export type GestureMode = 'move' | 'left' | 'right';

export interface GestureCommandInput {
  mode: GestureMode;
  timing: Timing;
  deltaTicks: number;
  targets: readonly number[];
  tolerance: number;
  trackId?: string | undefined;
  occupiedRanges?: readonly TickRange[] | undefined;
}

interface SnapSearchInput {
  mode: GestureMode;
  proposed: number;
  length: number;
  targets: readonly number[];
  tolerance: number;
}

/** 在吸附容差内查找最近的候选刻度；整段移动同时比对入点与出点，修剪只比对拖动手柄侧。 */
function findNearestSnappedTick({
  mode,
  proposed,
  length,
  targets,
  tolerance,
}: SnapSearchInput): number {
  let nearest = proposed;
  let distance = Infinity;
  for (const target of targets) {
    const candidates = mode === 'move' ? [target, target - length] : [target];
    for (const candidate of candidates) {
      const delta = Math.abs(candidate - proposed);
      if (candidate >= 0 && delta <= tolerance && delta < distance) {
        nearest = candidate;
        distance = delta;
      }
    }
  }
  return Math.max(0, nearest);
}

/** 根据解析后的绝对区间计算手势终点，词或切点只在吸附半径内生效，并在目标轨道自动防重叠。 */
export function gestureCommand({
  mode,
  timing,
  deltaTicks,
  targets,
  tolerance,
  trackId = timing.trackId,
  occupiedRanges = [],
}: GestureCommandInput): WorkCommand {
  const { startTick, endTick } = timing.range;
  const proposed = (mode === 'right' ? endTick : startTick) + Math.round(deltaTicks);
  const length = endTick - startTick;
  const value = findNearestSnappedTick({ mode, proposed, length, targets, tolerance });
  if (mode === 'move') {
    const resolved = occupiedRanges.length
      ? resolveNonOverlappingStart(occupiedRanges, value, length)
      : value;
    return { type: 'move_clip', clipId: timing.clipId, trackId, startTick: resolved };
  }
  // 修剪只保留原窗口内的内容，同时限制不穿透同轨相邻片段。
  const baseRange =
    mode === 'left'
      ? { startTick: Math.min(endTick - 1, Math.max(startTick, value)), endTick }
      : { startTick, endTick: Math.max(startTick + 1, Math.min(endTick, value)) };
  const range = occupiedRanges.length
    ? clampTrimRange(occupiedRanges, mode, timing.range, baseRange)
    : baseRange;
  return { type: 'trim_clip', clipId: timing.clipId, range };
}

export function splitAt(clipId: string, atTick: number, newClipId: string) {
  return command({ type: 'split_clip', clipId, atTick, newClipId });
}

export function attachAnchor(clipId: string, targetClipId: string, cueId: string) {
  return command({ type: 'set_anchor', clipId, anchor: { targetClipId, cueId, offsetTicks: 0 } });
}

/** 解除片段的台词/提示点锚定，恢复自由时间位置。 */
export function detachAnchor(clipId: string) {
  return command({ type: 'set_anchor', clipId, anchor: null });
}
