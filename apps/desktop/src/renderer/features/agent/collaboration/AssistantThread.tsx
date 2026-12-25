import { useContext } from 'react';
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowTurnBackwardIcon,
  Cancel01Icon,
  Loading03Icon,
} from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { FollowUp, type FollowUpProps } from './FollowUp';
import { Button, Icon } from '../../../shared/ui';
import { MessageContext } from '../message/context';
import { SelectionTools } from '../message/SelectionTools';
import { CopyMessageButton } from '../panel/ConversationMessageRow';
import { useConversationScroll } from '../panel/useConversationScroll';
import { ChatMarkdown } from '../stream/ChatMarkdown';
import cards from '../stream/ChatCards.module.css';
import panel from '../panel/ConversationPanel.module.css';
import { AssistantGlyph, states } from './AssistantRow';
import type { Turn } from './threads';
import s from './Assistant.module.css';

interface Props extends FollowUpProps {
  close: () => void;
  onOpenLink: (url: string) => void;
}

function Exchange({ turn, onOpenLink }: { turn: Turn; onOpenLink: Props['onOpenLink'] }) {
  const context = useContext(MessageContext);
  const { status, result, task } = turn;
  return (
    <>
      <section className={cards.message} data-role="user">
        <div className={cards.messageBody}>
          <div className={cards.userBubble}>
            <ChatMarkdown text={task} variant="bubble" onOpenLink={onOpenLink} />
          </div>
        </div>
      </section>
      <section className={cards.message} data-role="agent">
        {result && (
          <div className={cards.messageBody}>
            <ChatMarkdown text={result} variant="prose" onOpenLink={onOpenLink} />
          </div>
        )}
        {status === 'completed' ? (
          <div className={s.actions}>
            <CopyMessageButton text={result} />
            <Button size="xs" title="引用到导演输入框" onClick={() => context?.quote(result)}>
              <Icon icon={ArrowTurnBackwardIcon} size={13} />
              带回导演
            </Button>
          </div>
        ) : (
          <div className={s.activity} role="status">
            {status === 'running' && (
              <span className={s.spin}>
                <Icon icon={Loading03Icon} size={14} />
              </span>
            )}
            {status === 'failed' ? '没有收到回复，请检查模型设置后重试。' : states[status]}
          </div>
        )}
      </section>
    </>
  );
}

const emptyMessages: WorkbenchSnapshot['session']['messages'] = [];

/** 同一任务的多轮始终使用独立的阅读位置，面板收起后任务仍继续。 */
export function AssistantThread({ thread, snapshot, send, close, stop, onOpenLink }: Props) {
  const { first, latest, turns } = thread;
  const scroll = useConversationScroll(emptyMessages, latest.status === 'running', turns);
  return (
    <section
      className={s.thread}
      aria-label={latest.label + ' 的协作对话'}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <header className={s.header}>
        <Button className={s.back} aria-label="返回导演" onClick={close}>
          <Icon icon={ArrowLeft01Icon} size={15} />
          导演
        </Button>
        <AssistantGlyph turn={latest} />
        <strong className={s.summary} title={first.task}>
          {first.task}
        </strong>
        <span className={s.status}>{states[latest.status]}</span>
        <Button
          className={s.close}
          iconOnly
          aria-label="关闭协作对话"
          title="关闭协作对话"
          onClick={close}
        >
          <Icon icon={Cancel01Icon} size={15} />
        </Button>
      </header>
      <div className={panel.messagesStage}>
        <div
          className={panel.messages}
          ref={scroll.listRef}
          onWheel={scroll.onWheel}
          onScroll={scroll.onScroll}
        >
          <div className={panel.timeline} ref={scroll.timelineRef}>
            {turns.map((turn) => (
              <Exchange key={turn.id} turn={turn} onOpenLink={onOpenLink} />
            ))}
          </div>
        </div>
        <SelectionTools listRef={scroll.listRef} pause={scroll.disableFollow} />
        {scroll.showScrollBottom && (
          <Button
            className={panel.scrollBottomBtn}
            size="xs"
            variant="subtle"
            onClick={() => scroll.scrollToBottom('smooth')}
          >
            <Icon icon={ArrowDown01Icon} size={12} />
            滚动到底部
          </Button>
        )}
      </div>
      <FollowUp
        thread={thread}
        snapshot={snapshot}
        send={send}
        stop={stop}
        bottom={scroll.scrollToBottom}
      />
    </section>
  );
}
