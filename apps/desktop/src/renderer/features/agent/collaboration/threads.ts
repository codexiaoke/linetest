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

function findThreadIdByTask(
  threads: ReadonlyMap<string, Thread>,
  taskId: string,
): string | undefined {
  for (const thread of threads.values()) {
    if (thread.id === taskId || thread.turns.some((t) => t.id === taskId)) return thread.id;
  }
  return undefined;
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
  const overview = !opened && overviewOpen && threads.size > 0;
  const panelOpen = Boolean(opened || overview);

  const select = useCallback((id: string) => setSelectedId(id), []);
  const selectByTaskId = useCallback(
    (taskId: string) => {
      const found = findThreadIdByTask(threads, taskId);
      if (found) setSelectedId(found);
    },
    [threads],
  );
  const toggleOverview = useCallback(() => {
    const openNow = Boolean(opened || overviewOpen);
    setSelectedId(undefined);
    setOverviewOpen(!openNow);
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

  return useMemo(
    () => ({
      threads,
      runningCount,
      opened,
      overviewOpen: overview,
      panelOpen,
      select,
      selectByTaskId,
      toggleOverview,
      backToOverview,
      close,
      stop,
    }),
    [
      threads,
      runningCount,
      opened,
      overview,
      panelOpen,
      select,
      selectByTaskId,
      toggleOverview,
      backToOverview,
      close,
      stop,
    ],
  );
}

export type AssistantThreads = ReturnType<typeof useAssistantThreads>;

/** 将子智能体线程归属到发起它的主导演回合内（位于最终回复上方），仅无归属的孤立线程留在外层流。 */
export function partitionTurnSubagents(
  blocks: readonly TimelineBlock[],
  threads: ReadonlyMap<string, Thread>,
): {
  readonly byTurn: ReadonlyMap<string, readonly Thread[]>;
  readonly standalone: ReadonlyMap<string, Thread>;
} {
  if (!threads.size) return { byTurn: new Map(), standalone: threads };
  const turnByMsgId = new Map<string, string>();
  const turnByTurnId = new Map<string, string>();
  const turnAfterUserId = new Map<string, string>();
  blocks.forEach((block, index) => {
    if (block.kind === 'agent_turn') {
      for (const msgId of block.messageIds) turnByMsgId.set(msgId, block.id);
      if (block.turnId) turnByTurnId.set(block.turnId, block.id);
      return;
    }
    const next = blocks[index + 1];
    if (block.kind === 'user' && next?.kind === 'agent_turn') {
      turnAfterUserId.set(block.id, next.id);
    }
  });
  const byTurn = new Map<string, Thread[]>();
  const standalone = new Map<string, Thread>();
  for (const thread of threads.values()) {
    const { anchor, parentTurnId, origin } = thread.first;
    const turnBlockId =
      (anchor ? turnByMsgId.get(anchor) : undefined) ??
      (parentTurnId ? turnByTurnId.get(parentTurnId) : undefined) ??
      (origin === 'delegated' && anchor ? turnAfterUserId.get(anchor) : undefined);
    if (!turnBlockId) {
      standalone.set(thread.id, thread);
      continue;
    }
    const list = byTurn.get(turnBlockId);
    if (list) list.push(thread);
    else byTurn.set(turnBlockId, [thread]);
  }
  return { byTurn, standalone };
}

/** 无回合归属的子智能体行按锚点插入主对话流；归属回合的子智能体已由 WorkLogGroup 统一承接。 */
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
