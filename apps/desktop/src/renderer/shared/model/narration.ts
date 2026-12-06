import { activeTake, type WorkView } from './workbench-view';

/** 提词器和脚本采用同一份人声轨时间顺序，以宿主解析后的区间定位各句。 */
export function narrationLines(view: WorkView) {
  const timings = new Map(view.timeline.clips.map((timing) => [timing.clipId, timing]));
  return view.work.tracks
    .filter((track) => track.kind === 'voice')
    .flatMap((track) =>
      track.clips.flatMap((clip) => {
        const payload = activeTake(clip)?.payload;
        const timing = timings.get(clip.id);
        return payload?.kind === 'narration' && timing ? [{ clip, payload, timing }] : [];
      }),
    )
    .sort((a, b) => a.timing.range.startTick - b.timing.range.startTick);
}
