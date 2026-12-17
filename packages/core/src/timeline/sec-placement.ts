import {
  TICKS_PER_SECOND,
  TickRangeSchema,
  type TickRange,
  type Track,
  type TrackKind,
  type WorkCommand,
} from '@linetest/contracts';
import { resolveClipRanges, type ProjectedWork } from './timeline-resolver.js';
import { requireItem } from './work-lookup.js';

/** 绝对位置和时长在工具入口只舍入一次，后续编排始终使用安全整数刻度。 */
export function secToTicks(sec: number): number {
  if (!Number.isFinite(sec) || sec < 0) throw new RangeError('秒数必须是有限非负数');
  const ticks = Math.round(sec * TICKS_PER_SECOND);
  if (!Number.isSafeInteger(ticks)) throw new RangeError('时间超出安全整数范围');
  return ticks === 0 ? 0 : ticks;
}

/** 对外显示保留到微秒，避免将循环小数带回导演参数。 */
export function ticksToSec(ticks: number): number {
  if (!Number.isSafeInteger(ticks) || ticks < 0) throw new RangeError('时间必须是非负安全整数刻度');
  return Math.round((ticks / TICKS_PER_SECOND) * 1_000_000) / 1_000_000;
}

/** 挂靠可改变镜头顺序，顺接位置取整轨解析后的最晚出点。 */
export function resolveTrackAppendTick(work: ProjectedWork, trackId: string): number {
  const track = requireItem(work.tracks, trackId);
  const { ranges } = resolveClipRanges(work);
  return track.clips.reduce(
    (end, clip) => Math.max(end, (ranges.get(clip.id) ?? clip.range).endTick),
    0,
  );
}

const TRACK_TITLES = { main: '主画', overlay: '叠加', cue: '提示', voice: '旁白', audio: '音频' };

/** 主画允许指定切点或重叠转场，其他轨保持时间不动，半开区间仅在实际重叠时分轨。 */
export function allocateNonOverlappingTrack(input: {
  work: ProjectedWork;
  kind: TrackKind;
  range: TickRange;
  preferredTrackId?: string;
  idFactory: () => string;
  titlePrefix?: string;
}): { trackId: string; addTrackCommand?: Extract<WorkCommand, { type: 'add_track' }> } {
  const { work, kind, range } = input;
  TickRangeSchema.parse(range);
  const tracks = work.tracks.filter((track) => track.kind === kind);
  const preferred = tracks.find((track) => track.id === input.preferredTrackId);
  const ranges = kind === 'main' ? undefined : resolveClipRanges(work).ranges;
  const available = (track: Track) =>
    !ranges ||
    track.clips.every((clip) => {
      const { startTick, endTick } = ranges.get(clip.id) ?? clip.range;
      return endTick <= range.startTick || startTick >= range.endTick;
    });
  const selected = preferred && available(preferred) ? preferred : tracks.find(available);
  if (selected) return { trackId: selected.id };

  const id = input.idFactory();
  const title = (input.titlePrefix?.trim() || TRACK_TITLES[kind]) + ' ' + (tracks.length + 1);
  return { trackId: id, addTrackCommand: { type: 'add_track', track: { id, kind, title } } };
}
