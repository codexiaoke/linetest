import type { TickRange, WorkCommand } from '@linetest/contracts';
import {
  activeTake,
  clampTrimRange,
  command,
  markers,
  resolveNonOverlappingStart,
  type ClipView,
  type Timing,
  type TrackView,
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

const PUNCTUATION_ONLY_RE = /^[\p{P}\p{S}\s]+$/u;

/** 判断词项是否仅由标点、符号或空白组成，用于台词对齐列表过滤噪点。 */
export function isPunctuationOnlyToken(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length === 0 || PUNCTUATION_ONLY_RE.test(trimmed);
}

/** 可供片段起始点锚定的单个词节点或显式提示点。 */
export interface AnchorCandidate {
  targetClipId: string;
  cueId: string;
  text: string;
  tick: number;
  kind: 'cue' | 'word';
}

/** 按目标旁白/提示片段归组的台词锚点列表。 */
export interface AnchorClipGroup {
  targetClipId: string;
  targetClipTitle: string;
  items: readonly AnchorCandidate[];
}

/** 从轨道集合提取可供当前片段锚定的分组词点，过滤纯标点词并支持按句题或词搜索。 */
export function collectAnchorGroups(
  tracks: readonly TrackView[],
  excludeClipId: string,
  query = '',
): AnchorClipGroup[] {
  const normalizedQuery = query.trim().toLowerCase();
  const groups: AnchorClipGroup[] = [];
  for (const track of tracks) {
    for (const candidateClip of track.clips) {
      if (candidateClip.id === excludeClipId) continue;
      const targetClipTitle = candidateClip.title || candidateClip.id;
      const payload = activeTake(candidateClip)?.payload;
      const rawItems: AnchorCandidate[] = [
        ...candidateClip.cues.map((cue) => ({
          targetClipId: candidateClip.id,
          cueId: cue.id,
          text: cue.label.trim() || cue.id,
          tick: cue.atTick,
          kind: 'cue' as const,
        })),
        ...(payload?.kind === 'narration'
          ? payload.words
              .filter((word) => !isPunctuationOnlyToken(word.text))
              .map((word) => ({
                targetClipId: candidateClip.id,
                cueId: word.id,
                text: word.text.trim(),
                tick: word.startTick,
                kind: 'word' as const,
              }))
          : []),
      ];
      if (!rawItems.length) continue;
      const titleMatches =
        normalizedQuery.length > 0 && targetClipTitle.toLowerCase().includes(normalizedQuery);
      const items =
        !normalizedQuery || titleMatches
          ? rawItems
          : rawItems.filter((item) => item.text.toLowerCase().includes(normalizedQuery));
      if (items.length) groups.push({ targetClipId: candidateClip.id, targetClipTitle, items });
    }
  }
  return groups;
}

/** 解析当前片段已绑定锚点的目标片段标题与词文本；即使锚定在标点词上也能回显。 */
export function resolveBoundAnchorLabel(
  tracks: readonly TrackView[],
  anchor: ClipView['anchor'],
): { clipTitle: string; text: string } | undefined {
  if (!anchor) return undefined;
  for (const track of tracks) {
    const target = track.clips.find((item) => item.id === anchor.targetClipId);
    if (!target) continue;
    const found = markers(target).find((marker) => marker.id === anchor.cueId);
    return {
      clipTitle: target.title || target.id,
      text: found?.text.trim() || anchor.cueId,
    };
  }
  return { clipTitle: anchor.targetClipId, text: anchor.cueId };
}
