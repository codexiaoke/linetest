import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { TickRange } from '@linetest/contracts';
import type { ClipView, TrackView } from '../../../shared/model';
import { isShortcutReserved } from '../../../shared/ui';
import { clampZoom, MIN_ZOOM, type TimelineMenuState } from './timeline-types';

export interface UseTimelineShortcutsInput {
  baseEditable: boolean;
  clip: ClipView | undefined;
  clipboardCount: number;
  selectedCount: number;
  displayTracks: readonly TrackView[];
  setZoom: Dispatch<SetStateAction<number>>;
  setMultiIds: Dispatch<SetStateAction<readonly string[]>>;
  setSelection: Dispatch<SetStateAction<TickRange | undefined>>;
  setContextMenu: Dispatch<SetStateAction<TimelineMenuState | null>>;
  select: (id: string, frame?: number) => void;
  deselect: () => void;
  handleCopy: () => void;
  handlePaste: () => Promise<void>;
  handleDuplicate: () => Promise<void>;
  handleDeleteSelected: () => Promise<void>;
  handleSplitSelected: () => void;
}

function handleZoomShortcut(e: KeyboardEvent, setZoom: Dispatch<SetStateAction<number>>): boolean {
  if (e.key === '=' || e.key === '+') {
    e.preventDefault();
    setZoom((z) => clampZoom(z * 1.25));
    return true;
  }
  if (e.key === '-') {
    e.preventDefault();
    setZoom((z) => clampZoom(z / 1.25));
    return true;
  }
  if (e.key === '0') {
    e.preventDefault();
    setZoom(MIN_ZOOM);
    return true;
  }
  return false;
}

function handleEditModShortcut(
  e: KeyboardEvent,
  key: string,
  ctx: UseTimelineShortcutsInput,
): void {
  // 聊天区有选中文字时，剪贴板属于原生选区，保留时间轴上的片段选择。
  if (key === 'c' && window.getSelection?.()?.isCollapsed === false) return;
  if (key === 'c' && ctx.selectedCount > 0) {
    e.preventDefault();
    ctx.handleCopy();
  } else if (key === 'v' && ctx.baseEditable && ctx.clipboardCount > 0) {
    e.preventDefault();
    void ctx.handlePaste();
  } else if (key === 'd' && ctx.baseEditable && ctx.selectedCount > 0) {
    e.preventDefault();
    void ctx.handleDuplicate();
  }
}

function handleModShortcut(e: KeyboardEvent, ctx: UseTimelineShortcutsInput): void {
  if (handleZoomShortcut(e, ctx.setZoom)) return;
  const key = e.key.toLowerCase();
  if (key === 'a') {
    e.preventDefault();
    const all = ctx.displayTracks.flatMap((t) => t.clips.map((c) => c.id));
    ctx.setMultiIds(all);
    if (all[0]) ctx.select(all[0]);
    return;
  }
  if (key === 'b' && ctx.baseEditable && ctx.clip && !ctx.clip.locks.locked) {
    e.preventDefault();
    ctx.handleSplitSelected();
    return;
  }
  handleEditModShortcut(e, key, ctx);
}

/** 绑定时间轴全局快捷键：缩放、全选、切分、复制/粘贴/副本、删除与 Esc 清除选区。 */
export function useTimelineShortcuts(input: UseTimelineShortcutsInput): void {
  const {
    baseEditable,
    clip,
    clipboardCount,
    selectedCount,
    displayTracks,
    setZoom,
    setMultiIds,
    setSelection,
    setContextMenu,
    select,
    deselect,
    handleCopy,
    handlePaste,
    handleDuplicate,
    handleDeleteSelected,
    handleSplitSelected,
  } = input;

  useEffect(() => {
    const ctx: UseTimelineShortcutsInput = {
      baseEditable,
      clip,
      clipboardCount,
      selectedCount,
      displayTracks,
      setZoom,
      setMultiIds,
      setSelection,
      setContextMenu,
      select,
      deselect,
      handleCopy,
      handlePaste,
      handleDuplicate,
      handleDeleteSelected,
      handleSplitSelected,
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutReserved(e)) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        handleModShortcut(e, ctx);
        return;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && baseEditable && selectedCount > 0) {
        e.preventDefault();
        void handleDeleteSelected();
        return;
      }
      if (e.key === 'Escape') {
        setSelection(undefined);
        setContextMenu(null);
        if (selectedCount) deselect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    baseEditable,
    clip,
    clipboardCount,
    deselect,
    displayTracks,
    handleCopy,
    handleDeleteSelected,
    handleDuplicate,
    handlePaste,
    handleSplitSelected,
    select,
    selectedCount,
    setContextMenu,
    setMultiIds,
    setSelection,
    setZoom,
  ]);
}
