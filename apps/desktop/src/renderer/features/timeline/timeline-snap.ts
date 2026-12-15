import type { TickRange, WorkCommand } from '@linetest/contracts';
import {
  clampTrimRange,
  command,
  resolveNonOverlappingStart,
  type Timing,
} from '../../shared/model';

export type GestureMode = 'move' | 'left' | 'right';

/** 根据解析后的绝对区间计算手势终点，词或切点只在吸附半径内生效，并在目标轨道自动防重叠。 */
export function gestureCommand(
  mode: GestureMode,
  timing: Timing,
  deltaTicks: number,
  targets: readonly number[],
  tolerance: number,
  trackId = timing.trackId,
  occupiedRanges: readonly TickRange[] = [],
): WorkCommand {
  const { startTick, endTick } = timing.range;
  const proposed = (mode === 'right' ? endTick : startTick) + Math.round(deltaTicks);
  // 整段移动时同时比较入点和出点；修剪只吸附正在拖动的一侧。
  const length = endTick - startTick;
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
  const value = Math.max(0, nearest);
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
