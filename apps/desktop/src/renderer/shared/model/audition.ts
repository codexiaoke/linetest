import { participatesInMix } from '@linetest/contracts';
import type { TrackView } from './workbench-view';

/** 试听开关只属于当前工作台，不能写回作品或传给导出。 */
export type Audition = ReadonlyMap<string, { muted?: boolean; solo?: boolean }>;

/** 试听只进一步收窄可听范围。成片独奏仍由原混音计划过滤，两组独奏取交集，任一静音优先。 */
export function auditionTracks(tracks: readonly TrackView[], audition?: Audition) {
  if (!audition?.size) return tracks;
  const solo = tracks.some((t) => participatesInMix(t) && audition.get(t.id)?.solo);
  return tracks.map((track) => {
    if (!participatesInMix(track)) return track;
    const local = audition.get(track.id);
    return local?.muted || (solo && !local?.solo) ? { ...track, muted: true } : track;
  });
}
