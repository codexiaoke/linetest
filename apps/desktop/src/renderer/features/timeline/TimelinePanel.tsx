import {
  Badge,
  Button,
  DropdownMenu,
  Icon,
  isShortcutReserved,
  Select,
  Slider,
  TextField,
  TransitionGlyph,
} from '../../shared/ui';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import {
  ArrowDown01Icon,
  Cancel01Icon,
  LockIcon,
  MagnetIcon,
  PlusSignIcon,
  SquareUnlock02Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import {
  createMediaClip,
  TICKS_PER_SECOND,
  type TrackKind,
  type TransitionSpec,
  type WorkCommand,
} from '@linetest/contracts';
import {
  activeTake,
  buildAddEffectCommand,
  buildElementClip,
  clearActiveTimelineDrag,
  command,
  commands,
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
  type EffectPresetKind,
  type ClipView,
  type Send,
  type TrackView,
  type TimelineDragPayload,
  type WorkView,
} from '../../shared/model';

import { useCaptureEvents } from '../../shared/state';
import popup from '../../shared/ui/Popup.module.css';
import { usePopup } from '../../shared/ui/usePopup';
import s from './TimelinePanel.module.css';
import { ClipStrip, type TimelinePoint } from './ClipStrip';
import { TimeRuler } from './TimeRuler';
import { TimelineContextMenu, type ContextMenuAction } from './TimelineContextMenu';
import {
  attachAnchor,
  collectAnchorGroups,
  detachAnchor,
  resolveBoundAnchorLabel,
  splitAt,
} from './timeline-snap';
import {
  buildBatchDeleteCommands,
  buildBatchLockCommands,
  buildBatchMoveCommands,
  buildPasteCommands,
  copySelection,
  rangeSelectClipIds,
  type CopiedClip,
} from './timeline-batch';

const ADD_TRACK_KINDS: readonly TrackKind[] = ['overlay', 'voice', 'audio', 'main', 'cue'];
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
        aria-label="片段出处与元素锁"
        title="查看出处绑定并管理元素级定稿锁"
        onClick={() => setOpen(!open)}
      >
        出处 {clip.provenance.length} · 锁 {clip.locks.elementIds.length}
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
                      {locked ? '解锁' : '锁定'}元素 · {id}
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

/** 选中单个片段时的台词对齐浮层：按旁白/提示片段分组展示词点、自动过滤纯标点、支持搜索并一键对齐或解除。 */
function ClipAnchorPopover({
  clip,
  tracks,
  editable,
  send,
}: {
  clip: ClipView;
  tracks: readonly TrackView[];
  editable: boolean;
  send: Send;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [query, setQuery] = useState('');
  const allGroups = useMemo(() => collectAnchorGroups(tracks, clip.id), [tracks, clip.id]);
  const filteredGroups = useMemo(
    () => (query.trim() ? collectAnchorGroups(tracks, clip.id, query) : allGroups),
    [allGroups, clip.id, query, tracks],
  );
  const bound = useMemo(() => resolveBoundAnchorLabel(tracks, clip.anchor), [tracks, clip.anchor]);

  // 当前作品没有其他可对齐的旁白词/提示点，且本片段本身未锚定时隐藏入口，保持顶栏简洁。
  if (!allGroups.length && !clip.anchor) return null;

  const toggleOpen = () => {
    setQuery('');
    setOpen(!open);
  };

  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        variant="subtle"
        className={bound ? s.anchorTriggerBound : undefined}
        disabled={!editable}
        aria-expanded={open}
        aria-label={bound ? '对齐台词：' + bound.text : '对齐台词'}
        title={
          bound
            ? `已对齐到「${bound.clipTitle} · ${bound.text}」，点击切换或解除`
            : '将当前片段起始点对齐到旁白关键词或提示点'
        }
        onClick={toggleOpen}
      >
        <span className={s.anchorTriggerText}>{bound ? '对齐 · ' + bound.text : '对齐台词'}</span>
        <Icon icon={ArrowDown01Icon} size={11} />
      </Button>
      {open && (
        <div
          ref={panel}
          className={popup.popup + ' ' + s.anchorPopup}
          popover="manual"
          role="group"
          aria-label="对齐到台词关键词"
        >
          <div className={s.anchorHead}>
            <div className={s.anchorTitleRow}>
              <strong>对齐到台词词点</strong>
              {clip.anchor && (
                <Button
                  size="xs"
                  variant="subtle"
                  disabled={!editable}
                  onClick={() => {
                    void send(detachAnchor(clip.id));
                    setOpen(false);
                  }}
                >
                  解除对齐
                </Button>
              )}
            </div>
            {bound && (
              <div className={s.anchorCurrent}>
                当前已对齐：{bound.clipTitle} · <span>{bound.text}</span>
              </div>
            )}
            <TextField
              type="search"
              value={query}
              placeholder="搜索句子或关键词…"
              aria-label="搜索台词关键词"
              className={s.anchorSearch}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className={s.anchorGroups}>
            {filteredGroups.length === 0 ? (
              <p className={s.anchorEmpty}>
                {query.trim() ? '未找到匹配的台词关键词' : '暂无可对齐的台词词点'}
              </p>
            ) : (
              filteredGroups.map((group) => (
                <section key={group.targetClipId} className={s.anchorGroup}>
                  <h4 className={s.anchorGroupTitle}>{group.targetClipTitle}</h4>
                  <div className={s.anchorWordGrid}>
                    {group.items.map((item) => {
                      const active =
                        clip.anchor?.targetClipId === item.targetClipId &&
                        clip.anchor.cueId === item.cueId;
                      return (
                        <button
                          key={item.cueId}
                          type="button"
                          className={s.anchorWord}
                          data-kind={item.kind}
                          aria-pressed={active}
                          disabled={!editable}
                          onClick={() => {
                            void send(attachAnchor(clip.id, item.targetClipId, item.cueId));
                            setOpen(false);
                          }}
                        >
                          {item.text}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        </div>
      )}
    </>
  );
}

interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame?: number) => void;
  onOpenClipSource?: (clip: ClipView) => void;
  send: Send;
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

interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function TrackAudioControls({
  track,
  editable,
  send,
}: {
  track: TrackView;
  editable: boolean;
  send: Send;
}) {
  const gainId = useId();
  const gainDb = track.gainDb ?? 0;
  const title = '轨道增益：' + track.title;
  const gainLabel = (gainDb > 0 ? '+' : '') + gainDb + 'dB';
  function setGain(gainDb: number) {
    void send(command({ type: 'set_track_audio', trackId: track.id, gainDb }));
  }

  return (
    <div className={s.trackMixer}>
      <Button
        size="xs"
        aria-label={'静音轨道：' + track.title}
        aria-pressed={Boolean(track.muted)}
        title="静音"
        disabled={!editable}
        onClick={() =>
          void send(command({ type: 'set_track_audio', trackId: track.id, muted: !track.muted }))
        }
      >
        M
      </Button>
      <Button
        size="xs"
        aria-label={'独奏轨道：' + track.title}
        aria-pressed={Boolean(track.solo)}
        title="独奏"
        disabled={!editable}
        onClick={() =>
          void send(command({ type: 'set_track_audio', trackId: track.id, solo: !track.solo }))
        }
      >
        S
      </Button>
      <Button
        size="xs"
        className={s.trackGain}
        data-adjusted={gainDb !== 0}
        aria-label={title + '（' + gainLabel + '）'}
        title="调节轨道增益，双击归零"
        disabled={!editable}
        popoverTarget={editable ? gainId : undefined}
        onDoubleClick={() => {
          if (gainDb !== 0) setGain(0);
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
          aria-label={title}
        >
          <div className={s.trackGainReadout}>
            <span>轨道增益</span>
            <span>{gainLabel}</span>
          </div>
          <Slider
            aria-label={title}
            min={-24}
            max={12}
            step={0.5}
            value={Math.max(-24, Math.min(12, gainDb))}
            onChange={setGain}
          />
        </div>
      )}
    </div>
  );
}

/** 无限可扩展语义时间轴：支持框选与修饰键多选、批量平移/复制/粘贴/删除、右键菜单与缩放手势。 */
export function TimelinePanel({ view, clip, tick, seek, select, onOpenClipSource, send }: Props) {
  const [zoom, setZoom] = useState(1),
    [snapEnabled, setSnapEnabled] = useState(true),
    [dropPreview, setDropPreview] = useState<DropPreview | null>(null),
    [transitionPreview, setTransitionPreview] = useState<TransitionDropPreview | null>(null),
    [multiIds, setMultiIds] = useState<readonly string[]>([]),
    [groupDeltaTicks, setGroupDeltaTicks] = useState<number | null>(null),
    [marquee, setMarquee] = useState<MarqueeRect | null>(null),
    [clipboard, setClipboard] = useState<readonly CopiedClip[]>([]),
    [contextMenu, setContextMenu] = useState<
      | { kind: 'clip'; x: number; y: number; clip: ClipView }
      | {
          kind: 'transition';
          x: number;
          y: number;
          transitionId: string;
          currentKind: keyof typeof TRANSITIONS;
        }
      | null
    >(null);

  const span = Math.max(10 * TICKS_PER_SECOND, ...view.timeline.clips.map((c) => c.range.endTick));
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
  const unlockedSelectedCount = selectedClips.filter((c) => !c.locks.locked).length;
  const allSelectedLocked = selectedClips.length > 0 && unlockedSelectedCount === 0;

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

  const runBatch = useCallback(
    async (list: WorkCommand[]) => {
      if (!list.length) return false;
      if (list.length === 1 && list[0]) return send(command(list[0]));
      return send(commands(list));
    },
    [send],
  );

  const handleCopy = useCallback(() => {
    if (!selectedIds.size) return;
    const copied = copySelection(view, selectedIds);
    if (copied.length) setClipboard(copied);
  }, [selectedIds, view]);

  const handlePasteAt = useCallback(
    async (targetTick: number, source: readonly CopiedClip[] = clipboard) => {
      if (!baseEditable || !source.length) return;
      const { commands: batch, createdIds } = buildPasteCommands(view, source, targetTick);
      if (await runBatch(batch)) {
        setMultiIds(createdIds);
        if (createdIds[0]) select(createdIds[0], tickFrame(targetTick, view.work.fps));
      }
    },
    [baseEditable, clipboard, runBatch, select, view],
  );

  const handleDuplicate = useCallback(() => {
    if (!baseEditable || !selectedIds.size) return;
    const copied = copySelection(view, selectedIds);
    if (!copied.length) return;
    const maxEnd = [...selectedIds].reduce(
      (max, id) => Math.max(max, timings.get(id)?.range.endTick ?? 0),
      tick,
    );
    void handlePasteAt(maxEnd, copied);
  }, [baseEditable, handlePasteAt, selectedIds, tick, timings, view]);

  const handleDeleteSelected = useCallback(() => {
    if (!baseEditable || !selectedIds.size) return;
    const batch = buildBatchDeleteCommands(view, selectedIds);
    if (!batch.length) return;
    void runBatch(batch).then((ok) => {
      if (ok) setMultiIds([]);
    });
  }, [baseEditable, runBatch, selectedIds, view]);

  const handleToggleLockSelected = useCallback(
    (lock: boolean) => {
      if (!baseEditable || !selectedIds.size) return;
      const batch = buildBatchLockCommands(view, selectedIds, lock);
      void runBatch(batch);
    },
    [baseEditable, runBatch, selectedIds, view],
  );

  const handleSplitAtPlayhead = useCallback(() => {
    if (!baseEditable) return;
    // 优先切分当前主选中片段；否则切分播放头正下方第一个未锁定片段。
    const candidate =
      (clip &&
        !clip.locks.locked &&
        range &&
        tick > range.startTick &&
        tick < range.endTick &&
        clip) ||
      displayTracks
        .flatMap((t) => t.clips)
        .find((item) => {
          if (item.locks.locked) return false;
          const r = timings.get(item.id)?.range;
          return r !== undefined && tick > r.startTick && tick < r.endTick;
        });
    if (candidate) void send(splitAt(candidate.id, tick, crypto.randomUUID()));
  }, [baseEditable, clip, displayTracks, range, send, tick, timings]);

  // 专业剪辑快捷键：缩放（⌘/Ctrl + +/-/0）、全选（⌘A）、复制粘贴副本（⌘C/V/D）、切分（⌘B）、删除（Delete/Backspace）、取消多选（Esc）。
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
        } else if (key === 'c') {
          if (selectedIds.size) {
            e.preventDefault();
            handleCopy();
          }
        } else if (key === 'v') {
          if (clipboard.length && baseEditable) {
            e.preventDefault();
            void handlePasteAt(tick);
          }
        } else if (key === 'd') {
          if (selectedIds.size && baseEditable) {
            e.preventDefault();
            handleDuplicate();
          }
        } else if (key === 'b') {
          if (baseEditable) {
            e.preventDefault();
            handleSplitAtPlayhead();
          }
        }
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey) {
        if (selectedIds.size && baseEditable) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if (e.key === 'Escape') {
        setContextMenu(null);
        if (multiIds.length) setMultiIds([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    baseEditable,
    clipboard.length,
    displayTracks,
    handleCopy,
    handleDeleteSelected,
    handleDuplicate,
    handlePasteAt,
    handleSplitAtPlayhead,
    multiIds.length,
    select,
    selectedIds.size,
    tick,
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
        if (list[0]) select(next.has(id) ? id : list[0]);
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

  const handleGroupDrag = useCallback(
    (deltaTicks: number, done: boolean) => {
      if (!done) {
        setGroupDeltaTicks(deltaTicks);
        return;
      }
      setGroupDeltaTicks(null);
      if (!baseEditable || Math.abs(deltaTicks) < 1) return;
      const batch = buildBatchMoveCommands(view, selectedIds, deltaTicks);
      void runBatch(batch);
    },
    [baseEditable, runBatch, selectedIds, view],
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
        if (list[0]) select(list[0]);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        setMarquee(null);
        if (!dragging && !additive) setMultiIds([]);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [select, selectedIds],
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

  /** 计算指定轨道上所有可放转场的相邻片段接缝，并找出离当前鼠标 X 最近的未锁定接缝。 */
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

  const applyTransitionToSeam = useCallback(
    (fromClipId: string, toClipId: string, kind: keyof typeof TRANSITIONS) => {
      if (!baseEditable) return;
      const from = timings.get(fromClipId);
      const to = timings.get(toClipId);
      if (!from || !to) return;
      const existing = view.work.transitions.find(
        (t) => t.fromClipId === fromClipId && t.toClipId === toClipId,
      );
      const transition = {
        id: existing?.id ?? crypto.randomUUID(),
        kind,
        fromClipId,
        toClipId,
        durationTicks:
          kind === 'cut'
            ? 0
            : Math.min(
                30000,
                from.range.endTick - from.range.startTick,
                to.range.endTick - to.range.startTick,
              ),
      };
      void send(command({ type: existing ? 'update_transition' : 'add_transition', transition }));
    },
    [baseEditable, send, timings, view.work.transitions],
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
      if (dropped.kind !== 'asset' && dropped.kind !== 'primitive') return;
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
    [baseEditable, runBatch, view.work.tracks],
  );

  /** 一键原子整理历史遗留的同轨重叠片段（单步撤销）。 */
  const handleResolveOverlaps = useCallback(async () => {
    if (!baseEditable || !overlaps.length) return;
    const batch: WorkCommand[] = [];
    const occupiedByTrack = new Map<string, { startTick: number; endTick: number }[]>();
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

  const handleContextMenuClip = useCallback(
    (targetClip: ClipView, e: React.MouseEvent) => {
      if (!selectedIds.has(targetClip.id)) {
        setMultiIds([]);
        select(targetClip.id);
      }
      setContextMenu({ kind: 'clip', x: e.clientX, y: e.clientY, clip: targetClip });
    },
    [select, selectedIds],
  );

  const contextActions = useMemo<ContextMenuAction[]>(() => {
    if (!contextMenu) return [];
    if (contextMenu.kind === 'transition') {
      const existing = view.work.transitions.find((t) => t.id === contextMenu.transitionId);
      if (!existing) return [];
      return [
        ...(Object.keys(TRANSITIONS) as (keyof typeof TRANSITIONS)[])
          .filter((kind) => kind !== existing.kind)
          .map((kind) => ({
            label: '替换为：' + TRANSITIONS[kind],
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
    const targetRange = timings.get(contextMenu.clip.id)?.range;
    const canSplit =
      baseEditable &&
      !contextMenu.clip.locks.locked &&
      targetRange !== undefined &&
      tick > targetRange.startTick &&
      tick < targetRange.endTick;
    return [
      ...(onOpenClipSource
        ? [
            {
              label:
                activeTake(contextMenu.clip)?.payload.kind === 'custom_scene'
                  ? '查看 / 编辑源码'
                  : '查看片段定义',
              shortcut: '双击',
              run: () => onOpenClipSource(contextMenu.clip),
            },
          ]
        : []),
      {
        label: '切分（播放头处）',
        separatorBefore: Boolean(onOpenClipSource),
        shortcut: '⌘B',
        disabled: !canSplit,
        run: () => void send(splitAt(contextMenu.clip.id, tick, crypto.randomUUID())),
      },
      {
        label: isMulti ? '复制已选 (' + selectedIds.size + ')' : '复制',
        shortcut: '⌘C',
        disabled: !selectedIds.size,
        run: handleCopy,
      },
      {
        label: '粘贴到播放头',
        shortcut: '⌘V',
        disabled: !baseEditable || !clipboard.length,
        run: () => void handlePasteAt(tick),
      },
      {
        label: isMulti ? '创建副本 (' + selectedIds.size + ')' : '创建副本',
        shortcut: '⌘D',
        disabled: !baseEditable || !selectedIds.size,
        run: handleDuplicate,
      },
      {
        label: allSelectedLocked ? '解除定稿锁定' : '锁定定稿',
        separatorBefore: true,
        disabled: !baseEditable || !selectedIds.size,
        run: () => handleToggleLockSelected(!allSelectedLocked),
      },
      {
        label: isMulti ? '删除已选 (' + unlockedSelectedCount + ')' : '删除片段',
        shortcut: '⌫',
        danger: true,
        separatorBefore: true,
        disabled: !baseEditable || unlockedSelectedCount === 0,
        run: handleDeleteSelected,
      },
    ];
  }, [
    allSelectedLocked,
    applyTransitionToSeam,
    baseEditable,
    clipboard.length,
    contextMenu,
    handleCopy,
    handleDeleteSelected,
    handleDuplicate,
    handlePasteAt,
    handleToggleLockSelected,
    isMulti,
    onOpenClipSource,
    selectedIds.size,
    send,
    tick,
    timings,
    unlockedSelectedCount,
    view.work.transitions,
  ]);

  return (
    <section className={s.timeline} aria-label="多轨语义时间轴">
      <header>
        <h2 title="时间轴" aria-label="时间轴">
          <Icon icon={TimelineIcon} />
        </h2>
        {isMulti ? (
          <div className={s.actions} role="group" aria-label="多选片段操作">
            <Badge tone="accent">已选 {selectedIds.size} 项</Badge>
            <Button size="xs" onClick={handleCopy}>
              复制
            </Button>
            <Button size="xs" disabled={!baseEditable} onClick={handleDuplicate}>
              副本
            </Button>
            <Button
              size="xs"
              disabled={!baseEditable}
              onClick={() => handleToggleLockSelected(!allSelectedLocked)}
            >
              {allSelectedLocked ? '解锁' : '锁定'}
            </Button>
            <Button
              size="xs"
              variant="danger"
              disabled={!baseEditable || unlockedSelectedCount === 0}
              onClick={handleDeleteSelected}
            >
              删除 ({unlockedSelectedCount})
            </Button>
            <Button size="xs" onClick={() => setMultiIds([])}>
              取消选择
            </Button>
          </div>
        ) : (
          clip && (
            <div className={s.actions} role="group" aria-label="片段操作">
              {clip.takes.length > 1 && (
                <Select
                  aria-label="采用候选"
                  value={clip.activeTakeId}
                  disabled={!baseEditable || clip.locks.locked}
                  options={clip.takes.map((t) => ({ value: t.id, label: t.label }))}
                  onChange={(takeId) =>
                    void send(command({ type: 'switch_take', clipId: clip.id, takeId }))
                  }
                />
              )}
              <Button
                size="xs"
                variant="subtle"
                disabled={!baseEditable}
                title={clip.locks.locked ? '解锁片段定稿锁' : '锁定片段防止误改'}
                onClick={() =>
                  void send(
                    command({
                      type: clip.locks.locked ? 'unlock_clip' : 'lock_clip',
                      clipId: clip.id,
                    }),
                  )
                }
              >
                <Icon icon={clip.locks.locked ? SquareUnlock02Icon : LockIcon} size={11} />
                {clip.locks.locked ? '解锁片段' : '锁定片段'}
              </Button>
              <ClipMetaPopover key={clip.id} clip={clip} send={send} editable={baseEditable} />
              <Button
                disabled={!editable || !range || tick <= range.startTick || tick >= range.endTick}
                title="在当前播放头切分 (⌘B)"
                onClick={() => clip && void send(splitAt(clip.id, tick, crypto.randomUUID()))}
              >
                切分
              </Button>
              <Button
                size="xs"
                disabled={!baseEditable}
                title="创建副本 (⌘D)"
                onClick={handleDuplicate}
              >
                副本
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
              <ClipAnchorPopover
                key={'anchor-' + clip.id}
                clip={clip}
                tracks={view.work.tracks}
                editable={Boolean(editable)}
                send={send}
              />
              <Button
                disabled={!editable}
                title="删除片段 (⌫)"
                onClick={() => clip && void send(command({ type: 'remove_clip', clipId: clip.id }))}
              >
                删除
              </Button>
            </div>
          )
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
                  {(track.kind === 'voice' || track.kind === 'audio') && (
                    <TrackAudioControls track={track} editable={baseEditable} send={send} />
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
              const seamPreview =
                transitionPreview?.trackId === track.id ? transitionPreview : undefined;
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
                    if (active.kind !== 'asset' && active.kind !== 'primitive') return;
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
                    const hasRoom =
                      t !== undefined &&
                      ((t.range.endTick - t.range.startTick) / span) * zoom >= 0.09;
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
                          groupDeltaTicks={isSelected ? groupDeltaTicks : null}
                          hasIncomingTransition={hasRoom && transitionEdges.incoming.has(c.id)}
                          hasOutgoingTransition={hasRoom && transitionEdges.outgoing.has(c.id)}
                          select={select}
                          onSelectClip={handleSelectClip}
                          onDoubleClickClip={onOpenClipSource}
                          onContextMenuClip={handleContextMenuClip}
                          onGroupDrag={handleGroupDrag}
                          send={send}
                          rangesForTrack={rangesForTrack}
                          onDropEffect={handleDropEffect}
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
                  {seamPreview && (
                    <div
                      className={s.transitionDropGhost}
                      data-transition-drop=""
                      data-transition-kind={seamPreview.kind}
                      style={{ left: (100 * seamPreview.seamTick) / span + '%' }}
                    >
                      <TransitionGlyph kind={seamPreview.kind} />
                      <span>{TRANSITIONS[seamPreview.kind]}</span>
                    </div>
                  )}
                  {view.work.transitions.map((t) => {
                    const from = timings.get(t.fromClipId);
                    const to = timings.get(t.toClipId);
                    if (to?.trackId !== track.id) return null;
                    const seamTick = from
                      ? Math.round((from.range.endTick + to.range.startTick) / 2)
                      : to.range.startTick;
                    const openTransitionMenu = (e: React.MouseEvent) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu({
                        kind: 'transition',
                        x: e.clientX,
                        y: e.clientY,
                        transitionId: t.id,
                        currentKind: t.kind,
                      });
                    };
                    return (
                      <Button
                        key={t.id}
                        className={s.transition}
                        data-transition-id={t.id}
                        data-transition-kind={t.kind}
                        aria-label={'转场：' + TRANSITIONS[t.kind]}
                        title={'转场：' + TRANSITIONS[t.kind] + '（点击替换或删除）'}
                        style={{ left: (100 * seamTick) / span + '%' }}
                        onClick={openTransitionMenu}
                        onContextMenu={openTransitionMenu}
                      >
                        <TransitionGlyph kind={t.kind} />
                        <span>{TRANSITIONS[t.kind]}</span>
                      </Button>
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
      {contextMenu && (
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
