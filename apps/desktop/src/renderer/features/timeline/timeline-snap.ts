import type { WorkCommand } from '@linetest/contracts';
import { command, type Timing } from '../../shared/model';
export type GestureMode = 'move' | 'left' | 'right';
/** 根据解析后的绝对区间计算手势终点，词或切点只在吸附半径内生效。 */
export function gestureCommand(
  mode: GestureMode,
  timing: Timing,
  deltaTicks: number,
  targets: readonly number[],
  tolerance: number,
  trackId = timing.trackId,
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
  if (mode === 'move')
    return { type: 'move_clip', clipId: timing.clipId, trackId, startTick: value };
  // 修剪只保留原窗口内的内容，避免扩展已裁掉的词、效果或源帧。
  const range =
    mode === 'left'
      ? { startTick: Math.min(endTick - 1, Math.max(startTick, value)), endTick }
      : { startTick, endTick: Math.max(startTick + 1, Math.min(endTick, value)) };
  return { type: 'trim_clip', clipId: timing.clipId, range };
}

export function splitAt(clipId: string, atTick: number, newClipId: string) {
  return command({ type: 'split_clip', clipId, atTick, newClipId });
}
export function attachAnchor(clipId: string, targetClipId: string, cueId: string) {
  return command({ type: 'set_anchor', clipId, anchor: { targetClipId, cueId, offsetTicks: 0 } });
}
