import { Button, DropdownMenu, Icon, isShortcutReserved, Select, Slider } from '../../shared/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import { Cancel01Icon, MagnetIcon, PlusSignIcon, TimelineIcon } from '@hugeicons/core-free-icons';
import {
  createMediaClip,
  TICKS_PER_SECOND,
  type EffectSpec,
  type TrackKind,
} from '@linetest/contracts';
import {
  activeTake,
  buildAddEffectCommand,
  buildElementClip,
  clearActiveTimelineDrag,
  command,
  findTrackOverlaps,
  insertClipNonOverlapping,
  markers,
  nextTrackMeta,
  peekActiveTimelineDrag,
  readTimelineDrag,
  resolveNonOverlappingStart,
  tickFrame,
  TRACK_KIND_TITLES,
  trackRanges,
  TRANSITIONS,
  type ClipView,
  type Send,
  type TimelineDragPayload,
  type WorkView,
} from '../../shared/model';

import { useCaptureEvents } from '../../shared/state';
import s from './TimelinePanel.module.css';
import { ClipStrip, type TimelinePoint } from './ClipStrip';
import { TimeRuler } from './TimeRuler';
import { attachAnchor, splitAt } from './timeline-snap';

const ADD_TRACK_KINDS: readonly TrackKind[] = ['overlay', 'voice', 'audio', 'main', 'cue'];
const MIN_ZOOM = 1;
const MAX_ZOOM = 16;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame?: number) => void;
  send: Send;
}

interface DropPreview {
  trackId: string;
  startTick: number;
  durationTicks: number;
}

