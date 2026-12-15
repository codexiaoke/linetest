import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { clampZoom, type MarqueeRect, type TimelineMenuState } from './timeline-types';

export interface UseTimelineViewportInput {
  expanded: boolean;
  transitionCount: number;
  zoom: number;
  setZoom: (value: number) => void;
  selectedIds: ReadonlySet<string>;
  select: (id: string, frame?: number) => void;
  deselect: () => void;
  setMarquee: (rect: MarqueeRect | null) => void;
  setMultiIds: (ids: readonly string[]) => void;
  setContextMenu: (menu: TimelineMenuState | null) => void;
}

function collectMarqueeHits(
  surfaceEl: HTMLElement,
  bounds: { x1: number; x2: number; y1: number; y2: number },
  baseSelection: ReadonlySet<string>,
): string[] {
  const hit = new Set(baseSelection);
  for (const el of surfaceEl.querySelectorAll<HTMLElement>('[data-clip-id]')) {
    const box = el.getBoundingClientRect();
    const clipId = el.dataset.clipId;
    if (
      clipId &&
      box.left < bounds.x2 &&
      box.right > bounds.x1 &&
      box.top < bounds.y2 &&
      box.bottom > bounds.y1
    ) {
      hit.add(clipId);
    }
  }
  return [...hit];
}

function computeAnchoredScrollLeft(input: {
  el: HTMLElement;
  surfaceEl: HTMLElement | null;
  clientX: number;
  nextZoom: number;
}): number {
  const { el, surfaceEl, clientX, nextZoom } = input;
  const rect = el.getBoundingClientRect();
  const labelWidth = surfaceEl ? surfaceEl.offsetLeft : 0;
  const pointerInTrack = Math.max(0, clientX - rect.left - labelWidth);
  const ratio = (el.scrollLeft + pointerInTrack) / Math.max(1, el.scrollWidth - labelWidth);
  const nextTrackWidth = Math.max(1, el.clientWidth * nextZoom - labelWidth);
  return Math.max(0, ratio * nextTrackWidth - pointerInTrack);
}

/** 空白区域按住拖动拉出蓝色框选矩形，实时命中所有相交片段（支持按住 ⌘/Shift 追加框选）。 */
function useMarqueeSelection(input: {
  surface: RefObject<HTMLDivElement | null>;
  selectedIds: ReadonlySet<string>;
  select: (id: string, frame?: number) => void;
  deselect: () => void;
  setMarquee: (rect: MarqueeRect | null) => void;
  setMultiIds: (ids: readonly string[]) => void;
  setContextMenu: (menu: TimelineMenuState | null) => void;
}) {
  const { surface, selectedIds, select, deselect, setMarquee, setMultiIds, setContextMenu } = input;
  return useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, [data-clip-id], [data-transition-id], [data-timeline-ruler]')) {
        return;
      }
      const surfaceEl = surface.current;
      if (!surfaceEl) return;
      setContextMenu(null);

      const additive = e.metaKey || e.ctrlKey || e.shiftKey;
      const baseSelection = additive ? new Set(selectedIds) : new Set<string>();
      const startX = e.clientX;
      const startY = e.clientY;
      let dragging = false;

      const onMove = (ev: PointerEvent) => {
        if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
        dragging = true;
        const rect = surfaceEl.getBoundingClientRect();
        const bounds = {
          x1: Math.min(startX, ev.clientX),
          x2: Math.max(startX, ev.clientX),
          y1: Math.min(startY, ev.clientY),
          y2: Math.max(startY, ev.clientY),
        };
        setMarquee({
          left: bounds.x1 - rect.left,
          top: bounds.y1 - rect.top,
          width: bounds.x2 - bounds.x1,
          height: bounds.y2 - bounds.y1,
        });
        const list = collectMarqueeHits(surfaceEl, bounds, baseSelection);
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
    [deselect, select, selectedIds, setContextMenu, setMarquee, setMultiIds, surface],
  );
}

/** 管理时间轴滚动锚定、捏合/滚轮缩放、表面宽度测量与空白区框选。 */
export function useTimelineViewport({
  expanded,
  transitionCount,
  zoom,
  setZoom,
  selectedIds,
  select,
  deselect,
  setMarquee,
  setMultiIds,
  setContextMenu,
}: UseTimelineViewportInput) {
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
    if (!el || !transitionCount) return;
    const measure = () => setSurfaceWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, transitionCount]);

  // 时间轴区域支持 ⌘/Ctrl/Option + 滚轮与触控板双指捏合缩放，以指针所在时间点为锚点保持不漂移。
  useEffect(() => {
    if (!expanded) return;
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
      e.preventDefault();
      const prev = zoomRef.current;
      const next = clampZoom(prev * Math.exp(-e.deltaY * 0.004));
      if (next === prev) return;
      pendingScroll.current = computeAnchoredScrollLeft({
        el,
        surfaceEl: surface.current,
        clientX: e.clientX,
        nextZoom: next,
      });
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [expanded, setZoom]);

  const handleSurfacePointerDown = useMarqueeSelection({
    surface,
    selectedIds,
    select,
    deselect,
    setMarquee,
    setMultiIds,
    setContextMenu,
  });

  return { scroller, surface, surfaceWidth, handleSurfacePointerDown };
}
