import type { TickRange, WorkDocument } from '@linetest/contracts';

/** 优先使用指定音轨，区间被占用时选择同类空闲轨。 */
export function availableAudioTrack(
  work: WorkDocument,
  clips: readonly { trackId: string; range: TickRange }[],
  kind: 'audio' | 'voice',
  range: TickRange,
  preferredId?: string,
) {
  const occupied = new Set(
    clips
      .filter(
        ({ range: other }) => other.startTick < range.endTick && range.startTick < other.endTick,
      )
      .map(({ trackId }) => trackId),
  );
  return (
    work.tracks.find(
      ({ id, kind: type }) => id === preferredId && type === kind && !occupied.has(id),
    ) ?? work.tracks.find(({ id, kind: type }) => type === kind && !occupied.has(id))
  );
}
