import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { promptReferenceLabel, type TickRange } from '@linetest/contracts';
import {
  DirectorComposerContext,
  type ClipView,
  type Timing,
  type TrackView,
  type WorkView,
} from '../../../shared/model';
import { rangeSelectClipIds } from '../timeline-batch';
import { clipReference, type TimelineMenuState } from './timeline-types';

export interface UseTimelineSelectionInput {
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  end: number;
  allClipMap: ReadonlyMap<string, ClipView>;
  timings: ReadonlyMap<string, Timing>;
  displayTracks: readonly TrackView[];
  multiIds: readonly string[];
  selection: TickRange | undefined;
  select: (id: string, frame?: number) => void;
  setMultiIds: Dispatch<SetStateAction<readonly string[]>>;
  setSelection: Dispatch<SetStateAction<TickRange | undefined>>;
  setContextMenu: Dispatch<SetStateAction<TimelineMenuState | null>>;
}

function computeNextMetaSelection(selectedIds: ReadonlySet<string>, id: string): string[] {
  const next = new Set(selectedIds);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return [...next];
}

function useSelectionDerived(input: UseTimelineSelectionInput) {
  const { view, clip, end, allClipMap, multiIds, selection, setSelection } = input;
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
  const selectedClips = useMemo(
    () =>
      [...selectedIds].flatMap((id) => {
        const found = allClipMap.get(id);
        return found ? [found] : [];
      }),
    [selectedIds, allClipMap],
  );
  const unresolvedClipIds = useMemo(
    () => new Set(view.timeline.unresolved.map((u) => u.clipId)),
    [view.timeline.unresolved],
  );
  return { range, selectedIds, selectedClips, unresolvedClipIds };
}

/** 管理时间轴单选/多选/时间段选区，并同步当前引用列表至导演输入框上下文。 */
export function useTimelineSelection(input: UseTimelineSelectionInput) {
  const {
    view,
    clip,
    tick,
    allClipMap,
    timings,
    displayTracks,
    select,
    setMultiIds,
    setContextMenu,
  } = input;
  const { range, selectedIds, selectedClips, unresolvedClipIds } = useSelectionDerived(input);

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
  }, [select, setMultiIds]);

  const handleSelectClip = useCallback(
    (id: string, frame: number, event: React.MouseEvent) => {
      setContextMenu(null);
      if (event.metaKey || event.ctrlKey) {
        const list = computeNextMetaSelection(selectedIds, id);
        setMultiIds(list);
        select(list.includes(id) ? id : (list[0] ?? ''));
        return;
      }
      if (event.shiftKey && clip && allClipMap.has(clip.id)) {
        setMultiIds(rangeSelectClipIds(displayTracks, view, clip.id, id));
        select(id);
        return;
      }
      setMultiIds([]);
      select(id, frame);
    },
    [allClipMap, clip, displayTracks, select, selectedIds, setContextMenu, setMultiIds, view],
  );

  const handleContextMenuClip = useCallback(
    (target: ClipView, event: React.MouseEvent) => {
      if (!selectedIds.has(target.id)) {
        setMultiIds([]);
        select(target.id);
      }
      setContextMenu({ kind: 'clip', id: target.id, x: event.clientX, y: event.clientY });
    },
    [select, selectedIds, setContextMenu, setMultiIds],
  );

  const baseEditable = view.status === 'base';
  const unlockedSelectedCount = selectedClips.filter((c) => !c.locks.locked).length;
  const clipEditable = Boolean(baseEditable && clip && !clip.locks.locked);
  const selectedTiming = clip ? timings.get(clip.id) : undefined;
  const canSplitClip = Boolean(
    clipEditable &&
    selectedTiming &&
    tick > selectedTiming.range.startTick &&
    tick < selectedTiming.range.endTick,
  );

  return {
    range,
    selectedIds,
    isMulti: selectedIds.size > 1,
    unlockedSelectedCount,
    allSelectedLocked: selectedClips.length > 0 && unlockedSelectedCount === 0,
    unresolvedClipIds,
    composer,
    baseEditable,
    clipEditable,
    canSplitClip,
    deselect,
    handleSelectClip,
    handleContextMenuClip,
  };
}
