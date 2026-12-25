import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import type { TimelineBlock } from '../stream/timeline-types';

type Session = WorkbenchSnapshot['session'];
export type Turn = NonNullable<Session['assistantTasks']>[number];
export interface Thread {
  id: string;
  first: Turn;
  latest: Turn;
  turns: Turn[];
}

/** 同一次点名只占一行。追问更新状态与耗时，行的位置始终由第一轮决定。 */
export function groupThreads(tasks: Session['assistantTasks']) {
  const threads = new Map<string, Thread>();
  for (const turn of tasks ?? []) {
    const id = turn.threadId ?? turn.id;
    const thread = threads.get(id);
    if (thread) {
      thread.turns.push(turn);
      thread.latest = turn;
    } else threads.set(id, { id, first: turn, latest: turn, turns: [turn] });
  }
  return threads;
}

export function useAssistantThreads(snapshot: WorkbenchSnapshot, send: Send) {
  const { activeConversationId: conversationId, assistantTasks } = snapshot.session;
  const workId = snapshot.view.status === 'empty' ? undefined : snapshot.view.work.metadata.id;
  const [id, select] = useState<string>();
  useLayoutEffect(() => select(undefined), [workId, conversationId]);
  const threads = useMemo(() => groupThreads(assistantTasks), [assistantTasks]);
  const close = useCallback(() => select(undefined), []);
  const stop = (turn: Turn) => {
    if (workId && turn.status === 'running')
      void send({ type: 'stop_assistant', workId, conversationId, taskId: turn.id });
  };
  return { threads, opened: id ? threads.get(id) : undefined, select, close, stop };
}
export type AssistantThreads = ReturnType<typeof useAssistantThreads>;

/** 多条主对话消息合并成一轮时跟在该轮后，不打断流式正文。 */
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
