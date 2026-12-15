import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { WorkCommand } from '@linetest/contracts';
import {
  command,
  commands,
  type ClipView,
  type Send,
  type Timing,
  type WorkView,
} from '../../../shared/model';
import {
  buildBatchDeleteCommands,
  buildBatchLockCommands,
  buildBatchMoveCommands,
  buildPasteCommands,
  copySelection,
  type CopiedClip,
} from '../timeline-batch';
import { splitAt } from '../timeline-snap';

export interface UseTimelineClipCommandsInput {
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  baseEditable: boolean;
  timings: ReadonlyMap<string, Timing>;
  selectedIds: ReadonlySet<string>;
  allSelectedLocked: boolean;
  clipboard: readonly CopiedClip[];
  send: Send;
  select: (id: string, frame?: number) => void;
  deselect: () => void;
  setMultiIds: Dispatch<SetStateAction<readonly string[]>>;
  setClipboard: Dispatch<SetStateAction<readonly CopiedClip[]>>;
  setGroupDeltaTicks: Dispatch<SetStateAction<number | null>>;
}

function findSelectionEndTick(
  selectedIds: ReadonlySet<string>,
  timings: ReadonlyMap<string, Timing>,
): number {
  let maxEnd = 0;
  for (const id of selectedIds) {
    const t = timings.get(id);
    if (t) maxEnd = Math.max(maxEnd, t.range.endTick);
  }
  return maxEnd;
}

async function pasteClipsAndFocus(input: {
  view: WorkView;
  items: readonly CopiedClip[];
  startTick: number;
  runBatch: (list: WorkCommand[]) => Promise<boolean>;
  setMultiIds: Dispatch<SetStateAction<readonly string[]>>;
  select: (id: string, frame?: number) => void;
}): Promise<void> {
  const { commands: list, createdIds } = buildPasteCommands(
    input.view,
    input.items,
    input.startTick,
  );
  if (await input.runBatch(list)) {
    if (createdIds.length > 1) input.setMultiIds(createdIds);
    if (createdIds[0]) input.select(createdIds[0]);
  }
}

function useClipboardCommands(
  input: UseTimelineClipCommandsInput,
  runBatch: (list: WorkCommand[]) => Promise<boolean>,
) {
  const {
    view,
    tick,
    baseEditable,
    timings,
    selectedIds,
    clipboard,
    select,
    setMultiIds,
    setClipboard,
  } = input;

  const handleCopy = useCallback(() => {
    const items = copySelection(view, selectedIds);
    if (items.length) setClipboard(items);
  }, [selectedIds, setClipboard, view]);

  const handlePaste = useCallback(
    async (targetTick = tick) => {
      if (!baseEditable || !clipboard.length) return;
      await pasteClipsAndFocus({
        view,
        items: clipboard,
        startTick: targetTick,
        runBatch,
        setMultiIds,
        select,
      });
    },
    [baseEditable, clipboard, runBatch, select, setMultiIds, tick, view],
  );

  const handleDuplicate = useCallback(async () => {
    if (!baseEditable || !selectedIds.size) return;
    const items = copySelection(view, selectedIds);
    if (!items.length) return;
    await pasteClipsAndFocus({
      view,
      items,
      startTick: findSelectionEndTick(selectedIds, timings),
      runBatch,
      setMultiIds,
      select,
    });
  }, [baseEditable, runBatch, select, selectedIds, setMultiIds, timings, view]);

  return { handleCopy, handlePaste, handleDuplicate };
}

/** 封装片段级批量编辑命令：定稿锁、复制粘贴、创建副本、删除、切分与多选整组平移。 */
export function useTimelineClipCommands(input: UseTimelineClipCommandsInput) {
  const {
    view,
    clip,
    tick,
    baseEditable,
    timings,
    selectedIds,
    allSelectedLocked,
    send,
    deselect,
    setGroupDeltaTicks,
  } = input;

  const runBatch = useCallback(
    async (list: WorkCommand[]) => {
      if (!list.length) return false;
      const first = list[0];
      return send(list.length === 1 && first ? command(first) : commands(list));
    },
    [send],
  );

  const clipboardCmds = useClipboardCommands(input, runBatch);

  const toggleLock = useCallback(
    (target: ClipView) => {
      if (!baseEditable) return;
      const type = target.locks.locked ? 'unlock_clip' : 'lock_clip';
      void send(command({ type, clipId: target.id }));
    },
    [baseEditable, send],
  );

  const toggleSelectedLocks = useCallback(() => {
    if (!baseEditable) return;
    const batch = buildBatchLockCommands(view, selectedIds, !allSelectedLocked);
    if (batch.length) void runBatch(batch);
  }, [allSelectedLocked, baseEditable, runBatch, selectedIds, view]);

  const handleDeleteSelected = useCallback(async () => {
    if (!baseEditable || !selectedIds.size) return;
    const list = buildBatchDeleteCommands(view, selectedIds);
    if (list.length && (await runBatch(list))) deselect();
  }, [baseEditable, deselect, runBatch, selectedIds, view]);

  const handleSplitSelected = useCallback(() => {
    if (!baseEditable || !clip || clip.locks.locked) return;
    const range = timings.get(clip.id)?.range;
    if (!range || tick <= range.startTick || tick >= range.endTick) return;
    void send(splitAt(clip.id, tick, crypto.randomUUID()));
  }, [baseEditable, clip, send, tick, timings]);

  const handleGroupDrag = useCallback(
    (deltaTicks: number, done: boolean) => {
      if (!done) return setGroupDeltaTicks(deltaTicks);
      setGroupDeltaTicks(null);
      if (!baseEditable || !deltaTicks) return;
      const list = buildBatchMoveCommands(view, selectedIds, deltaTicks);
      if (list.length) void runBatch(list);
    },
    [baseEditable, runBatch, selectedIds, setGroupDeltaTicks, view],
  );

  return {
    runBatch,
    ...clipboardCmds,
    toggleLock,
    toggleSelectedLocks,
    handleDeleteSelected,
    handleSplitSelected,
    handleGroupDrag,
  };
}
