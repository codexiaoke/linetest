import { Badge, Button, Icon, isShortcutReserved, Slider, TransitionGlyph } from '../../shared/ui';
import {
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useDrag } from '@use-gesture/react';
import {
  ArrowDown01Icon,
  LockIcon,
  SquareUnlock02Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import {
  promptReferenceLabel,
  participatesInMix,
  TICKS_PER_SECOND,
  type TrackKind,
  type TickRange,
} from '@linetest/contracts';
import {
  activeTake,
  DirectorComposerContext,
  command,
  commands,
  markers,
  sourceText,
  tickFrame,
  TRACK_KIND_TITLES,
  TRANSITIONS,
  type Audition,
  type ClipView,
  type Send,
  type TrackView,
  type WorkView,
} from '../../shared/model';
import popup from '../../shared/ui/Popup.module.css';
import { usePopup } from '../../shared/ui/usePopup';
import s from './TimelinePanel.module.css';
import { ClipStrip, type TimelinePoint } from './ClipStrip';
import { TimeRuler } from './TimeRuler';
import { TimelineContextMenu } from './TimelineContextMenu';
import { buildBatchLockCommands, rangeSelectClipIds } from './timeline-batch';

const MIN_ZOOM = 1;
const MAX_ZOOM = 16;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

/** 选中单个片段时的出处与元素锁轻量浮层，归位时间轴顶栏以免占用 AI 对话面板。 */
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
  /** 默认为完整多轨视图；工作台以精简分镜故事条起手，按需一键展开多轨。 */
  expanded?: boolean;
  onToggleExpand?: () => void;
  audition: Audition;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  seek: (frame: number) => void;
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

function TrackAudioControls({
  track,
  audition,
  toggleAudition,
}: Pick<Props, 'audition' | 'toggleAudition'> & { track: TrackView }) {
  const local = audition.get(track.id);
  return (
    <div className={s.trackMixer}>
      {(['muted', 'solo'] as const).map((field) => (
        <Button
          key={field}
          size="xs"
          aria-label={(field === 'muted' ? '静音轨道：' : '独奏轨道：') + track.title}
          aria-pressed={Boolean(local?.[field])}
          title="仅试听，不影响成片"
          onClick={() => toggleAudition(track.id, field)}
        >
          {field === 'muted' ? 'M' : 'S'}
        </Button>
      ))}
      {track.muted && <small>成片静音</small>}
      {track.solo && <small>成片独奏</small>}
    </div>
  );
}

function clipReference(clip: ClipView) {
  const ref = { kind: 'clip', clipId: clip.id } as const;
  return { ...ref, label: promptReferenceLabel(ref, clip.title) };
}

/** 时间轴仅用于审片、引用和定稿。试听与选区不进入作品历史。 */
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
    [multiIds, setMultiIds] = useState<readonly string[]>([]),
    [marquee, setMarquee] = useState<MarqueeRect | null>(null),
    [contextMenu, setContextMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [selection, setSelection] = useState<TickRange>();
  const end = Math.max(0, ...view.timeline.clips.map((c) => c.range.endTick));
  const span = Math.max(10 * TICKS_PER_SECOND, end);
  // 标尺有最短展示宽度，选区不能越过实际片尾，也不能把过期区间传给导演。
  const range = selection && selection.endTick <= end ? selection : undefined;
  // 试看或接受后片长可能先缩短再恢复，彻底丢弃越界选区，避免旧引用重新挂回草稿。
  if (selection && !range) setSelection(undefined);
  const timings = useMemo(
    () => new Map(view.timeline.clips.map((c) => [c.clipId, c])),
    [view.timeline],
  );
  const allClipMap = useMemo(() => {
    const map = new Map<string, ClipView>();
    for (const track of view.work.tracks) {
      for (const item of track.clips) map.set(item.id, item);
    }
    return map;
  }, [view.work.tracks]);
  const assets = useMemo(
    () => new Map(view.work.assets.map((asset) => [asset.id, asset])),
    [view.work.assets],
  );
  const transitionEdges = useMemo(() => {
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const t of view.work.transitions) {
      incoming.add(t.toClipId);
      outgoing.add(t.fromClipId);
    }
    return { incoming, outgoing };
  }, [view.work.transitions]);

  // 有效多选集合：过滤已删除片段，单选时自动与主选中片段对齐。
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
  const activeMultiTracks = useMemo(() => {
    if (!allClipMap.size || !onToggleExpand) return displayTracks;
    const nonEmpty = displayTracks.filter((track) => track.clips.length > 0);
    return nonEmpty.length > 0 ? nonEmpty : displayTracks;
  }, [allClipMap.size, displayTracks, onToggleExpand]);
  const points = useMemo<TimelinePoint[]>(
    () =>
      activeMultiTracks.flatMap((t, trackIndex) =>
        t.clips.flatMap((c) => {
          const time = timings.get(c.id);
          if (!time) return [];
          return markers(c).map((m) => ({
            owner: c.id,
            trackIndex,
            tick: time.range.startTick + m.tick,
            cue: m.id,
            label: (c.title || c.id) + ' · ' + m.text,
          }));
        }),
      ),
    [activeMultiTracks, timings],
  );
  const baseEditable = view.status === 'base';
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

  function toggleLock(target: ClipView) {
    if (baseEditable)
      void send(
        command({ type: target.locks.locked ? 'unlock_clip' : 'lock_clip', clipId: target.id }),
      );
  }
  function toggleSelectedLocks() {
    if (!baseEditable) return;
    const batch = buildBatchLockCommands(view, selectedIds, !allSelectedLocked);
    if (batch.length) void send(commands(batch));
  }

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
        }
      } else if (e.key === 'Escape') {
        setSelection(undefined);
        setContextMenu(null);
        if (selectedIds.size) deselect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayTracks, deselect, select, selectedIds.size]);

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
        const ids = rangeSelectClipIds(activeMultiTracks, view, clip.id, id);
        setMultiIds(ids);
        select(id);
        return;
      }
      setMultiIds([]);
      select(id, frame);
    },
    [activeMultiTracks, allClipMap, clip, select, selectedIds, view],
  );

  /** 空白区域按住拖动拉出蓝色框选矩形，实时命中所有相交片段（支持按住 ⌘/Shift 追加框选）。 */
  const handleSurfacePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, [data-clip-id]')) return;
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

  const menuClip = contextMenu && allClipMap.get(contextMenu.id);
  const mainTrack = view.work.tracks.find((track) => track.kind === 'main');
  const storyClips =
    mainTrack && mainTrack.clips.length > 0
      ? mainTrack.clips
      : view.work.tracks.flatMap((track) => track.clips);
  const transitionByToClip = new Map(view.work.transitions.map((t) => [t.toClipId, t]));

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
            <Button size="xs" disabled={!baseEditable} onClick={toggleSelectedLocks}>
              {allSelectedLocked ? '取消定稿' : '定稿'}（
              {allSelectedLocked ? selectedIds.size : unlockedSelectedCount}）
            </Button>
            <Button size="xs" onClick={deselect}>
              取消选择
            </Button>
          </div>
        ) : (
          clip && (
            <div className={s.actions} role="group" aria-label="片段操作">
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
              {clip.takes.length > 1 && (
                <span className={s.versionLabel}>
                  版本 · v{clip.takes.findIndex((t) => t.id === clip.activeTakeId) + 1} ·{' '}
                  {activeTake(clip)?.label}
                </span>
              )}
              {activeTake(clip)?.payload.kind === 'custom_scene' && onOpenClipSource && (
                <Button size="xs" onClick={() => onOpenClipSource(clip)}>
                  查看源码
                </Button>
              )}
              <ClipMetaPopover key={clip.id} clip={clip} send={send} editable={baseEditable} />
            </div>
          )
        )}
        <div className={s.zoom}>
          {expanded && (
            <>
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
                        '转场：' + TRANSITIONS[incoming.kind] + (playLoop ? '（点击试看切点）' : '')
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
                      setContextMenu({ id: item.id, x: e.clientX, y: e.clientY });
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
              </div>
              {activeMultiTracks.map((track) => {
                const idx = trackOrdinal.get(track.id) ?? 1;
                const showIndex = (kindTotals.get(track.kind) ?? 1) > 1;
                return (
                  <div className={s.trackHeader} key={track.id} data-kind={track.kind}>
                    <strong title={track.title}>
                      {TRACK_KIND_TITLES[track.kind]}
                      {showIndex ? ' ' + idx : ''}
                    </strong>
                    {participatesInMix(track) && (
                      <TrackAudioControls
                        track={track}
                        audition={audition}
                        toggleAudition={toggleAudition}
                      />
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
              {activeMultiTracks.map((track, trackIndex) => {
                return (
                  <div
                    className={s.lane}
                    key={track.id}
                    data-track={track.id}
                    data-kind={track.kind}
                  >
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
                            anchorLost={view.timeline.unresolved.some((u) => u.clipId === c.id)}
                            editable={baseEditable}
                            selected={isSelected}
                            hasIncomingTransition={transitionEdges.incoming.has(c.id)}
                            hasOutgoingTransition={transitionEdges.outgoing.has(c.id)}
                            select={handleSelectClip}
                            onContextMenuClip={(target, e) =>
                              setContextMenu({ id: target.id, x: e.clientX, y: e.clientY })
                            }
                            toggleLock={toggleLock}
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
                        (playLoop ? '（点击循环试看切点 1.2 秒）' : '');
                      return (
                        <span
                          role="img"
                          key={t.id}
                          className={s.transition}
                          data-compact={compact || undefined}
                          data-clickable={playLoop ? 'true' : undefined}
                          data-transition-id={t.id}
                          data-transition-kind={t.kind}
                          aria-label={'转场：' + TRANSITIONS[t.kind]}
                          title={label}
                          style={{ left: (100 * seamTick) / span + '%' }}
                          onClick={
                            playLoop
                              ? (e) => {
                                  e.stopPropagation();
                                  playLoop(loopStartFrame, loopEndFrame);
                                }
                              : undefined
                          }
                        >
                          <TransitionGlyph kind={t.kind} />
                          {!compact && <span>{TRANSITIONS[t.kind]}</span>}
                        </span>
                      );
                    })}
                  </div>
                );
              })}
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
      {contextMenu && menuClip && (
        <TimelineContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          actions={[
            {
              label: '引用给导演',
              disabled: !composer,
              run: () => composer?.addReference(clipReference(menuClip)),
            },
            {
              label: menuClip.locks.locked ? '取消定稿' : '这段满意，定稿',
              disabled: !baseEditable,
              run: () => toggleLock(menuClip),
            },
          ]}
          close={() => setContextMenu(null)}
        />
      )}
    </section>
  );
}
