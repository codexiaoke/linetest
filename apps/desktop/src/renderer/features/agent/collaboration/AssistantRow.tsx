import { StopIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import {
  SubagentAvatar,
  SubagentElapsed,
  SubagentHoverCard,
  SubagentStatusIcon,
} from './SubagentVisuals';
import {
  SUBAGENT_STATUS_LABELS,
  threadPreview,
  type AssistantThreads,
  type Thread,
} from './threads';
import s from './Assistant.module.css';

/** 对齐 T3 Code `SubagentTimelineLink`：内联无框工作行 + 单行实时/结果预览 + 悬停详情卡。 */
export function AssistantRow({
  thread,
  assistants,
  inline = false,
}: {
  thread: Thread;
  assistants: AssistantThreads;
  inline?: boolean;
}) {
  const { latest, id, title } = thread;
  const { status, label } = latest;
  const open = assistants.opened?.id === id;
  const live = status === 'running';
  const preview = threadPreview(latest);
  const showPreview = Boolean(
    preview && preview !== title && preview !== SUBAGENT_STATUS_LABELS[status],
  );

  return (
    <section
      className={s.row}
      data-inline={inline || undefined}
      data-status={status}
      data-open={open || undefined}
    >
      <div className={s.rowTriggerWrap}>
        <Button
          variant="ghost"
          className={s.entry}
          aria-expanded={open}
          aria-label={`查看子智能体 · ${title} · ${label} · ${SUBAGENT_STATUS_LABELS[status]}`}
          onClick={() => (open ? assistants.close() : assistants.select(id))}
        >
          <SubagentAvatar turn={latest} showDot={false} />
          <span className={s.entryBody}>
            <span className={s.summary}>{title}</span>
            {showPreview && (
              <span className={s.preview} data-failed={status === 'failed' || undefined}>
                {preview}
              </span>
            )}
          </span>
          <span className={s.trailing}>
            <span className={s.elapsed}>
              <SubagentElapsed key={latest.id} turn={latest} />
            </span>
            <SubagentStatusIcon status={status} />
          </span>
        </Button>
        <SubagentHoverCard thread={thread} />
      </div>
      {live && (
        <Button
          size="xs"
          iconOnly
          variant="ghost"
          className={s.stopBtn}
          aria-label={`停止子智能体 ${title}`}
          title="停止子智能体"
          onClick={() => assistants.stop(latest)}
        >
          <Icon icon={StopIcon} size={13} />
        </Button>
      )}
    </section>
  );
}