/** 无限可扩展语义轨道共用同一整数刻度标尺，支持拖放落轨、自动建轨与同轨防重叠。 */
export function TimelinePanel({ view, clip, tick, seek, select, send }: Props) {
  const [zoom, setZoom] = useState(1),
    [snapEnabled, setSnapEnabled] = useState(true),
    [anchorKey, setAnchorKey] = useState(''),
    [dropPreview, setDropPreview] = useState<DropPreview | null>(null);
  const span = Math.max(10 * TICKS_PER_SECOND, ...view.timeline.clips.map((c) => c.range.endTick));
  const timings = useMemo(
    () => new Map(view.timeline.clips.map((c) => [c.clipId, c])),
    [view.timeline],
  );
  const assets = useMemo(
    () => new Map(view.work.assets.map((asset) => [asset.id, asset])),
    [view.work.assets],
  );
  const payload = clip && activeTake(clip)?.payload;
  const asset = payload?.kind === 'media' ? assets.get(payload.assetId) : undefined;
  const selectedAssets = useMemo(() => (asset ? [asset] : []), [asset]);
  const events = useCaptureEvents(selectedAssets);
  const idleCount = asset ? events.get(asset.id)?.idleSpans.length : 0;
  /** 专业剪辑台视觉堆叠顺序：上方为叠加层（后建的图层越靠上），中间为主画，下方为提示/旁白/音频。 */
  const displayTracks = useMemo(() => {
    const overlays = view.work.tracks.filter((t) => t.kind === 'overlay').reverse();
    const mains = view.work.tracks.filter((t) => t.kind === 'main');
    const cues = view.work.tracks.filter((t) => t.kind === 'cue');
    const voices = view.work.tracks.filter((t) => t.kind === 'voice');
    const audios = view.work.tracks.filter((t) => t.kind === 'audio');
    return [...overlays, ...mains, ...cues, ...voices, ...audios];
  }, [view.work.tracks]);
  const trackOrdinal = useMemo(() => {
    const counts = new Map<TrackKind, number>();
    const map = new Map<string, number>();
    for (const t of view.work.tracks) {
      const next = (counts.get(t.kind) ?? 0) + 1;
      counts.set(t.kind, next);
      map.set(t.id, next);
    }
    return map;
  }, [view.work.tracks]);
  const points = useMemo<TimelinePoint[]>(
    () =>
      displayTracks.flatMap((t, trackIndex) =>
        t.clips.flatMap((c) => {
          const time = timings.get(c.id);
          if (!time) return [];
          return [
            { owner: c.id, trackIndex, tick: time.range.startTick },
            { owner: c.id, trackIndex, tick: time.range.endTick },
            ...markers(c).map((m) => ({
              owner: c.id,
              trackIndex,
              tick: time.range.startTick + m.tick,
              cue: m.id,
              label: (c.title || c.id) + ' · ' + m.text,
            })),
          ];
        }),
      ),
    [displayTracks, timings],
  );
  const anchors = points.flatMap((p) =>
    p.owner !== clip?.id && p.cue && p.label
      ? [{ targetClipId: p.owner, cueId: p.cue, label: p.label }]
      : [],
  );
  const selectedAnchor =
    anchors.find((a) => JSON.stringify([a.targetClipId, a.cueId]) === anchorKey) ?? anchors[0];
  const baseEditable = view.status === 'base';
  const editable = baseEditable && clip && !clip.locks.locked,
    range = clip && timings.get(clip.id)?.range;
  const overlaps = useMemo(() => findTrackOverlaps(view), [view]);
  const mainTrackCount = view.work.tracks.filter((t) => t.kind === 'main').length;
  const kindTotals = useMemo(() => {
    const map = new Map<TrackKind, number>();
    for (const t of view.work.tracks) map.set(t.kind, (map.get(t.kind) ?? 0) + 1);
    return map;
  }, [view.work.tracks]);

  const scroller = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef<number | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useLayoutEffect(() => {
    if (pendingScroll.current !== null && scroller.current) {
      scroller.current.scrollLeft = pendingScroll.current;
      pendingScroll.current = null;
    }
  }, [zoom]);

  // 时间轴区域支持 ⌘/Ctrl/Option + 滚轮与触控板双指捏合缩放，以指针所在时间点为锚点保持不漂移。
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
      e.preventDefault();
      const prev = zoomRef.current;
      const factor = Math.exp(-e.deltaY * 0.004);
      const next = clampZoom(prev * factor);
      if (next === prev) return;
      const surfaceEl = surface.current;
      const rect = el.getBoundingClientRect();
      const labelWidth = surfaceEl ? surfaceEl.offsetLeft : 0;
      const pointerInTrack = Math.max(0, e.clientX - rect.left - labelWidth);
      const ratio = (el.scrollLeft + pointerInTrack) / Math.max(1, el.scrollWidth - labelWidth);
      const nextTrackWidth = Math.max(1, el.clientWidth * next - labelWidth);
      pendingScroll.current = Math.max(0, ratio * nextTrackWidth - pointerInTrack);
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ⌘/Ctrl + +/-/0 快捷缩放时间轴。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || isShortcutReserved(e)) return;
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setZoom((z) => clampZoom(z * 1.25));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom((z) => clampZoom(z / 1.25));
      } else if (e.key === '0') {
        e.preventDefault();
        setZoom(MIN_ZOOM);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const scrub = useDrag(
    ({ xy: [x] }) => {
      const box = surface.current?.getBoundingClientRect();
      if (box?.width) seek(tickFrame(((x - box.left) * span) / box.width, view.work.fps));
    },
    { pointer: { keys: false } },
  );

  const rangesForTrack = useCallback(
    (trackId: string, excludeClipId: string) => trackRanges(view, trackId, excludeClipId),
    [view],
  );

  const clientXToTick = useCallback(
    (clientX: number, durationTicks: number): number => {
      const box = surface.current?.getBoundingClientRect();
      if (!box?.width) return tick;
      const raw = Math.max(0, Math.round(((clientX - box.left) * span) / box.width));
      if (!snapEnabled) return raw;
      const tolerance = (7 * span) / box.width;
      const snapTargets = [tick, ...points.map((p) => p.tick)];
      let best = raw;
      let dist = Infinity;
      for (const target of snapTargets) {
        for (const candidate of [target, target - durationTicks]) {
          const delta = Math.abs(candidate - raw);
          if (candidate >= 0 && delta <= tolerance && delta < dist) {
            best = candidate;
            dist = delta;
          }
        }
      }
      return Math.max(0, best);
    },
    [points, snapEnabled, span, tick],
  );

  const handleAddTrack = useCallback(
    (kind: TrackKind) => {
      if (!baseEditable) return;
      const meta = nextTrackMeta(
        view.work.tracks,
        kind,
        'track-' + crypto.randomUUID().slice(0, 8),
      );
      void send(
        command({
          type: 'add_track',
          track: { id: meta.id, kind: meta.kind, title: meta.title },
          index: meta.index,
        }),
      );
    },
    [baseEditable, send, view.work.tracks],
  );

  const buildClipFromDrop = useCallback(
    (dropped: TimelineDragPayload, startTick: number) => {
      if (dropped.kind === 'primitive') {
        return buildElementClip(dropped.clipKind, startTick, crypto.randomUUID());
      }
      if (dropped.kind === 'asset') {
        const record = assets.get(dropped.assetId);
        if (!record) return undefined;
        return createMediaClip(
          record,
          dropped.title,
          startTick,
          crypto.randomUUID(),
          crypto.randomUUID(),
        );
      }
      return undefined;
    },
    [assets],
  );

  const handleLaneDrop = useCallback(
    (e: React.DragEvent, targetTrackId: string | '__new_overlay__' | '__new_audio__') => {
      setDropPreview(null);
      if (!baseEditable) return;
      const dropped = readTimelineDrag(e.dataTransfer);
      if (!dropped || (dropped.kind !== 'asset' && dropped.kind !== 'primitive')) return;
      e.preventDefault();
      clearActiveTimelineDrag();
      const dropTick = clientXToTick(e.clientX, dropped.durationTicks);
      if (targetTrackId === '__new_overlay__' || targetTrackId === '__new_audio__') {
        const newKind: TrackKind =
          targetTrackId === '__new_overlay__'
            ? 'overlay'
            : dropped.preferredTrackKind === 'voice' || dropped.preferredTrackKind === 'audio'
              ? dropped.preferredTrackKind
              : 'audio';
        const meta = nextTrackMeta(
          view.work.tracks,
          newKind,
          'track-' + crypto.randomUUID().slice(0, 8),
        );
        const createdClip = buildClipFromDrop(dropped, dropTick);
        if (!createdClip) return;
        void (async () => {
          const ok = await send(
            command({
              type: 'add_track',
              track: { id: meta.id, kind: meta.kind, title: meta.title },
              index: meta.index,
            }),
          );
          if (ok) {
            await send(command({ type: 'add_clip', trackId: meta.id, clip: createdClip }));
            select(createdClip.id, tickFrame(dropTick, view.work.fps));
          }
        })();
        return;
      }
      const targetTrack = view.work.tracks.find((t) => t.id === targetTrackId);
      const preferredKind = targetTrack?.kind ?? dropped.preferredTrackKind;
      void insertClipNonOverlapping(
        view,
        send,
        preferredKind,
        dropTick,
        dropped.durationTicks,
        (resolvedStart) => {
          const built = buildClipFromDrop(dropped, resolvedStart);
          if (!built) throw new Error('拖拽素材已不存在');
          return built;
        },
        targetTrackId,
      );
    },
    [baseEditable, buildClipFromDrop, clientXToTick, select, send, view],
  );

  const handleDropEffect = useCallback(
    (targetClip: ClipView, kind: EffectSpec['kind']) => {
      if (!baseEditable || targetClip.locks.locked) return;
      select(targetClip.id);
      void send(command(buildAddEffectCommand(kind, targetClip, crypto.randomUUID())));
    },
    [baseEditable, select, send],
  );

  const handleDropTransition = useCallback(
    (targetClip: ClipView, kind: keyof typeof TRANSITIONS) => {
      if (!baseEditable || targetClip.locks.locked) return;
      const from = timings.get(targetClip.id);
      if (!from) return;
      const sameTrack = view.timeline.clips
        .filter((c) => c.trackId === from.trackId)
        .sort((a, b) => a.range.startTick - b.range.startTick);
      const next = sameTrack[sameTrack.indexOf(from) + 1];
      if (!next || next.range.startTick > from.range.endTick) return;
      const nextClip = view.work.tracks
        .find((t) => t.id === next.trackId)
        ?.clips.find((c) => c.id === next.clipId);
      if (nextClip?.locks.locked) return;
      select(targetClip.id);
      void send(
        command({
          type: 'add_transition',
          transition: {
            id: crypto.randomUUID(),
            kind,
            fromClipId: from.clipId,
            toClipId: next.clipId,
            durationTicks:
              kind === 'cut'
                ? 0
                : Math.min(
                    30000,
                    from.range.endTick - from.range.startTick,
                    next.range.endTick - next.range.startTick,
                  ),
          },
        }),
      );
    },
    [baseEditable, select, send, timings, view.timeline.clips, view.work.tracks],
  );

  const handleMoveToNewTrack = useCallback(
    (movedClip: ClipView, startTick: number, zone: 'overlay' | 'audio') => {
      if (!baseEditable || movedClip.locks.locked) return;
      const originTrack = view.work.tracks.find((t) => t.clips.some((c) => c.id === movedClip.id));
      if (!originTrack) return;
      // 向上拖入顶部区域始终新建叠加轨；向下拖入底部区域保留旁白/音频语义（其他类型建音频轨）。
      const kind: TrackKind =
        zone === 'overlay'
          ? 'overlay'
          : originTrack.kind === 'voice' || originTrack.kind === 'audio'
            ? originTrack.kind
            : 'audio';
      const meta = nextTrackMeta(
        view.work.tracks,
        kind,
        'track-' + crypto.randomUUID().slice(0, 8),
      );
      void (async () => {
        const ok = await send(
          command({
            type: 'add_track',
            track: { id: meta.id, kind: meta.kind, title: meta.title },
            index: meta.index,
          }),
        );
        if (ok) {
          await send(
            command({
              type: 'move_clip',
              clipId: movedClip.id,
              trackId: meta.id,
              startTick,
            }),
          );
        }
      })();
    },
    [baseEditable, send, view.work.tracks],
  );

  /** 一键整理历史遗留的同轨重叠片段：主画轨顺延避让，其他轨自动分流到空闲或新建同类轨。 */
  const handleResolveOverlaps = useCallback(async () => {
    if (!baseEditable || !overlaps.length) return;
    const occupiedByTrack = new Map<string, { startTick: number; endTick: number }[]>();
    const trackList = view.work.tracks.map((t) => ({ id: t.id, kind: t.kind, title: t.title }));
    for (const track of view.work.tracks) {
      occupiedByTrack.set(track.id, []);
    }
    for (const track of view.work.tracks) {
      const items = view.timeline.clips
        .filter((c) => c.trackId === track.id)
        .sort((a, b) => a.range.startTick - b.range.startTick || a.range.endTick - b.range.endTick);
      for (const item of items) {
        const list = occupiedByTrack.get(track.id) ?? [];
        const duration = item.range.endTick - item.range.startTick;
        const collides = list.some(
          (r) => item.range.startTick < r.endTick && r.startTick < item.range.endTick,
        );
        if (!collides) {
          list.push(item.range);
          continue;
        }
        const rawClip = track.clips.find((c) => c.id === item.clipId);
        if (!rawClip || rawClip.locks.locked) {
          list.push(item.range);
          continue;
        }
        if (track.kind === 'main') {
          const nextStart = resolveNonOverlappingStart(list, item.range.startTick, duration);
          await send(
            command({
              type: 'move_clip',
              clipId: item.clipId,
              trackId: track.id,
              startTick: nextStart,
            }),
          );
          list.push({ startTick: nextStart, endTick: nextStart + duration });
          continue;
        }
        let targetId: string | undefined;
        for (const candidate of trackList) {
          if (candidate.kind !== track.kind || candidate.id === track.id) continue;
          const candidateRanges = occupiedByTrack.get(candidate.id) ?? [];
          if (
            !candidateRanges.some(
              (r) => item.range.startTick < r.endTick && r.startTick < item.range.endTick,
            )
          ) {
            targetId = candidate.id;
            break;
          }
        }
        if (!targetId) {
          const id = 'track-' + crypto.randomUUID().slice(0, 8);
          const count = trackList.filter((t) => t.kind === track.kind).length + 1;
          const title = TRACK_KIND_TITLES[track.kind] + ' ' + count;
          const lastIdx = trackList.map((t) => t.kind).lastIndexOf(track.kind);
          const insertIdx = lastIdx >= 0 ? lastIdx + 1 : trackList.length;
          const ok = await send(
            command({
              type: 'add_track',
              track: { id, kind: track.kind, title },
              index: insertIdx,
            }),
          );
          if (!ok) continue;
          trackList.splice(insertIdx, 0, { id, kind: track.kind, title });
          occupiedByTrack.set(id, []);
          targetId = id;
        }
        await send(
          command({
            type: 'move_clip',
            clipId: item.clipId,
            trackId: targetId,
            startTick: item.range.startTick,
          }),
        );
        occupiedByTrack.get(targetId)?.push(item.range);
      }
    }
  }, [baseEditable, overlaps.length, send, view.timeline.clips, view.work.tracks]);

  return (
    <section className={s.timeline} aria-label="多轨语义时间轴">
      <header>
        <h2 title="时间轴" aria-label="时间轴">
          <Icon icon={TimelineIcon} />
        </h2>
        {clip && (
          <div className={s.actions} role="group" aria-label="片段操作">
            <Button
              disabled={!editable || !range || tick <= range.startTick || tick >= range.endTick}
              onClick={() => clip && void send(splitAt(clip.id, tick, crypto.randomUUID()))}
            >
              切分
            </Button>
            {Boolean(idleCount) && (
              <Button
                size="xs"
                disabled={!editable || clip.locks.elementIds.length > 0}
                onClick={() => void send({ type: 'trim_capture_idles', clipId: clip.id })}
              >
                裁剪等待 ({idleCount})
              </Button>
            )}
            <Select
              aria-label="词锚点"
              disabled={!editable || !anchors.length}
              value={
                selectedAnchor
                  ? JSON.stringify([selectedAnchor.targetClipId, selectedAnchor.cueId])
                  : ''
              }
              onChange={setAnchorKey}
              options={
                anchors.length
                  ? anchors.map((a) => ({
                      value: JSON.stringify([a.targetClipId, a.cueId]),
                      label: a.label,
                    }))
                  : [{ value: '', label: '暂无词锚点' }]
              }
            />
            <Button
              disabled={!editable || !selectedAnchor}
              onClick={() =>
                clip &&
                selectedAnchor &&
                void send(attachAnchor(clip.id, selectedAnchor.targetClipId, selectedAnchor.cueId))
              }
            >
              挂靠
            </Button>
            <Button
              disabled={!editable}
              onClick={() => clip && void send(command({ type: 'remove_clip', clipId: clip.id }))}
            >
              删除
            </Button>
          </div>
        )}
        <div className={s.zoom}>
          {overlaps.length > 0 && baseEditable && (
            <Button
              size="xs"
              variant="subtle"
              title="将同轨重叠的片段自动错开或分流至新轨道"
              onClick={() => void handleResolveOverlaps()}
            >
              整理重叠 ({overlaps.length})
            </Button>
          )}
          <Button
            size="xs"
            aria-pressed={snapEnabled}
            title="吸附到片段边缘和词节点"
            onClick={() => setSnapEnabled(!snapEnabled)}
          >
            <Icon icon={MagnetIcon} size={14} />
            吸附
          </Button>
          <span>缩放</span>
          <Slider
            aria-label="时间轴缩放"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.25}
            value={zoom}
            onChange={setZoom}
          />
        </div>
      </header>
      <div ref={scroller} className={s.scroller}>
        <div className={s.sheet} style={{ width: zoom * 100 + '%' }}>
          <div className={s.labels}>
            <div className={s.labelHead}>
              <small>轨道</small>
              {baseEditable && (
                <DropdownMenu
                  label="新增轨道"
                  items={ADD_TRACK_KINDS.map((kind) => ({
                    label: '新增' + TRACK_KIND_TITLES[kind] + '轨',
                    icon: PlusSignIcon,
                    run: () => handleAddTrack(kind),
                  }))}
                />
              )}
            </div>
            <div className={s.topDropSpacer} aria-hidden="true" />
            {displayTracks.map((track) => {
              const idx = trackOrdinal.get(track.id) ?? 1;
              const showIndex = (kindTotals.get(track.kind) ?? 1) > 1;
              const canRemove =
                baseEditable &&
                track.clips.length === 0 &&
                (track.kind !== 'main' || mainTrackCount > 1);
              return (
                <div className={s.trackHeader} key={track.id} data-kind={track.kind}>
                  <strong title={track.title}>
                    {TRACK_KIND_TITLES[track.kind]}
                    {showIndex ? ' ' + idx : ''}
                  </strong>
                  {canRemove && (
                    <Button
                      iconOnly
                      className={s.removeTrackBtn}
                      aria-label={'删除空轨道：' + track.title}
                      title="删除空轨道"
                      onClick={() =>
                        void send(command({ type: 'remove_track', trackId: track.id }))
                      }
                    >
                      <Icon icon={Cancel01Icon} size={11} />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          <div ref={surface} className={s.surface} data-timeline-surface="">
            <TimeRuler span={span} zoom={zoom} drag={scrub()} />
            <div
              className={s.topDropZone}
              data-new-track-drop="overlay"
              data-kind="overlay"
              data-drop-active={dropPreview?.trackId === '__new_overlay__' || undefined}
              onDragOver={(e) => {
                if (!baseEditable) return;
                const active = peekActiveTimelineDrag();
                if (!active || (active.kind !== 'asset' && active.kind !== 'primitive')) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                const startTick = clientXToTick(e.clientX, active.durationTicks);
                setDropPreview({
                  trackId: '__new_overlay__',
                  startTick,
                  durationTicks: active.durationTicks,
                });
              }}
              onDragLeave={() =>
                setDropPreview((cur) => (cur?.trackId === '__new_overlay__' ? null : cur))
              }
              onDrop={(e) => handleLaneDrop(e, '__new_overlay__')}
            >
              {dropPreview?.trackId === '__new_overlay__' && (
                <div
                  className={s.dropGhost}
                  style={{
                    left: (100 * dropPreview.startTick) / span + '%',
                    width: (100 * dropPreview.durationTicks) / span + '%',
                  }}
                />
              )}
            </div>
            {displayTracks.map((track, trackIndex) => {
              const preview = dropPreview?.trackId === track.id ? dropPreview : undefined;
              return (
                <div
                  className={s.lane}
                  key={track.id}
                  data-track={track.id}
                  data-kind={track.kind}
                  data-drop-active={Boolean(preview) || undefined}
                  onDragOver={(e) => {
                    if (!baseEditable) return;
                    const active = peekActiveTimelineDrag();
                    if (!active || (active.kind !== 'asset' && active.kind !== 'primitive')) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    const startTick = clientXToTick(e.clientX, active.durationTicks);
                    setDropPreview({
                      trackId: track.id,
                      startTick,
                      durationTicks: active.durationTicks,
                    });
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDropPreview((cur) => (cur?.trackId === track.id ? null : cur));
                    }
                  }}
                  onDrop={(e) => handleLaneDrop(e, track.id)}
                >
                  {track.clips.map((c) => {
                    const t = timings.get(c.id);
                    const clipPayload = activeTake(c)?.payload;
                    const clipAsset =
                      (track.kind === 'audio' || track.kind === 'voice') &&
                      (clipPayload?.kind === 'media' || clipPayload?.kind === 'narration') &&
                      clipPayload.assetId
                        ? assets.get(clipPayload.assetId)
                        : undefined;
                    return (
                      t && (
                        <ClipStrip
                          key={c.id}
                          clip={c}
                          audioAsset={clipAsset}
                          timing={t}
                          duration={span}
                          points={points}
                          trackIndex={trackIndex}
                          snapEnabled={snapEnabled}
                          anchorLost={view.timeline.unresolved.some((u) => u.clipId === c.id)}
                          editable={baseEditable}
                          selected={c.id === clip?.id}
                          select={select}
                          send={send}
                          rangesForTrack={rangesForTrack}
                          onDropEffect={handleDropEffect}
                          onDropTransition={handleDropTransition}
                          onMoveToNewTrack={handleMoveToNewTrack}
                        />
                      )
                    );
                  })}
                  {preview && (
                    <div
                      className={s.dropGhost}
                      style={{
                        left: (100 * preview.startTick) / span + '%',
                        width: (100 * preview.durationTicks) / span + '%',
                      }}
                    />
                  )}
                  {view.work.transitions.map((t) => {
                    const to = timings.get(t.toClipId);
                    return (
                      to?.trackId === track.id && (
                        <span
                          key={t.id}
                          className={s.transition}
                          style={{ left: (100 * to.range.startTick) / span + '%' }}
                        >
                          {TRANSITIONS[t.kind]}
                        </span>
                      )
                    );
                  })}
                </div>
              );
            })}
            <div
              className={s.bottomDropZone}
              data-new-track-drop="audio"
              data-kind="audio"
              data-drop-active={dropPreview?.trackId === '__new_audio__' || undefined}
              onDragOver={(e) => {
                if (!baseEditable) return;
                const active = peekActiveTimelineDrag();
                if (!active || (active.kind !== 'asset' && active.kind !== 'primitive')) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                const startTick = clientXToTick(e.clientX, active.durationTicks);
                setDropPreview({
                  trackId: '__new_audio__',
                  startTick,
                  durationTicks: active.durationTicks,
                });
              }}
              onDragLeave={() =>
                setDropPreview((cur) => (cur?.trackId === '__new_audio__' ? null : cur))
              }
              onDrop={(e) => handleLaneDrop(e, '__new_audio__')}
            >
              {dropPreview?.trackId === '__new_audio__' && (
                <div
                  className={s.dropGhost}
                  style={{
                    left: (100 * dropPreview.startTick) / span + '%',
                    width: (100 * dropPreview.durationTicks) / span + '%',
                  }}
                />
              )}
            </div>
            <div className={s.head} style={{ left: (100 * tick) / span + '%' }}>
              <Button {...scrub()} aria-label="拖动播放头" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
