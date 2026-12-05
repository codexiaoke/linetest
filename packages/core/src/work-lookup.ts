import type { Clip, Track } from '@linetest/contracts';
import type { ProjectedWork } from './timeline-resolver.js';

/** 编辑命令引用缺失即拒绝，避免幂等假象掩盖过期的修改卡。 */
export function requireItem<T extends { id: string }>(items: readonly T[], id: string): T {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new Error(`找不到编辑目标 ${id}`);
  return item;
}

/** 只有命令执行器拥有传入的草稿；查找必须保留轨道归属。 */
export function locateClip(work: ProjectedWork, id: string): { clip: Clip; track: Track } {
  for (const track of work.tracks) {
    const clip = track.clips.find((item) => item.id === id);
    if (clip) return { track, clip };
  }
  throw new Error(`找不到片段 ${id}`);
}

export function replaceItem<T extends { id: string }>(items: T[], value: T): void {
  const index = items.indexOf(requireItem(items, value.id));
  items[index] = value;
}
