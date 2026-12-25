import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import type { TimelineBlock } from '../stream/timeline-types';

type Session = WorkbenchSnapshot['session'];
export type Turn = NonNullable<Session['assistantTasks']>[number];

export interface Thread {
  readonly id: string;
  readonly title: string;
  readonly first: Turn;
  readonly latest: Turn;
  readonly turns: Turn[];
}

export const SUBAGENT_STATUS_LABELS: Record<Turn['status'], string> = {
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  interrupted: '已停止',
};

/** 剥离 Markdown 标记，产出与 T3 Code 子智能体行一致的单行紧凑摘要预览。 */
export function formatCompactPreview(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const line = raw
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/[*`#>]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!line) return undefined;
  return line.length > 140 ? line.slice(0, 140) + '…' : line;
}

export function threadPreview(turn: Turn): string | undefined {
  if (turn.status === 'running') {
    return formatCompactPreview(turn.progress) ?? formatCompactPreview(turn.result);
  }
  if (turn.status === 'failed') {
    return formatCompactPreview(turn.result) ?? '未能完成任务，请检查模型配置后重试';
  }
  return formatCompactPreview(turn.result) ?? formatCompactPreview(turn.progress);
}

export function modelShortName(label: string): string {
  return label.split(' / ').at(-1)?.trim() || label;
}

export function subagentGlyphId(turn: Pick<Turn, 'agentId' | 'target'>): string {
  if (turn.agentId) return turn.agentId;
  if (turn.target === 'codex') return 'codex';
  if (turn.target?.startsWith('acp:')) return turn.target.slice(4);
  return 'builtin';
}

/** 同一次委派只占一行；后续追问更新状态、耗时与预览，行位置保持由首次发起决定。 */
export function groupThreads(tasks: Session['assistantTasks']): Map<string, Thread> {
  const threads = new Map<string, Thread>();
  for (const turn of tasks ?? []) {
    const id = turn.threadId ?? turn.id;
    const existing = threads.get(id);
    if (existing) {
      existing.turns.push(turn);
      threads.set(id, { ...existing, latest: turn });
    } else {
      const title = (turn.title?.trim() || turn.task.replace(/\s+/gu, ' ')).trim();
      threads.set(id, { id, title, first: turn, latest: turn, turns: [turn] });
    }
  }
  return threads;
}

export function summarizeSubagentCounts(threads: ReadonlyMap<string, Thread>): string {
  let running = 0;
  let completed = 0;
  let failed = 0;
  let stopped = 0;
  for (const thread of threads.values()) {
    const st = thread.latest.status;
    if (st === 'running') running += 1;
    else if (st === 'completed') completed += 1;
    else if (st === 'failed') failed += 1;
    else stopped += 1;
  }
  const parts: string[] = [];
  if (running) parts.push(`${running} 运行中`);
  if (completed) parts.push(`${completed} 已完成`);
  if (failed) parts.push(`${failed} 失败`);
  if (stopped) parts.push(`${stopped} 已停止`);
  return parts.join(' · ');
}

export function useAssistantThreads(snapshot: WorkbenchSnapshot, send: Send) {
  const { activeConversationId: conversationId, assistantTasks } = snapshot.session;
  const workId = snapshot.view.status === 'empty' ? undefined : snapshot.view.work.metadata.id;
  const [selectedId, setSelectedId] = useState<string>();
  const [overviewOpen, setOverviewOpen] = useState(false);

  useLayoutEffect(() => {
    setSelectedId(undefined);
    setOverviewOpen(false);
  }, [workId, conversationId]);

  const threads = useMemo(() => groupThreads(assistantTasks), [assistantTasks]);
  const runningCount = useMemo(
    () => [...threads.values()].filter((t) => t.latest.status === 'running').length,
    [threads],
  );
  const opened = selectedId ? threads.get(selectedId) : undefined;
  const panelOpen = Boolean(opened || (overviewOpen && threads.size > 0));

  const select = useCallback((id: string) => {
    setSelectedId(id);
  }, []);
  const selectByTaskId = useCallback(
    (taskId: string) => {
      for (const thread of threads.values()) {
        if (thread.id === taskId || thread.turns.some((t) => t.id === taskId)) {
          setSelectedId(thread.id);
          return;
        }
      }
    },
    [threads],
  );
  const toggleOverview = useCallback(() => {
    if (opened || overviewOpen) {
      setSelectedId(undefined);
      setOverviewOpen(false);
    } else {
      setOverviewOpen(true);
    }
  }, [opened, overviewOpen]);
  const backToOverview = useCallback(() => {
    setSelectedId(undefined);
    setOverviewOpen(true);
  }, []);
  const close = useCallback(() => {
    setSelectedId(undefined);
    setOverviewOpen(false);
  }, []);
  const stop = useCallback(
    (turn: Turn) => {
      if (workId && turn.status === 'running') {
        void send({ type: 'stop_assistant', workId, conversationId, taskId: turn.id });
      }
    },
    [workId, conversationId, send],
  );

  return {
    threads,
    runningCount,
    opened,
    overviewOpen: !opened && overviewOpen && threads.size > 0,
    panelOpen,
    select,
    selectByTaskId,
    toggleOverview,
    backToOverview,
    close,
    stop,
  };
}

export type AssistantThreads = ReturnType<typeof useAssistantThreads>;

/** 子智能体行跟随其发起时的锚点消息插在主对话流中，不打断主导演流式正文。 */
export function withAssistants(
  blocks: readonly TimelineBlock[],
  messages: Session['messages'],
  threads: ReadonlyMap<string, Thread>,
) {
  if (!threads.size) return blocks;
  const positions = new Map(messages.map((message, i) => [message.id, i]));
  const rows: (TimelineBlock | { kind: 'assistant'; thread: Thread; id: string })[] = [];
  let i = 0;
  for (const thread of threads.values()) {
    const { anchor } = thread.first;
    const boundary = anchor ? (positions.get(anchor) ?? Infinity) : -1;
    while (i < blocks.length) {
      const block = blocks[i];
      if (!block || (positions.get(block.id) ?? Infinity) > boundary) break;
      rows.push(block);
      i++;
    }
    rows.push({ kind: 'assistant', thread, id: thread.id });
  }
  return rows.concat(blocks.slice(i));
}
