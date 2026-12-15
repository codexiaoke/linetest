import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown01Icon,
  Cancel01Icon,
  HeadphonesIcon,
  LockIcon,
  MagnetIcon,
  PlusSignIcon,
  SquareUnlock02Icon,
  TimelineIcon,
  VolumeHighIcon,
  VolumeMute02Icon,
} from '@hugeicons/core-free-icons';
import { useDrag } from '@use-gesture/react';
import {
  Badge,
  Button,
  DropdownMenu,
  Icon,
  Select,
  Slider,
  TransitionGlyph,
  isShortcutReserved,
} from '../../shared/ui';
import popup from '../../shared/ui/Popup.module.css';
import { usePopup } from '../../shared/ui/usePopup';
import {
  createMediaClip,
  participatesInMix,
  promptReferenceLabel,
  TICKS_PER_SECOND,
  type TickRange,
  type TrackKind,
  type TransitionSpec,
  type WorkCommand,
} from '@linetest/contracts';
import {
  type Audition,
  type ClipView,
  type EffectPresetKind,
  type Send,
  type TimelineDragPayload,
  type TrackView,
  type WorkView,
  activeTake,
  buildAddEffectCommand,
  buildCosmicWidgetClip,
  buildElementClip,
  clearActiveTimelineDrag,
  command,
  commands,
  DirectorComposerContext,
  findTrackOverlaps,
  insertClipNonOverlapping,
  markers,
  nextTrackMeta,
  peekActiveTimelineDrag,
  readTimelineDrag,
  resolveNonOverlappingStart,
  sourceText,
  tickFrame,
  TRACK_KIND_TITLES,
  trackRanges,
  TRANSITIONS,
} from '../../shared/model';
import { ClipStrip, type TimelinePoint } from './ClipStrip';
import { TimeRuler } from './TimeRuler';
import {
  buildBatchDeleteCommands,
  buildBatchLockCommands,
  buildBatchMoveCommands,
  buildPasteCommands,
  copySelection,
  rangeSelectClipIds,
  type CopiedClip,
} from './timeline-batch';
import { detachAnchor, splitAt } from './timeline-snap';
import { TimelineContextMenu, type ContextMenuAction } from './TimelineContextMenu';
import s from './TimelinePanel.module.css';

