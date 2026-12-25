import { useContext } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { ChatMarkdown } from '../stream/ChatMarkdown';
import type { TimelineBlock } from '../stream/timeline-types';
import { copyText, MessageContext } from '../message/context';
import s from './Assistant.module.css';

type Session = WorkbenchSnapshot['session'];
type Task = NonNullable<Session['assistantTasks']>[number];
const states = {
  running: '正在工作',
  interrupted: '已停止',
  completed: '已完成',
  failed: '未完成',
};

/** 以发起时可见的消息为锚点。多条消息合并成一轮时跟在该轮后面，不打断正在生成的正文。 */
export function withAssistants(blocks: readonly TimelineBlock[], session: Session) {
  const tasks = session.assistantTasks;
  if (!tasks?.length) return blocks;
  const positions = new Map(session.messages.map((message, i) => [message.id, i]));
  const rows: (TimelineBlock | { kind: 'assistant'; task: Task; id: string })[] = [];
  let i = 0;
  for (const task of tasks) {
    const boundary = task.anchor ? (positions.get(task.anchor) ?? Infinity) : -1;
    while (i < blocks.length) {
      const block = blocks[i];
      if (!block || (positions.get(block.id) ?? Infinity) > boundary) break;
      rows.push(block);
      i++;
    }
    rows.push({ kind: 'assistant', task, id: task.id });
  }
  return rows.concat(blocks.slice(i));
}

export function AssistantCard({
  task,
  send,
  snapshot,
  onOpenLink,
}: {
  task: Task;
  send: Send;
  snapshot: WorkbenchSnapshot;
  onOpenLink: (url: string) => void;
}) {
  const context = useContext(MessageContext);
  const { view, session } = snapshot;
  if (view.status === 'empty') return null;
  const stop = () =>
    void send({
      type: 'stop_assistant',
      taskId: task.id,
      workId: view.work.metadata.id,
      conversationId: session.activeConversationId,
    });
  return (
    <section className={s.card} data-role="agent" aria-label={task.label + ' 的协作任务'}>
      <div className={s.header}>
        <strong>{task.label}</strong>
        <small role="status">{states[task.status]}</small>
        {task.status === 'running' && (
          <Button size="xs" variant="subtle" onClick={stop}>
            停止协作
          </Button>
        )}
      </div>
      <p className={s.taskName}>{task.task}</p>
      {task.status === 'failed' && <p>没有收到完整回复，请检查模型配置和连接后重试。</p>}
      {task.status === 'completed' && (
        <>
          <div className={s.result}>
            <ChatMarkdown text={task.result} onOpenLink={onOpenLink} />
          </div>
          <div className={s.actions}>
            <Button
              size="xs"
              onClick={async () => {
                if (await copyText(task.result, context?.notify)) context?.notify('已复制');
              }}
            >
              复制
            </Button>
            <Button size="xs" variant="subtle" onClick={() => context?.quote(task.result)}>
              引用给导演
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
