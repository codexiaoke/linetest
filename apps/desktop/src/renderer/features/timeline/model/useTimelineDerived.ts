import { useMemo } from 'react';
import { TICKS_PER_SECOND, type TrackKind } from '@linetest/contracts';
import {
  findTrackOverlaps,
  markers,
  type ClipView,
  type Timing,
  type TrackView,
  type WorkView,
} from '../../../shared/model';
import type { TimelinePoint } from './timeline-types';

function collectTransitionEdges(transitions: WorkView['work']['transitions']) {
  const incoming = new Set<string>();
  const outgoing = new Set<string>();
  for (const t of transitions) {
    outgoing.add(t.fromClipId);
    incoming.add(t.toClipId);
  }
  return { incoming, outgoing };
}

function indexClipsById(tracks: readonly TrackView[]): Map<string, ClipView> {
  const map = new Map<string, ClipView>();
  for (const track of tracks) {
    for (const c of track.clips) map.set(c.id, c);
  }
  return map;
}

/** 专业剪辑台视觉堆叠顺序：上方为叠加层（后建的图层越靠上），中间为主画，下方为提示/旁白/音频；无内容的叠加/提示轨默认隐藏。 */
function orderDisplayTracks(
  tracks: readonly TrackView[],
  revealedTrackIds: readonly string[],
): TrackView[] {
  const showOptional = (t: TrackView) => t.clips.length > 0 || revealedTrackIds.includes(t.id);
  const overlays = tracks.filter((t) => t.kind === 'overlay' && showOptional(t)).reverse();
  const mains = tracks.filter((t) => t.kind === 'main');
  const cues = tracks.filter((t) => t.kind === 'cue' && showOptional(t));
  const voices = tracks.filter((t) => t.kind === 'voice');
  const audios = tracks.filter((t) => t.kind === 'audio');
  return [...overlays, ...mains, ...cues, ...voices, ...audios];
}

function computeTrackOrdinals(
  tracks: readonly TrackView[],
  visibleTrackIds: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<TrackKind, number>();
  const map = new Map<string, number>();
  for (const t of tracks) {
    if (!visibleTrackIds.has(t.id)) continue;
    const next = (counts.get(t.kind) ?? 0) + 1;
    counts.set(t.kind, next);
    map.set(t.id, next);
  }
  return map;
}

function collectTimelinePoints(
  displayTracks: readonly TrackView[],
  timings: ReadonlyMap<string, Timing>,
): TimelinePoint[] {
  return displayTracks.flatMap((t, trackIndex) =>
    t.clips.flatMap((c) => {
      const time = timings.get(c.id);
      if (!time) return [];
      const edges: TimelinePoint[] = [
        { owner: c.id, trackIndex, tick: time.range.startTick },
        { owner: c.id, trackIndex, tick: time.range.endTick },
      ];
      const cues: TimelinePoint[] = markers(c).map((m) => ({
        owner: c.id,
        trackIndex,
        tick: time.range.startTick + m.tick,
        cue: m.id,
        label: (c.title || c.id) + ' · ' + m.text,
      }));
      return [...edges, ...cues];
    }),
  );
}

function countTrackKinds(displayTracks: readonly TrackView[]): Map<TrackKind, number> {
  const map = new Map<TrackKind, number>();
  for (const t of displayTracks) map.set(t.kind, (map.get(t.kind) ?? 0) + 1);
  return map;
}

/** 计算时间轴只读派生数据：轨道显示顺序、索引映射、吸附锚点、重叠列表与分镜条视图。 */
export function useTimelineDerived(view: WorkView, revealedTrackIds: readonly string[]) {
  const timings = useMemo(
    () => new Map(view.timeline.clips.map((c) => [c.clipId, c])),
    [view.timeline.clips],
  );
  const assets = useMemo(
    () => new Map(view.work.assets.map((asset) => [asset.id, asset])),
    [view.work.assets],
  );
  const transitionEdges = useMemo(
    () => collectTransitionEdges(view.work.transitions),
    [view.work.transitions],
  );
  const allClipMap = useMemo(() => indexClipsById(view.work.tracks), [view.work.tracks]);
  const end = view.timeline.clips.reduce((max, c) => Math.max(max, c.range.endTick), 0);
  const span = Math.max(10 * TICKS_PER_SECOND, end);
  const displayTracks = useMemo(
    () => orderDisplayTracks(view.work.tracks, revealedTrackIds),
    [revealedTrackIds, view.work.tracks],
  );
  const visibleTrackIds = useMemo(() => new Set(displayTracks.map((t) => t.id)), [displayTracks]);
  const trackOrdinal = useMemo(
    () => computeTrackOrdinals(view.work.tracks, visibleTrackIds),
    [view.work.tracks, visibleTrackIds],
  );
  const points = useMemo(
    () => collectTimelinePoints(displayTracks, timings),
    [displayTracks, timings],
  );
  const kindTotals = useMemo(() => countTrackKinds(displayTracks), [displayTracks]);
  const mainTrackCount = kindTotals.get('main') ?? 0;
  const overlaps = useMemo(() => findTrackOverlaps(view), [view]);
  const mainTrack = view.work.tracks.find((track) => track.kind === 'main');
  const storyClips =
    mainTrack && mainTrack.clips.length > 0
      ? mainTrack.clips
      : view.work.tracks.flatMap((track) => track.clips);
  const transitionByToClip = useMemo(
    () => new Map(view.work.transitions.map((t) => [t.toClipId, t])),
    [view.work.transitions],
  );

  return {
    timings,
    assets,
    transitionEdges,
    allClipMap,
    end,
    span,
    displayTracks,
    trackOrdinal,
    kindTotals,
    mainTrackCount,
    points,
    overlaps,
    storyClips,
    transitionByToClip,
  };
}