const MIN_ZOOM = 1;
const MAX_ZOOM = 16;
const ADD_TRACK_KINDS: readonly TrackKind[] = ['overlay', 'voice', 'audio', 'cue'];

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function ClipMetaPopover({
  clip,
  send,
  editable,
}: {
  clip: ClipView;
  send: Send;
  editable: boolean;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const payload = activeTake(clip)?.payload;
  const elementIds = new Set([
    ...clip.locks.elementIds,
    ...(payload?.kind === 'primitive_scene' ? payload.objects.map((o) => o.id) : []),
  ]);
  if (!clip.provenance.length && !elementIds.size) return null;
  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        variant="subtle"
        aria-expanded={open}
        aria-label="片段详情与元素锁"
        title="查看来源信息并管理元素级定稿锁"
        onClick={() => setOpen(!open)}
      >
        {clip.locks.elementIds.length > 0
          ? `已定稿 ${clip.locks.elementIds.length} 项`
          : '片段详情'}
        <Icon icon={ArrowDown01Icon} size={11} />
      </Button>
      {open && (
        <div
          ref={panel}
          className={popup.popup + ' ' + s.clipMetaPopup}
          popover="manual"
          role="group"
          aria-label="片段出处与元素锁详情"
        >
          <div className={s.clipMetaSection}>
            <strong>出处绑定</strong>
            {!clip.provenance.length && <small>暂无出处记录</small>}
            {clip.provenance.map((item) => (
              <p key={item.id}>{sourceText(item.source)}</p>
            ))}
          </div>
          {elementIds.size > 0 && (
            <div className={s.clipMetaSection}>
              <strong>元素定稿锁</strong>
              <div className={s.elementLockList}>
                {Array.from(elementIds, (id) => {
                  const locked = clip.locks.elementIds.includes(id);
                  return (
                    <Button
                      key={id}
                      size="xs"
                      variant="subtle"
                      disabled={!editable}
                      onClick={() =>
                        void send(
                          command({
                            type: locked ? 'unlock_clip' : 'lock_clip',
                            clipId: clip.id,
                            elementId: id,
                          }),
                        )
                      }
                    >
                      <Icon icon={locked ? SquareUnlock02Icon : LockIcon} size={11} />
                      {id} · {locked ? '取消定稿' : '这个元素满意，定稿'}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

interface Props {
  hasMessages?: boolean;
  /** 默认展开多轨时间轴；支持一键收起为精简分镜故事条。 */
  expanded?: boolean;
  onToggleExpand?: () => void;
  audition: Audition;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  seek: (frame: number) => void;
  /** 循环试看转场切点区间（[startFrame, endFrame]），点击转场徽章直接播放。 */
  playLoop?: (startFrame: number, endFrame: number) => void;
  select: (id: string, frame?: number) => void;
  onOpenClipSource?: (clip: ClipView) => void;
  send: Send;
}

interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DropPreview {
  trackId: string;
  startTick: number;
  durationTicks: number;
}

interface TransitionDropPreview {
  trackId: string;
  fromClipId: string;
  toClipId: string;
  seamTick: number;
  kind: TransitionSpec['kind'];
}

function isLaneDropPayload(
  payload: TimelineDragPayload | undefined,
): payload is Extract<
  TimelineDragPayload,
  { kind: 'asset' | 'primitive' | 'cosmic_widget' | 'scene_template' | 'bgm_preset' | 'sfx_preset' }
> {
  return (
    payload !== undefined &&
    (payload.kind === 'asset' ||
      payload.kind === 'primitive' ||
      payload.kind === 'cosmic_widget' ||
      payload.kind === 'scene_template' ||
      payload.kind === 'bgm_preset' ||
      payload.kind === 'sfx_preset')
  );
}

type TimelineMenuState =
  | { kind: 'clip'; id: string; x: number; y: number }
  | { kind: 'transition'; transitionId: string; x: number; y: number };

function TrackAudioControls({
  track,
  audition,
  toggleAudition,
  editable,
  send,
}: {
  track: TrackView;
  audition: Audition;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  editable: boolean;
  send: Send;
}) {
  const gainId = useId();
  const local = audition.get(track.id);
  const gainDb = track.gainDb ?? 0;
  const gainTitle = '轨道增益：' + track.title;
  const gainLabel = (gainDb > 0 ? '+' : '') + gainDb + 'dB';
  function setGain(nextGainDb: number) {
    void send(command({ type: 'set_track_audio', trackId: track.id, gainDb: nextGainDb }));
  }

  const muted = Boolean(local?.muted);
  const solo = Boolean(local?.solo);

  return (
    <div className={s.trackMixer}>
      <Button
        size="xs"
        iconOnly
        aria-label={'静音轨道：' + track.title}
        aria-pressed={muted}
        title={muted ? '取消静音（仅试听，不影响成片）' : '静音此轨（仅试听，不影响成片）'}
        onClick={() => toggleAudition(track.id, 'muted')}
      >
        <Icon icon={muted ? VolumeMute02Icon : VolumeHighIcon} size={12} />
      </Button>
      <Button
        size="xs"
        iconOnly
        aria-label={'独奏轨道：' + track.title}
        aria-pressed={solo}
        title={solo ? '取消只听此轨（仅试听，不影响成片）' : '只听这一轨（仅试听，不影响成片）'}
        onClick={() => toggleAudition(track.id, 'solo')}
      >
        <Icon icon={HeadphonesIcon} size={12} />
      </Button>
      <Button
        size="xs"
        className={s.trackGain}
        data-adjusted={gainDb !== 0}
        aria-label={gainTitle + '（' + gainLabel + '）'}
        title="调节轨道音量，双击归零"
        disabled={!editable}
        popoverTarget={editable ? gainId : undefined}
        onDoubleClick={() => {
          if (editable && gainDb !== 0) setGain(0);
        }}
      >
        {gainLabel}
      </Button>
      {editable && (
        <div
          className={s.trackGainPopover}
          id={gainId}
          popover="auto"
          role="group"
          aria-label={gainTitle}
        >
          <div className={s.trackGainReadout}>
            <span>轨道增益</span>
            <span>{gainLabel}</span>
          </div>
          <Slider
            aria-label={gainTitle}
            min={-24}
            max={12}
            step={0.5}
            value={Math.max(-24, Math.min(12, gainDb))}
            onChange={setGain}
          />
        </div>
      )}
      {track.muted && <small title="成片中该轨道已静音">成片静音</small>}
      {track.solo && <small title="成片中该轨道已独奏">成片独奏</small>}
    </div>
  );
}

function clipReference(clip: ClipView) {
  const ref = { kind: 'clip' as const, clipId: clip.id };
  return { ...ref, label: promptReferenceLabel(ref, clip.title || clip.id) };
}

/** 融合对话引用与高频微调的多轨时间轴：支持拖动/裁切/切分/复制粘贴/删除/吸附/轨道增益，同时保留定稿锁与导演引用。 */
export function TimelinePanel({
  hasMessages = false,
  expanded = true,
  onToggleExpand,
  view,
  clip,
  tick,
  seek,
  playLoop,
  select,
  onOpenClipSource,
  send,
  audition,
  toggleAudition,
}: Props) {
  const [zoom, setZoom] = useState(1),
    [snapEnabled, setSnapEnabled] = useState(true),
    [multiIds, setMultiIds] = useState<readonly string[]>([]),
    [marquee, setMarquee] = useState<MarqueeRect | null>(null),
    [contextMenu, setContextMenu] = useState<TimelineMenuState | null>(null),
    [selection, setSelection] = useState<TickRange>(),
    [clipboard, setClipboard] = useState<readonly CopiedClip[]>([]),
    [groupDeltaTicks, setGroupDeltaTicks] = useState<number | null>(null),
    [revealedTrackIds, setRevealedTrackIds] = useState<readonly string[]>([]),
    [dropPreview, setDropPreview] = useState<DropPreview | null>(null),
    [transitionPreview, setTransitionPreview] = useState<TransitionDropPreview | null>(null);

  const timings = useMemo(
    () => new Map(view.timeline.clips.map((c) => [c.clipId, c])),
    [view.timeline.clips],
  );
  const assets = useMemo(
    () => new Map(view.work.assets.map((asset) => [asset.id, asset])),
    [view.work.assets],
  );
  const transitionEdges = useMemo(() => {
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const t of view.work.transitions) {
      outgoing.add(t.fromClipId);
      incoming.add(t.toClipId);
    }
    return { incoming, outgoing };
  }, [view.work.transitions]);
  const allClipMap = useMemo(() => {
    const map = new Map<string, ClipView>();
    for (const track of view.work.tracks) {
      for (const c of track.clips) map.set(c.id, c);
    }
    return map;
  }, [view.work.tracks]);

  const end = view.timeline.clips.reduce((max, c) => Math.max(max, c.range.endTick), 0);
  const span = Math.max(10 * TICKS_PER_SECOND, end);
  // 标尺有最短展示宽度，选区不能越过实际片尾，也不能把过期区间传给导演。
  const range = selection && selection.endTick <= end ? selection : undefined;
  // 试看或接受后片长可能先缩短再恢复，彻底丢弃越界选区，避免旧引用重新挂回草稿。
  if (selection && !range) setSelection(undefined);

  // 有效多选集合过滤已不存在的片段，并在多选为空时回退到单选 clip。
  const selectedIds = useMemo(() => {
    const valid = multiIds.filter((id) => allClipMap.has(id));
    if (valid.length > 0) return new Set(valid);
    return clip && allClipMap.has(clip.id) ? new Set([clip.id]) : new Set<string>();
  }, [multiIds, allClipMap, clip]);
  const isMulti = selectedIds.size > 1;
  const selectedClips = useMemo(
    () =>
      [...selectedIds].flatMap((id) => {
        const found = allClipMap.get(id);
        return found ? [found] : [];
      }),
    [selectedIds, allClipMap],
  );
  const composer = useContext(DirectorComposerContext);
  useLayoutEffect(() => {
    const clips = selectedClips.map(clipReference);
    const ref = range && { kind: 'range' as const, range };
    composer?.setSelectionReferences(
      ref ? [...clips, { ...ref, label: promptReferenceLabel(ref, '') }] : clips,
    );
  }, [composer, selectedClips, range]);

  // 主选区与多选集合一起清空，避免最后一枚引用从主选片段回填。
  const deselect = useCallback(() => {
    setMultiIds([]);
    select('');
  }, [select]);
  const unlockedSelectedCount = selectedClips.filter((c) => !c.locks.locked).length;
  const allSelectedLocked = selectedClips.length > 0 && unlockedSelectedCount === 0;

  /** 专业剪辑台视觉堆叠顺序：上方为叠加层（后建的图层越靠上），中间为主画，下方为提示/旁白/音频；无内容的叠加/提示轨默认隐藏。 */
  const displayTracks = useMemo(() => {
    const showOptional = (t: TrackView) => t.clips.length > 0 || revealedTrackIds.includes(t.id);
    const overlays = view.work.tracks
      .filter((t) => t.kind === 'overlay' && showOptional(t))
      .reverse();
    const mains = view.work.tracks.filter((t) => t.kind === 'main');
    const cues = view.work.tracks.filter((t) => t.kind === 'cue' && showOptional(t));
    const voices = view.work.tracks.filter((t) => t.kind === 'voice');
    const audios = view.work.tracks.filter((t) => t.kind === 'audio');
    return [...overlays, ...mains, ...cues, ...voices, ...audios];
  }, [revealedTrackIds, view.work.tracks]);
  const visibleTrackIds = useMemo(() => new Set(displayTracks.map((t) => t.id)), [displayTracks]);
  const trackOrdinal = useMemo(() => {
    const counts = new Map<TrackKind, number>();
    const map = new Map<string, number>();
    for (const t of view.work.tracks) {
      if (!visibleTrackIds.has(t.id)) continue;
      const next = (counts.get(t.kind) ?? 0) + 1;
      counts.set(t.kind, next);
      map.set(t.id, next);
    }
    return map;
  }, [view.work.tracks, visibleTrackIds]);
  const points = useMemo<TimelinePoint[]>(
    () =>
      displayTracks.flatMap((t, trackIndex) =>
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
      ),
    [displayTracks, timings],
  );
  const baseEditable = view.status === 'base';
  const kindTotals = useMemo(() => {
    const map = new Map<TrackKind, number>();
    for (const t of displayTracks) map.set(t.kind, (map.get(t.kind) ?? 0) + 1);
    return map;
  }, [displayTracks]);
  const mainTrackCount = kindTotals.get('main') ?? 0;
  const overlaps = useMemo(() => findTrackOverlaps(view), [view]);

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

  // 按轨道实际宽度判断接缝两边能否容纳文字，覆盖窗口缩放、侧栏收放及多轨展开切换。
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  useLayoutEffect(() => {
    if (!expanded) return;
    const el = surface.current;
    if (!el || !view.work.transitions.length) return;
    const measure = () => setSurfaceWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, view.work.transitions.length]);

  // 时间轴区域支持 ⌘/Ctrl/Option + 滚轮与触控板双指捏合缩放，以指针所在时间点为锚点保持不漂移。
  useEffect(() => {
    if (!expanded) return;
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
  }, [expanded]);

  const runBatch = useCallback(
    async (list: WorkCommand[]) => {
      if (!list.length) return false;
      return send(list.length === 1 ? command(list[0] as WorkCommand) : commands(list));
    },
    [send],
  );

  const toggleLock = useCallback(
    (target: ClipView) => {
      if (baseEditable)
        void send(
          command({ type: target.locks.locked ? 'unlock_clip' : 'lock_clip', clipId: target.id }),
        );
    },
    [baseEditable, send],
  );

  const toggleSelectedLocks = useCallback(() => {
    if (!baseEditable) return;
    const batch = buildBatchLockCommands(view, selectedIds, !allSelectedLocked);
    if (batch.length) void runBatch(batch);
  }, [allSelectedLocked, baseEditable, runBatch, selectedIds, view]);

  const handleCopy = useCallback(() => {
    const items = copySelection(view, selectedIds);
    if (items.length) setClipboard(items);
  }, [selectedIds, view]);

  const handlePaste = useCallback(
    async (targetTick = tick) => {
      if (!baseEditable || !clipboard.length) return;
      const { commands: list, createdIds } = buildPasteCommands(view, clipboard, targetTick);
      if (await runBatch(list)) {
        if (createdIds.length > 1) setMultiIds(createdIds);
        if (createdIds[0]) select(createdIds[0]);
      }
    },
    [baseEditable, clipboard, runBatch, select, tick, view],
  );

  const handleDuplicate = useCallback(async () => {
    if (!baseEditable || !selectedIds.size) return;
    const items = copySelection(view, selectedIds);
    if (!items.length) return;
    let maxEnd = 0;
    for (const id of selectedIds) {
      const t = timings.get(id);
      if (t) maxEnd = Math.max(maxEnd, t.range.endTick);
    }
    const { commands: list, createdIds } = buildPasteCommands(view, items, maxEnd);
    if (await runBatch(list)) {
      if (createdIds.length > 1) setMultiIds(createdIds);
      if (createdIds[0]) select(createdIds[0]);
    }
  }, [baseEditable, runBatch, select, selectedIds, timings, view]);

  const handleDeleteSelected = useCallback(async () => {
    if (!baseEditable || !selectedIds.size) return;
    const list = buildBatchDeleteCommands(view, selectedIds);
    if (!list.length) return;
    if (await runBatch(list)) deselect();
  }, [baseEditable, deselect, runBatch, selectedIds, view]);

  const handleSplitSelected = useCallback(() => {
    if (!baseEditable || !clip || clip.locks.locked) return;
    const targetRange = timings.get(clip.id)?.range;
    if (!targetRange || tick <= targetRange.startTick || tick >= targetRange.endTick) return;
    void send(splitAt(clip.id, tick, crypto.randomUUID()));
  }, [baseEditable, clip, send, tick, timings]);

  const handleGroupDrag = useCallback(
    (deltaTicks: number, done: boolean) => {
      if (!done) {
        setGroupDeltaTicks(deltaTicks);
        return;
      }
      setGroupDeltaTicks(null);
      if (!baseEditable || !deltaTicks) return;
      const list = buildBatchMoveCommands(view, selectedIds, deltaTicks);
      if (list.length) void runBatch(list);
    },
    [baseEditable, runBatch, selectedIds, view],
  );

  const rangesForTrack = useCallback(
    (trackId: string, excludeClipId: string) => trackRanges(view, trackId, excludeClipId),
    [view],
  );

  const handleMoveToNewTrack = useCallback(
    (movedClip: ClipView, startTick: number, zone: 'overlay' | 'audio') => {
      if (!baseEditable || movedClip.locks.locked) return;
      const originTrack = view.work.tracks.find((t) => t.clips.some((c) => c.id === movedClip.id));
      if (!originTrack) return;
      const kind: TrackKind =
        zone === 'overlay'
          ? 'overlay'
          : originTrack.kind === 'voice' || originTrack.kind === 'audio'
            ? originTrack.kind
            : 'audio';
      if (kind === 'overlay') {
        const hiddenEmpty = view.work.tracks.find(
          (t) => t.kind === 'overlay' && t.clips.length === 0 && !revealedTrackIds.includes(t.id),
        );
        if (hiddenEmpty) {
          void send(
            command({
              type: 'move_clip',
              clipId: movedClip.id,
              trackId: hiddenEmpty.id,
              startTick,
            }),
          );
          return;
        }
      }
      const meta = nextTrackMeta(
        view.work.tracks,
        kind,
        'track-' + crypto.randomUUID().slice(0, 8),
      );
      void runBatch([
        {
          type: 'add_track',
          track: { id: meta.id, kind: meta.kind, title: meta.title },
          index: meta.index,
        },
        {
          type: 'move_clip',
          clipId: movedClip.id,
          trackId: meta.id,
          startTick,
        },
      ]);
    },
    [baseEditable, revealedTrackIds, runBatch, send, view.work.tracks],
  );

  const handleAddTrack = useCallback(
    (kind: TrackKind) => {
      if (!baseEditable) return;
      if (kind === 'overlay' || kind === 'cue') {
        const hiddenEmpty = view.work.tracks.find(
          (t) => t.kind === kind && t.clips.length === 0 && !revealedTrackIds.includes(t.id),
        );
        if (hiddenEmpty) {
          setRevealedTrackIds((prev) => [...prev, hiddenEmpty.id]);
          return;
        }
      }
      const meta = nextTrackMeta(
        view.work.tracks,
        kind,
        'track-' + crypto.randomUUID().slice(0, 8),
      );
      if (kind === 'overlay' || kind === 'cue') {
        setRevealedTrackIds((prev) => [...prev, meta.id]);
      }
      void send(
        command({
          type: 'add_track',
          track: { id: meta.id, kind: meta.kind, title: meta.title },
          index: meta.index,
        }),
      );
    },
    [baseEditable, revealedTrackIds, send, view.work.tracks],
  );

  /** 一键原子整理同轨重叠片段（单步撤销）。 */
  const handleResolveOverlaps = useCallback(async () => {
    if (!baseEditable || !overlaps.length) return;
    const batch: WorkCommand[] = [];
    const occupiedByTrack = new Map<string, TickRange[]>();
    const trackList = view.work.tracks.map((t) => ({ id: t.id, kind: t.kind, title: t.title }));
    for (const track of view.work.tracks) occupiedByTrack.set(track.id, []);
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
          batch.push({
            type: 'move_clip',
            clipId: item.clipId,
            trackId: track.id,
            startTick: nextStart,
          });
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
          batch.push({
            type: 'add_track',
            track: { id, kind: track.kind, title },
            index: insertIdx,
          });
          trackList.splice(insertIdx, 0, { id, kind: track.kind, title });
          occupiedByTrack.set(id, []);
          targetId = id;
        }
        batch.push({
          type: 'move_clip',
          clipId: item.clipId,
          trackId: targetId,
          startTick: item.range.startTick,
        });
        occupiedByTrack.get(targetId)?.push(item.range);
      }
    }
    await runBatch(batch);
  }, [baseEditable, overlaps.length, runBatch, view.timeline.clips, view.work.tracks]);

  const applyTransitionToSeam = useCallback(
    (fromClipId: string, toClipId: string, kind: TransitionSpec['kind']) => {
      if (!baseEditable) return;
      const from = timings.get(fromClipId);
      const to = timings.get(toClipId);
      const existing = view.work.transitions.find(
        (t) => t.fromClipId === fromClipId && t.toClipId === toClipId,
      );
      const durationTicks =
        kind === 'cut'
          ? 0
          : Math.min(
              Math.round(TICKS_PER_SECOND * 0.5),
              from ? from.range.endTick - from.range.startTick : Math.round(TICKS_PER_SECOND * 0.5),
              to ? to.range.endTick - to.range.startTick : Math.round(TICKS_PER_SECOND * 0.5),
            );
      if (existing) {
        void send(
          command({
            type: 'update_transition',
            transition: { ...existing, kind, durationTicks },
          }),
        );
      } else {
        void send(
          command({
            type: 'add_transition',
            transition: {
              id: 'tr-' + crypto.randomUUID().slice(0, 8),
              fromClipId,
              toClipId,
              kind,
              durationTicks,
            },
          }),
        );
      }
    },
    [baseEditable, send, timings, view.work.transitions],
  );

  const clientXToTick = useCallback(
    (clientX: number, durationTicks: number) => {
      const box = surface.current?.getBoundingClientRect();
      if (!box?.width) return tick;
      const raw = Math.max(0, Math.round(((clientX - box.left) * span) / box.width));
      if (!snapEnabled) return raw;
      const tolerance = (7 * span) / box.width;
      let nearest = raw;
      let best = Infinity;
      for (const p of points) {
        for (const candidate of [p.tick, p.tick - durationTicks]) {
          const dist = Math.abs(candidate - raw);
          if (candidate >= 0 && dist <= tolerance && dist < best) {
            nearest = candidate;
            best = dist;
          }
        }
      }
      return nearest;
    },
    [points, snapEnabled, span, tick],
  );

  const buildClipFromDrop = useCallback(
    (dropped: TimelineDragPayload, startTick: number) => {
      if (dropped.kind === 'primitive') {
        return buildElementClip(dropped.clipKind, startTick, crypto.randomUUID());
      }
      if (dropped.kind === 'cosmic_widget') {
        return buildCosmicWidgetClip(
          { id: dropped.widgetId, label: dropped.label },
          startTick,
          dropped.durationTicks,
        );
      }
      if (dropped.kind === 'asset') {
        const record = assets.get(dropped.assetId);
        if (!record) return undefined;
        return createMediaClip({
          asset: record,
          title: dropped.title,
          startTick,
          id: crypto.randomUUID(),
          takeId: crypto.randomUUID(),
        });
      }
      return undefined;
    },
    [assets],
  );

  /** 找出轨道上离当前鼠标 X 最近的未锁定相邻片段接缝，供转场拖放自动居中吸附。 */
  const nearestTrackSeam = useCallback(
    (trackId: string, clientX: number) => {
      const box = surface.current?.getBoundingClientRect();
      if (!box?.width) return undefined;
      const mouseTick = Math.max(0, Math.round(((clientX - box.left) * span) / box.width));
      const sameTrack = view.timeline.clips
        .filter((c) => c.trackId === trackId)
        .sort((a, b) => a.range.startTick - b.range.startTick);
      const track = view.work.tracks.find((t) => t.id === trackId);
      if (!track || sameTrack.length < 2) return undefined;
      let best:
        | { from: (typeof sameTrack)[number]; to: (typeof sameTrack)[number]; seamTick: number }
        | undefined;
      let bestDist = Infinity;
      for (let i = 0; i < sameTrack.length - 1; i++) {
        const from = sameTrack[i];
        const to = sameTrack[i + 1];
        if (!from || !to || to.range.startTick > from.range.endTick) continue;
        const fromClip = track.clips.find((c) => c.id === from.clipId);
        const toClip = track.clips.find((c) => c.id === to.clipId);
        if (!fromClip || !toClip || fromClip.locks.locked || toClip.locks.locked) continue;
        const seamTick = Math.round((from.range.endTick + to.range.startTick) / 2);
        const dist = Math.abs(seamTick - mouseTick);
        if (dist < bestDist) {
          bestDist = dist;
          best = { from, to, seamTick };
        }
      }
      return best;
    },
    [span, view.timeline.clips, view.work.tracks],
  );

  const handleLaneDrop = useCallback(
    (e: React.DragEvent, targetTrackId: string | '__new_overlay__' | '__new_audio__') => {
      setDropPreview(null);
      setTransitionPreview(null);
      if (!baseEditable) return;
      const dropped = readTimelineDrag(e.dataTransfer);
      if (!dropped) return;
      if (dropped.kind === 'transition') {
        if (targetTrackId === '__new_overlay__' || targetTrackId === '__new_audio__') return;
        const seam = nearestTrackSeam(targetTrackId, e.clientX);
        if (!seam) return;
        e.preventDefault();
        clearActiveTimelineDrag();
        applyTransitionToSeam(seam.from.clipId, seam.to.clipId, dropped.transitionKind);
        return;
      }
      if (!isLaneDropPayload(dropped)) return;
      e.preventDefault();
      clearActiveTimelineDrag();
      const dropTick = clientXToTick(e.clientX, dropped.durationTicks);
      const targetTrack =
        targetTrackId === '__new_overlay__' || targetTrackId === '__new_audio__'
          ? undefined
          : view.work.tracks.find((t) => t.id === targetTrackId);

      if (dropped.kind === 'scene_template') {
        if (targetTrackId === '__new_overlay__') {
          const hiddenEmpty = view.work.tracks.find(
            (t) => t.kind === 'overlay' && t.clips.length === 0,
          );
          void send({
            type: 'insert_scene_template',
            templateId: dropped.templateId,
            startTick: dropTick,
            ...(hiddenEmpty ? { trackId: hiddenEmpty.id } : { newTrack: true }),
          });
        } else {
          // 透明包装即使落到主画轨也自动落到叠加轨，避免把主画素材顶开。
          const resolvedTrackId =
            dropped.preferredTrackKind === 'overlay' && targetTrack?.kind !== 'overlay'
              ? undefined
              : targetTrack?.id;
          void send({
            type: 'insert_scene_template',
            templateId: dropped.templateId,
            startTick: dropTick,
            ...(resolvedTrackId ? { trackId: resolvedTrackId } : {}),
          });
        }
        return;
      }

      if (dropped.kind === 'bgm_preset') {
        const audioTrackId = targetTrack?.kind === 'audio' ? targetTrack.id : undefined;
        void send({
          type: 'insert_bgm_preset',
          presetId: dropped.presetId,
          startTick: dropTick,
          loopToEnd: dropTick === 0,
          ...(audioTrackId ? { trackId: audioTrackId } : {}),
        });
        return;
      }

      if (dropped.kind === 'sfx_preset') {
        const audioTrackId = targetTrack?.kind === 'audio' ? targetTrack.id : undefined;
        void send({
          type: 'insert_sfx',
          sfxId: dropped.sfxId,
          startTick: dropTick,
          ...(audioTrackId ? { trackId: audioTrackId } : {}),
        });
        return;
      }

      if (targetTrackId === '__new_overlay__' || targetTrackId === '__new_audio__') {
        if (targetTrackId === '__new_overlay__') {
          const hiddenEmpty = view.work.tracks.find(
            (t) => t.kind === 'overlay' && t.clips.length === 0,
          );
          if (hiddenEmpty) {
            const createdClip = buildClipFromDrop(dropped, dropTick);
            if (!createdClip) return;
            void send(
              command({ type: 'add_clip', trackId: hiddenEmpty.id, clip: createdClip }),
            ).then((ok) => {
              if (ok) select(createdClip.id, tickFrame(dropTick, view.work.fps));
            });
            return;
          }
        }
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
        void runBatch([
          {
            type: 'add_track',
            track: { id: meta.id, kind: meta.kind, title: meta.title },
            index: meta.index,
          },
          { type: 'add_clip', trackId: meta.id, clip: createdClip },
        ]).then((ok) => {
          if (ok) select(createdClip.id, tickFrame(dropTick, view.work.fps));
        });
        return;
      }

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
    [
      applyTransitionToSeam,
      baseEditable,
      buildClipFromDrop,
      clientXToTick,
      nearestTrackSeam,
      runBatch,
      select,
      send,
      view,
    ],
  );

  const handleDropEffect = useCallback(
    (targetClip: ClipView, kind: EffectPresetKind) => {
      if (!baseEditable || targetClip.locks.locked) return;
      select(targetClip.id);
      void send(command(buildAddEffectCommand(kind, targetClip, crypto.randomUUID())));
    },
    [baseEditable, select, send],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutReserved(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setZoom((z) => clampZoom(z * 1.25));
        } else if (e.key === '-') {
          e.preventDefault();
          setZoom((z) => clampZoom(z / 1.25));
        } else if (e.key === '0') {
          e.preventDefault();
          setZoom(MIN_ZOOM);
        } else if (key === 'a') {
          e.preventDefault();
          const all = displayTracks.flatMap((t) => t.clips.map((c) => c.id));
          setMultiIds(all);
          if (all[0]) select(all[0]);
        } else if (key === 'b' && baseEditable && clip && !clip.locks.locked) {
          e.preventDefault();
          handleSplitSelected();
        } else if (key === 'c' && selectedIds.size > 0) {
          e.preventDefault();
          handleCopy();
        } else if (key === 'v' && baseEditable && clipboard.length > 0) {
          e.preventDefault();
          void handlePaste();
        } else if (key === 'd' && baseEditable && selectedIds.size > 0) {
          e.preventDefault();
          void handleDuplicate();
        }
      } else if (
        (e.key === 'Backspace' || e.key === 'Delete') &&
        baseEditable &&
        selectedIds.size > 0
      ) {
        e.preventDefault();
        void handleDeleteSelected();
      } else if (e.key === 'Escape') {
        setSelection(undefined);
        setContextMenu(null);
        if (selectedIds.size) deselect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    baseEditable,
    clip,
    clipboard.length,
    deselect,
    displayTracks,
    handleCopy,
    handleDeleteSelected,
    handleDuplicate,
    handlePaste,
    handleSplitSelected,
    select,
    selectedIds.size,
  ]);

  const scrub = useDrag(
    ({ xy: [x] }) => {
      const box = surface.current?.getBoundingClientRect();
      if (box?.width) seek(tickFrame(((x - box.left) * span) / box.width, view.work.fps));
    },
    { pointer: { keys: false } },
  );

  const handleSelectClip = useCallback(
    (id: string, frame: number, event: React.MouseEvent) => {
      setContextMenu(null);
      if (event.metaKey || event.ctrlKey) {
        const next = new Set(selectedIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        const list = [...next];
        setMultiIds(list);
        select(next.has(id) ? id : (list[0] ?? ''));
        return;
      }
      if (event.shiftKey && clip && allClipMap.has(clip.id)) {
        const ids = rangeSelectClipIds(displayTracks, view, clip.id, id);
        setMultiIds(ids);
        select(id);
        return;
      }
      setMultiIds([]);
      select(id, frame);
    },
    [allClipMap, clip, displayTracks, select, selectedIds, view],
  );

  /** 空白区域按住拖动拉出蓝色框选矩形，实时命中所有相交片段（支持按住 ⌘/Shift 追加框选）。 */
  const handleSurfacePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, [data-clip-id], [data-transition-id]')) return;
      if (target?.closest('.' + s.ruler)) return;
      const surfaceEl = surface.current;
      if (!surfaceEl) return;
      setContextMenu(null);

      const additive = e.metaKey || e.ctrlKey || e.shiftKey;
      const baseSelection = additive ? new Set(selectedIds) : new Set<string>();
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      let dragging = false;

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startClientX;
        const dy = ev.clientY - startClientY;
        if (!dragging && Math.hypot(dx, dy) < 4) return;
        dragging = true;
        const rect = surfaceEl.getBoundingClientRect();
        const x1 = Math.min(startClientX, ev.clientX);
        const x2 = Math.max(startClientX, ev.clientX);
        const y1 = Math.min(startClientY, ev.clientY);
        const y2 = Math.max(startClientY, ev.clientY);
        setMarquee({
          left: x1 - rect.left,
          top: y1 - rect.top,
          width: x2 - x1,
          height: y2 - y1,
        });
        const hit = new Set(baseSelection);
        for (const el of surfaceEl.querySelectorAll<HTMLElement>('[data-clip-id]')) {
          const box = el.getBoundingClientRect();
          const clipId = el.dataset.clipId;
          if (clipId && box.left < x2 && box.right > x1 && box.top < y2 && box.bottom > y1) {
            hit.add(clipId);
          }
        }
        const list = [...hit];
        setMultiIds(list);
        select(list[0] ?? '');
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        setMarquee(null);
        if (!dragging && !additive) deselect();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [deselect, select, selectedIds],
  );

  const clipEditable = Boolean(baseEditable && clip && !clip.locks.locked);
  const selectedTiming = clip ? timings.get(clip.id) : undefined;
  const canSplitClip = Boolean(
    clipEditable &&
    selectedTiming &&
    tick > selectedTiming.range.startTick &&
    tick < selectedTiming.range.endTick,
  );

  const mainTrack = view.work.tracks.find((track) => track.kind === 'main');
  const storyClips =
    mainTrack && mainTrack.clips.length > 0
      ? mainTrack.clips
      : view.work.tracks.flatMap((track) => track.clips);
  const transitionByToClip = new Map(view.work.transitions.map((t) => [t.toClipId, t]));

  const contextActions = useMemo<ContextMenuAction[]>(() => {
    if (!contextMenu) return [];
    if (contextMenu.kind === 'transition') {
      const existing = view.work.transitions.find((t) => t.id === contextMenu.transitionId);
      if (!existing) return [];
      const from = timings.get(existing.fromClipId);
      const to = timings.get(existing.toClipId);
      const seamTick = from && to ? Math.round((from.range.endTick + to.range.startTick) / 2) : 0;
      const halfWindow = Math.round(TICKS_PER_SECOND * 0.6);
      const quickKinds: (keyof typeof TRANSITIONS)[] = [
        'fade',
        'blur_dissolve',
        'whip_pan',
        'light_leak',
        'zoom_through',
        'push',
        'dip_black',
      ];
      return [
        ...(playLoop && to
          ? [
              {
                label: '试看切点（1.2 秒）',
                run: () =>
                  playLoop(
                    tickFrame(Math.max(0, seamTick - halfWindow), view.work.fps),
                    tickFrame(Math.min(span, seamTick + halfWindow), view.work.fps),
                  ),
              },
            ]
          : []),
        ...quickKinds
          .filter((kind) => kind !== existing.kind)
          .map((kind, i) => ({
            label: '替换为：' + TRANSITIONS[kind],
            separatorBefore: i === 0 && Boolean(playLoop && to),
            disabled: !baseEditable,
            run: () => applyTransitionToSeam(existing.fromClipId, existing.toClipId, kind),
          })),
        {
          label: '删除转场（' + TRANSITIONS[existing.kind] + '）',
          danger: true,
          separatorBefore: true,
          disabled: !baseEditable,
          run: () => void send(command({ type: 'remove_transition', transitionId: existing.id })),
        },
      ];
    }
    const targetClip = allClipMap.get(contextMenu.id);
    if (!targetClip) return [];
    const targetRange = timings.get(targetClip.id)?.range;
    const canSplitTarget =
      baseEditable &&
      !targetClip.locks.locked &&
      targetRange !== undefined &&
      tick > targetRange.startTick &&
      tick < targetRange.endTick;
    return [
      {
        label: '引用给导演',
        disabled: !composer,
        run: () => composer?.addReference(clipReference(targetClip)),
      },
      {
        label: '在播放头切分',
        shortcut: '⌘B',
        separatorBefore: true,
        disabled: !canSplitTarget,
        run: () => void send(splitAt(targetClip.id, tick, crypto.randomUUID())),
      },
      {
        label: '复制',
        shortcut: '⌘C',
        run: () => {
          const items = copySelection(
            view,
            selectedIds.has(targetClip.id) ? selectedIds : new Set([targetClip.id]),
          );
          if (items.length) setClipboard(items);
        },
      },
      ...(clipboard.length > 0
        ? [
            {
              label: '粘贴到播放头',
              shortcut: '⌘V',
              disabled: !baseEditable,
              run: () => void handlePaste(tick),
            },
          ]
        : []),
      {
        label: '创建副本',
        shortcut: '⌘D',
        disabled: !baseEditable,
        run: () => void handleDuplicate(),
      },
      {
        label: targetClip.locks.locked ? '取消定稿' : '这段满意，定稿',
        separatorBefore: true,
        disabled: !baseEditable,
        run: () => toggleLock(targetClip),
      },
      ...(targetClip.anchor
        ? [
            {
              label: '解除时间挂靠',
              disabled: !baseEditable || targetClip.locks.locked,
              run: () => void send(detachAnchor(targetClip.id)),
            },
          ]
        : []),
      ...(activeTake(targetClip)?.payload.kind === 'custom_scene' && onOpenClipSource
        ? [{ label: '查看源码', run: () => onOpenClipSource(targetClip) }]
        : []),
      {
        label: '删除片段',
        shortcut: '⌫',
        danger: true,
        separatorBefore: true,
        disabled: !baseEditable || targetClip.locks.locked,
        run: () => void send(command({ type: 'remove_clip', clipId: targetClip.id })),
      },
    ];
  }, [
    allClipMap,
    applyTransitionToSeam,
    baseEditable,
    clipboard.length,
    composer,
    contextMenu,
    handleDuplicate,
    handlePaste,
    onOpenClipSource,
    playLoop,
    selectedIds,
    send,
    span,
    tick,
    timings,
    toggleLock,
    view,
  ]);

  return (
    <section
      className={s.timeline}
      data-compact={!expanded || undefined}
      aria-label="多轨语义时间轴"
    >
      <header>
        <h2 title={expanded ? '多轨时间轴' : '分镜条'} aria-label="时间轴">
          <Icon icon={TimelineIcon} />
          <span>{expanded ? '时间轴' : '分镜条'}</span>
        </h2>
        {isMulti ? (
          <div className={s.actions} role="group" aria-label="多选片段操作">
            <Badge tone="accent">已选 {selectedIds.size} 项</Badge>
            <Button size="xs" onClick={handleCopy}>
              复制
            </Button>
            <Button size="xs" disabled={!baseEditable} onClick={() => void handleDuplicate()}>
              副本
            </Button>
            <Button size="xs" disabled={!baseEditable} onClick={toggleSelectedLocks}>
              {allSelectedLocked ? '取消定稿' : '定稿'}（
              {allSelectedLocked ? selectedIds.size : unlockedSelectedCount}）
            </Button>
            <Button
              size="xs"
              variant="danger"
              disabled={!baseEditable || unlockedSelectedCount === 0}
              onClick={() => void handleDeleteSelected()}
            >
              删除 ({unlockedSelectedCount})
            </Button>
            <Button size="xs" onClick={deselect}>
              取消选择
            </Button>
          </div>
        ) : (
          clip && (
            <div className={s.actions} role="group" aria-label="片段操作">
              {clip.takes.length > 1 && (
                <div
                  className={s.versionControl}
                  title={`切换当前片段的候选版本（共 ${clip.takes.length} 版）`}
                >
                  <span className={s.versionLabel}>版本</span>
                  <Select
                    aria-label="采用候选"
                    value={clip.activeTakeId}
                    disabled={!baseEditable || clip.locks.locked}
                    options={clip.takes.map((t, index) => ({
                      value: t.id,
                      label: `v${index + 1} · ${t.label}`,
                    }))}
                    onChange={(takeId) =>
                      void send(command({ type: 'switch_take', clipId: clip.id, takeId }))
                    }
                  />
                </div>
              )}
              <Button
                size="xs"
                variant={clip.locks.locked ? 'subtle' : 'ghost'}
                aria-label={clip.locks.locked ? '取消定稿' : '这段满意，定稿'}
                aria-pressed={clip.locks.locked}
                disabled={!baseEditable}
                onClick={() => toggleLock(clip)}
              >
                <Icon icon={clip.locks.locked ? LockIcon : SquareUnlock02Icon} size={12} />
                {clip.locks.locked ? '已定稿' : '这段满意，定稿'}
              </Button>
              <ClipMetaPopover key={clip.id} clip={clip} send={send} editable={baseEditable} />
              <Button
                size="xs"
                disabled={!canSplitClip}
                title="在当前播放头切分 (⌘B)"
                onClick={handleSplitSelected}
              >
                切分
              </Button>
              <Button
                size="xs"
                disabled={!baseEditable}
                title="创建副本 (⌘D)"
                onClick={() => void handleDuplicate()}
              >
                副本
              </Button>
              {clip.anchor && (
                <Button
                  size="xs"
                  disabled={!clipEditable}
                  title="解除片段的词/提示点挂靠"
                  onClick={() => void send(detachAnchor(clip.id))}
                >
                  解除挂靠
                </Button>
              )}
              {activeTake(clip)?.payload.kind === 'custom_scene' && onOpenClipSource && (
                <Button size="xs" onClick={() => onOpenClipSource(clip)}>
                  查看源码
                </Button>
              )}
              <Button
                size="xs"
                disabled={!clipEditable}
                title="删除片段 (⌫)"
                onClick={() => void send(command({ type: 'remove_clip', clipId: clip.id }))}
              >
                删除
              </Button>
            </div>
          )
        )}
        <div className={s.zoom}>
          {expanded && overlaps.length > 0 && baseEditable && (
            <Button
              size="xs"
              variant="subtle"
              title="将同轨重叠的片段自动错开或分流至新轨道"
              onClick={() => void handleResolveOverlaps()}
            >
              整理重叠 ({overlaps.length})
            </Button>
          )}
          {expanded && (
            <>
              <Button
                size="xs"
                aria-pressed={snapEnabled}
                title="吸附到片段边缘和词节点"
                onClick={() => setSnapEnabled(!snapEnabled)}
              >
                <Icon icon={MagnetIcon} size={13} />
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
            </>
          )}
          {onToggleExpand && (
            <Button
              size="xs"
              variant={expanded ? 'subtle' : 'ghost'}
              aria-expanded={expanded}
              onClick={onToggleExpand}
            >
              {expanded ? '收起为分镜条' : '展开多轨'}
            </Button>
          )}
        </div>
      </header>
      {!expanded ? (
        <div className={s.storyStrip} role="list" aria-label="分镜故事条">
          {!storyClips.length ? (
            <p className={s.storyEmpty}>
              {hasMessages
                ? '导演做好的修改，接受后会出现在这里。'
                : '还没有分镜。在右侧告诉导演你想做什么，比如“把这几段素材剪成 30 秒 Vlog”。'}
            </p>
          ) : (
            storyClips.map((item, idx) => {
              const timing = timings.get(item.id);
              const isSelected = selectedIds.has(item.id);
              const seconds = timing
                ? ((timing.range.endTick - timing.range.startTick) / TICKS_PER_SECOND).toFixed(1)
                : '';
              const incoming = transitionByToClip.get(item.id);
              const prevClip = idx > 0 ? storyClips[idx - 1] : undefined;
              const prevTiming = prevClip ? timings.get(prevClip.id) : undefined;
              const seamTick =
                incoming && prevTiming && timing
                  ? Math.round((prevTiming.range.endTick + timing.range.startTick) / 2)
                  : timing?.range.startTick;
              const halfWindow = Math.round(TICKS_PER_SECOND * 0.6);
              return (
                <div key={item.id} className={s.storyItem} role="listitem">
                  {incoming && timing && seamTick !== undefined && (
                    <Button
                      size="xs"
                      iconOnly
                      className={s.storyTransition}
                      aria-label={'转场：' + TRANSITIONS[incoming.kind]}
                      title={
                        '转场：' +
                        TRANSITIONS[incoming.kind] +
                        (playLoop ? '（点击试看切点，右键替换或删除）' : '（右键替换或删除）')
                      }
                      onClick={() => {
                        if (playLoop) {
                          playLoop(
                            tickFrame(Math.max(0, seamTick - halfWindow), view.work.fps),
                            tickFrame(Math.min(span, seamTick + halfWindow), view.work.fps),
                          );
                        } else {
                          seek(timing.startFrame);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          kind: 'transition',
                          transitionId: incoming.id,
                          x: e.clientX,
                          y: e.clientY,
                        });
                      }}
                    >
                      <TransitionGlyph kind={incoming.kind} />
                    </Button>
                  )}
                  <Button
                    className={s.storyCard}
                    aria-pressed={isSelected}
                    title={item.title || '未命名片段'}
                    onClick={(e) => {
                      if (!timing) return;
                      handleSelectClip(item.id, timing.startFrame, e);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ kind: 'clip', id: item.id, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <span className={s.storyCardTitle}>{item.title || '未命名片段'}</span>
                    <span className={s.storyCardMeta}>
                      {item.locks.locked && (
                        <span className={s.storyLock} title="已定稿" aria-label="已定稿">
                          <Icon icon={LockIcon} size={11} />
                        </span>
                      )}
                      {item.takes.length > 1 && (
                        <span className={s.storyTakes}>{item.takes.length}版</span>
                      )}
                      {seconds && <small>{seconds}s</small>}
                    </span>
                  </Button>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div ref={scroller} className={s.scroller}>
          <div className={s.sheet} style={{ width: zoom * 100 + '%' }}>
            <div className={s.labels}>
              <div className={s.labelHead}>
                <small>轨道</small>
                {baseEditable && (
                  <DropdownMenu
                    label="新增轨道"
                    icon={PlusSignIcon}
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
                    {(participatesInMix(track) || canRemove) && (
                      <div className={s.trackActions}>
                        {participatesInMix(track) && (
                          <TrackAudioControls
                            track={track}
                            audition={audition}
                            toggleAudition={toggleAudition}
                            editable={baseEditable}
                            send={send}
                          />
                        )}
                        {canRemove && (
                          <Button
                            iconOnly
                            className={s.removeTrackBtn}
                            aria-label={'删除空轨道：' + track.title}
                            title="删除空轨道"
                            onClick={() => {
                              setRevealedTrackIds((prev) => prev.filter((id) => id !== track.id));
                              void send(command({ type: 'remove_track', trackId: track.id }));
                            }}
                          >
                            <Icon icon={Cancel01Icon} size={11} />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div
              ref={surface}
              className={s.surface}
              data-timeline-surface=""
              onPointerDown={handleSurfacePointerDown}
            >
              <TimeRuler
                span={span}
                zoom={zoom}
                end={end}
                select={setSelection}
                seek={(value) => seek(tickFrame(value, view.work.fps))}
              />
              <div
                className={s.topDropZone}
                data-new-track-drop="overlay"
                data-kind="overlay"
                data-drop-active={dropPreview?.trackId === '__new_overlay__' || undefined}
                aria-hidden="true"
                onDragOver={(e) => {
                  if (!baseEditable) return;
                  const active = peekActiveTimelineDrag();
                  if (!isLaneDropPayload(active)) return;
                  if (active.kind === 'bgm_preset' || active.kind === 'sfx_preset') return;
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
              {range && (
                <div
                  className={s.selection}
                  aria-label={promptReferenceLabel({ kind: 'range', range }, '')}
                  style={{
                    left: (100 * range.startTick) / span + '%',
                    width: (100 * (range.endTick - range.startTick)) / span + '%',
                  }}
                />
              )}
              {displayTracks.map((track, trackIndex) => (
                <div
                  className={s.lane}
                  key={track.id}
                  data-track={track.id}
                  data-kind={track.kind}
                  data-drop-active={dropPreview?.trackId === track.id || undefined}
                  onDragOver={(e) => {
                    if (!baseEditable) return;
                    const active = peekActiveTimelineDrag();
                    if (!active) return;
                    if (active.kind === 'transition') {
                      const seam = nearestTrackSeam(track.id, e.clientX);
                      if (!seam) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'copy';
                      setDropPreview(null);
                      setTransitionPreview({
                        trackId: track.id,
                        fromClipId: seam.from.clipId,
                        toClipId: seam.to.clipId,
                        seamTick: seam.seamTick,
                        kind: active.transitionKind,
                      });
                      return;
                    }
                    if (!isLaneDropPayload(active)) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    setTransitionPreview(null);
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
                      setTransitionPreview((cur) => (cur?.trackId === track.id ? null : cur));
                    }
                  }}
                  onDrop={(e) => handleLaneDrop(e, track.id)}
                >
                  {dropPreview?.trackId === track.id && (
                    <div
                      className={s.dropGhost}
                      style={{
                        left: (100 * dropPreview.startTick) / span + '%',
                        width: (100 * dropPreview.durationTicks) / span + '%',
                      }}
                    />
                  )}
                  {transitionPreview?.trackId === track.id && (
                    <div
                      className={s.transitionDropGhost}
                      data-transition-kind={transitionPreview.kind}
                      style={{ left: (100 * transitionPreview.seamTick) / span + '%' }}
                    >
                      <TransitionGlyph kind={transitionPreview.kind} />
                      <span>{TRANSITIONS[transitionPreview.kind]}</span>
                    </div>
                  )}
                  {track.clips.map((c) => {
                    const t = timings.get(c.id);
                    const clipPayload = activeTake(c)?.payload;
                    const rawAsset =
                      (track.kind === 'audio' || track.kind === 'voice') &&
                      (clipPayload?.kind === 'media' || clipPayload?.kind === 'narration') &&
                      clipPayload.assetId
                        ? assets.get(clipPayload.assetId)
                        : undefined;
                    const clipAsset = rawAsset?.kind === 'audio' ? rawAsset : undefined;
                    const isSelected = selectedIds.has(c.id);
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
                          selected={isSelected}
                          multiSelected={isMulti && isSelected}
                          groupDeltaTicks={isMulti && isSelected ? groupDeltaTicks : null}
                          hasIncomingTransition={transitionEdges.incoming.has(c.id)}
                          hasOutgoingTransition={transitionEdges.outgoing.has(c.id)}
                          select={handleSelectClip}
                          onContextMenuClip={(target, e) => {
                            if (!selectedIds.has(target.id)) {
                              setMultiIds([]);
                              select(target.id);
                            }
                            setContextMenu({
                              kind: 'clip',
                              id: target.id,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }}
                          toggleLock={toggleLock}
                          onGroupDrag={handleGroupDrag}
                          send={send}
                          rangesForTrack={rangesForTrack}
                          onMoveToNewTrack={handleMoveToNewTrack}
                          onDropEffect={handleDropEffect}
                        />
                      )
                    );
                  })}
                  {view.work.transitions.map((t) => {
                    const from = timings.get(t.fromClipId);
                    const to = timings.get(t.toClipId);
                    if (to?.trackId !== track.id) return null;
                    const compact =
                      !from ||
                      (surfaceWidth > 0 &&
                        (Math.min(
                          from.range.endTick - from.range.startTick,
                          to.range.endTick - to.range.startTick,
                        ) *
                          surfaceWidth) /
                          span <
                          210);
                    const seamTick = from
                      ? Math.round((from.range.endTick + to.range.startTick) / 2)
                      : to.range.startTick;
                    const halfWindow = Math.round(TICKS_PER_SECOND * 0.6);
                    const loopStartFrame = tickFrame(
                      Math.max(0, seamTick - halfWindow),
                      view.work.fps,
                    );
                    const loopEndFrame = tickFrame(
                      Math.min(span, seamTick + halfWindow),
                      view.work.fps,
                    );
                    const label =
                      '转场：' +
                      TRANSITIONS[t.kind] +
                      (t.easing ? ` · ${t.easing}` : '') +
                      (playLoop
                        ? '（点击试看切点 1.2 秒，右键可替换或删除）'
                        : '（右键可替换或删除）');
                    return (
                      <button
                        type="button"
                        key={t.id}
                        className={s.transition}
                        data-compact={compact || undefined}
                        data-clickable="true"
                        data-transition-id={t.id}
                        data-transition-kind={t.kind}
                        aria-label={'转场：' + TRANSITIONS[t.kind]}
                        title={label}
                        style={{ left: (100 * seamTick) / span + '%' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (playLoop) playLoop(loopStartFrame, loopEndFrame);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setContextMenu({
                            kind: 'transition',
                            transitionId: t.id,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                      >
                        <TransitionGlyph kind={t.kind} />
                        {!compact && <span>{TRANSITIONS[t.kind]}</span>}
                      </button>
                    );
                  })}
                </div>
              ))}
              <div
                className={s.bottomDropZone}
                data-new-track-drop="audio"
                data-kind="audio"
                data-drop-active={dropPreview?.trackId === '__new_audio__' || undefined}
                aria-hidden="true"
                onDragOver={(e) => {
                  if (!baseEditable) return;
                  const active = peekActiveTimelineDrag();
                  if (!isLaneDropPayload(active)) return;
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
              {!allClipMap.size && (
                <p className={s.empty}>
                  {hasMessages
                    ? '导演做好的修改，接受后会出现在这里。'
                    : '时间轴还是空的。在右侧告诉导演你想做什么，比如“把这几段海边素材剪成 30 秒 Vlog”。'}
                </p>
              )}
              {marquee && (
                <div
                  className={s.marquee}
                  style={{
                    left: marquee.left,
                    top: marquee.top,
                    width: marquee.width,
                    height: marquee.height,
                  }}
                />
              )}
              <div className={s.head} style={{ left: (100 * tick) / span + '%' }}>
                <Button {...scrub()} aria-label="拖动播放头" />
              </div>
            </div>
          </div>
        </div>
      )}
      {contextMenu && contextActions.length > 0 && (
        <TimelineContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          actions={contextActions}
          close={() => setContextMenu(null)}
        />
      )}
    </section>
  );
}
