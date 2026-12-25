import { Delete02Icon, PlusSignIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Button, Icon, type Send } from '../../shared';
import { formatClockTime } from '../../stream/timeline-types';
import { agentDisplayName } from '../panel-helpers';
import s from '../ConversationHeader.module.css';

/** 导演面板顶栏的会话管理浮层，负责新建、切换与删除历史会话。 */
export function HistoryPopover({
  session,
  send,
  onClose,
}: {
  session: WorkbenchSnapshot['session'];
  send: Send;
  onClose: () => void;
}) {
  const { conversations, activeConversationId, runningConversationId, runningConversationIds } =
    session;
  const runningIds = new Set(
    runningConversationIds ?? (runningConversationId ? [runningConversationId] : []),
  );
  return (
    <div className={s.historyPopover} role="dialog" aria-label="会话列表">
      <div className={s.historyHead}>
        <span>会话管理（{conversations.length}）</span>
        <Button
          size="xs"
          variant="ghost"
          className={s.historyNewBtn}
          onClick={() => {
            onClose();
            void send({ type: 'create_conversation' });
          }}
        >
          <Icon icon={PlusSignIcon} size={11} />
          新建
        </Button>
      </div>
      <div className={s.historyList}>
        {conversations.map((conv) => {
          const running = runningIds.has(conv.id);
          const active = conv.id === activeConversationId;
          const meta = [
            conv.messageCount > 0 ? `${conv.messageCount} 条` : '空对话',
            conv.agentId ? agentDisplayName(conv.agentId) : undefined,
            formatClockTime(conv.updatedAt),
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <div key={conv.id} className={s.historyRow} data-active={active || undefined}>
              <Button
                variant="ghost"
                className={s.historySelectBtn}
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  onClose();
                  if (!active) void send({ type: 'select_conversation', conversationId: conv.id });
                }}
              >
                <span className={s.historyItemTitle}>{conv.title}</span>
                <span className={s.historyItemMeta}>{meta}</span>
              </Button>
              {running && <span className={s.running}>制作中</span>}
              {active && (
                <span className={s.historyCheck} aria-hidden="true">
                  <Icon icon={Tick02Icon} size={12} />
                </span>
              )}
              <Button
                iconOnly
                variant="ghost"
                className={s.historyDeleteBtn}
                aria-label={`删除会话 ${conv.title}`}
                disabled={running}
                title="删除会话"
                onClick={() => void send({ type: 'delete_conversation', conversationId: conv.id })}
              >
                <Icon icon={Delete02Icon} size={12} />
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
