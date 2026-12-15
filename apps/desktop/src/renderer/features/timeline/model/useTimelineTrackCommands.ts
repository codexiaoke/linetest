import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { TrackKind, TransitionSpec, WorkCommand } from '@linetest/contracts';
import {
  buildAddEffectCommand,
  command,
  nextTrackMeta,
  trackRanges,
  type ClipView,
  type EffectPresetKind,
  type Send,
  type Timing,
  type WorkView,
} from '../../../shared/model';
import { buildTransitionCommand } from './timeline-seam';
import { buildResolveOverlapCommands } from './timeline-overlap';

export interface UseTimelineTrackCommandsInput {
  view: WorkView;
  baseEditable: boolean;
  timings: ReadonlyMap<string, Timing>;
  revealedTrackIds: readonly string[];
  overlapCount: number;
  send: Send;
  runBatch: (list: WorkCommand[]) => Promise<boolean>;
  select: (id: string, frame?: number) => void;
  setRevealedTrackIds: Dispatch<SetStateAction<readonly string[]>>;
}

function resolveMoveTrackKind(zone: 'overlay' | 'audio', originKind: TrackKind): TrackKind {
  if (zone === 'overlay') return 'overlay';
  return originKind === 'voice' || originKind === 'audio' ? originKind : 'audio';
}

function moveClipToNewTrack(input: {
  tracks: WorkView['work']['tracks'];
  revealedTrackIds: readonly string[];
  movedClip: ClipView;
  startTick: number;
  zone: 'overlay' | 'audio';
  send: Send;
  runBatch: (list: WorkCommand[]) => Promise<boolean>;
}): void {
  const { tracks, revealedTrackIds, movedClip, startTick, zone, send, runBatch } = input;
  const originTrack = tracks.find((t) => t.clips.some((c) => c.id === movedClip.id));
  if (!originTrack) return;
  const kind = resolveMoveTrackKind(zone, originTrack.kind);
  if (kind === 'overlay') {
    const hiddenEmpty = tracks.find(
      (t) => t.kind === 'overlay' && t.clips.length === 0 && !revealedTrackIds.includes(t.id),
    );
    if (hiddenEmpty) {
      void send(
        command({ type: 'move_clip', clipId: movedClip.id, trackId: hiddenEmpty.id, startTick }),
      );
      return;
    }
  }
  const meta = nextTrackMeta(tracks, kind, 'track-' + crypto.randomUUID().slice(0, 8));
  void runBatch([
    {
      type: 'add_track',
      track: { id: meta.id, kind: meta.kind, title: meta.title },
      index: meta.index,
    },
    { type: 'move_clip', clipId: movedClip.id, trackId: meta.id, startTick },
  ]);
}

function addOrRevealTrack(input: {
  tracks: WorkView['work']['tracks'];
  revealedTrackIds: readonly string[];
  kind: TrackKind;
  send: Send;
  setRevealedTrackIds: Dispatch<SetStateAction<readonly string[]>>;
}): void {
  const { tracks, revealedTrackIds, kind, send, setRevealedTrackIds } = input;
  const optional = kind === 'overlay' || kind === 'cue';
  const hiddenEmpty = optional
    ? tracks.find(
        (t) => t.kind === kind && t.clips.length === 0 && !revealedTrackIds.includes(t.id),
      )
    : undefined;
  if (hiddenEmpty) {
    setRevealedTrackIds((prev) => [...prev, hiddenEmpty.id]);
    return;
  }
  const meta = nextTrackMeta(tracks, kind, 'track-' + crypto.randomUUID().slice(0, 8));
  if (optional) setRevealedTrackIds((prev) => [...prev, meta.id]);
  void send(
    command({
      type: 'add_track',
      track: { id: meta.id, kind: meta.kind, title: meta.title },
      index: meta.index,
    }),
  );
}

/** 封装轨道级命令与接缝/特效施加：新增/删除轨道、拖至新轨、一键整理重叠、转场与特效落轨。 */
export function useTimelineTrackCommands(input: UseTimelineTrackCommandsInput) {
  const {
    view,
    baseEditable,
    timings,
    revealedTrackIds,
    overlapCount,
    send,
    runBatch,
    select,
    setRevealedTrackIds,
  } = input;

  const rangesForTrack = useCallback(
    (trackId: string, excludeClipId: string) => trackRanges(view, trackId, excludeClipId),
    [view],
  );

  const handleMoveToNewTrack = useCallback(
    (movedClip: ClipView, startTick: number, zone: 'overlay' | 'audio') => {
      if (!baseEditable || movedClip.locks.locked) return;
      moveClipToNewTrack({
        tracks: view.work.tracks,
        revealedTrackIds,
        movedClip,
        startTick,
        zone,
        send,
        runBatch,
      });
    },
    [baseEditable, revealedTrackIds, runBatch, send, view.work.tracks],
  );

  const handleAddTrack = useCallback(
    (kind: TrackKind) => {
      if (!baseEditable) return;
      addOrRevealTrack({
        tracks: view.work.tracks,
        revealedTrackIds,
        kind,
        send,
        setRevealedTrackIds,
      });
    },
    [baseEditable, revealedTrackIds, send, setRevealedTrackIds, view.work.tracks],
  );

  const handleRemoveTrack = useCallback(
    (trackId: string) => {
      setRevealedTrackIds((prev) => prev.filter((id) => id !== trackId));
      void send(command({ type: 'remove_track', trackId }));
    },
    [send, setRevealedTrackIds],
  );

  const handleResolveOverlaps = useCallback(async () => {
    if (!baseEditable || !overlapCount) return;
    await runBatch(buildResolveOverlapCommands(view));
  }, [baseEditable, overlapCount, runBatch, view]);

  const applyTransitionToSeam = useCallback(
    (fromClipId: string, toClipId: string, kind: TransitionSpec['kind']) => {
      if (!baseEditable) return;
      void send(command(buildTransitionCommand({ view, timings, fromClipId, toClipId, kind })));
    },
    [baseEditable, send, timings, view],
  );

  const handleDropEffect = useCallback(
    (targetClip: ClipView, kind: EffectPresetKind) => {
      if (!baseEditable || targetClip.locks.locked) return;
      select(targetClip.id);
      void send(command(buildAddEffectCommand(kind, targetClip, crypto.randomUUID())));
    },
    [baseEditable, select, send],
  );

  return {
    rangesForTrack,
    handleMoveToNewTrack,
    handleAddTrack,
    handleRemoveTrack,
    handleResolveOverlaps,
    applyTransitionToSeam,
    handleDropEffect,
  };
}
