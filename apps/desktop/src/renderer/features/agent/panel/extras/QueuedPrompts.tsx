import { Delete02Icon, Edit02Icon, FlashIcon, SentIcon } from '@hugeicons/core-free-icons';
import type { QueuedPromptSummary, WorkbenchSnapshot } from '@linetest/contracts';
import { Badge, Button, Icon, type Send } from '../../shared';
import s from './QueuedPrompts.module.css';

interface Props {
  session: WorkbenchSnapshot['session'];
  steering: boolean;
  idle: boolean;
  send: Send;
  onEdit: (item: QueuedPromptSummary) => Promise<void>;
}

/** 队列的顺序和去留只认主进程快照，拒收时原条目仍可操作。 */
export function QueuedPrompts({ session, steering, idle, send, onEdit }: Props) {
  const items = session.queuedPrompts;
  if (!items?.length) return null;

  return (
    <section className={s.queue} aria-label="排队消息">
      {session.queuePaused && (
        <div role="status" className={s.paused}>
          已暂停：点某一条的「立即发送」继续
        </div>
      )}
      <ol className={s.list}>
        {items.map((item) => (
          <li key={item.id} className={s.row}>
            <div className={s.content}>
              <span className={s.text} title={item.text}>
                {item.text}
              </span>
              {item.hasAttachments && <Badge>附件</Badge>}
              {item.skillCount > 0 && <Badge>{item.skillCount} 个技能</Badge>}
            </div>
            {steering && item.textOnly && (
              <Button
                iconOnly
                aria-label="改为引导"
                title="改为引导"
                onClick={() => void send({ type: 'steer_queued_prompt', id: item.id })}
              >
                <Icon icon={FlashIcon} size={14} />
              </Button>
            )}
            {idle && (
              <Button
                iconOnly
                aria-label="立即发送"
                title="立即发送"
                onClick={() => void send({ type: 'send_queued_prompt', id: item.id })}
              >
                <Icon icon={SentIcon} size={14} />
              </Button>
            )}
            {item.textOnly && (
              <Button iconOnly aria-label="编辑" title="编辑" onClick={() => void onEdit(item)}>
                <Icon icon={Edit02Icon} size={14} />
              </Button>
            )}
            <Button
              iconOnly
              aria-label="删除"
              title="删除"
              onClick={() => void send({ type: 'remove_queued_prompt', id: item.id })}
            >
              <Icon icon={Delete02Icon} size={14} />
            </Button>
          </li>
        ))}
      </ol>
    </section>
  );
}
