import { useMemo } from 'react';
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  Loading03Icon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Button, Icon } from '../../../shared/ui';
import { SelectionTools } from '../message/SelectionTools';
import { CopyMessageButton } from '../panel/ConversationMessageRow';
import { useConversationScroll } from '../panel/useConversationScroll';
import { ChatMarkdown } from '../stream/ChatMarkdown';
import { WorkLogGroup } from '../stream/WorkLogGroup';
import { groupTimelineBlocks, type ChatMessageView } from '../stream/turn-timeline';
import cards from '../stream/ChatCards.module.css';
import panel from '../panel/ConversationPanel.module.css';
import { FollowUp, type FollowUpProps } from './FollowUp';
import { SubagentAvatar, SubagentElapsed } from './SubagentVisuals';
import { SUBAGENT_STATUS_LABELS, modelShortName, type Turn } from './threads';
import row from './Assistant.module.css';
import s from './AssistantThread.module.css';

interface Props extends FollowUpProps {
  totalThreads: number;
  backToOverview: () => void;
  close: () => void;
  onOpenLink: (url: string) => void;
}

function buildSubagentTurnBlock(turn: Turn, view: WorkbenchSnapshot['view']) {
  if (!turn.items?.length) return undefined;
  const startedAt = turn.startedAt ? new Date(turn.startedAt).toISOString() : undefined;
  const completedAt = turn.finishedAt ? new Date(turn.finishedAt).toISOString() : undefined;
  const synthetic: ChatMessageView = {
    id: `sub:${turn.id}`,
    role: 'agent',
    items: turn.items,
    ...(startedAt ? { createdAt: startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    turnId: turn.id,
    status: turn.status,
  };
  const blocks = groupTimelineBlocks([synthetic], turn.status === 'running', view);
  return blocks.find((block) => block.kind === 'agent_turn');
}

function Exchange({
  turn,
  first,
  view,
  onOpenLink,
}: {
  turn: Turn;
  first: boolean;
  view: WorkbenchSnapshot['view'];
  onOpenLink: Props['onOpenLink'];
}) {
  const { status, result, task } = turn;
  const workBlock = useMemo(() => buildSubagentTurnBlock(turn, view), [turn, view]);
  const delegated = turn.origin === 'delegated' || (first && turn.origin !== 'user');

  return (
    <>
      <section className={cards.message} data-role="user">
        <div className={cards.messageBody}>
          <div className={cards.userBubble}>
            {delegated && <span className={s.originTag}>主导演委派</span>}
            <ChatMarkdown text={task} variant="bubble" onOpenLink={onOpenLink} />
          </div>
        </div>
      </section>
      <section className={cards.message} data-role="agent">
        <div className={cards.messageBody}>
          {workBlock && <WorkLogGroup turn={workBlock} onOpenLink={onOpenLink} />}
          {result && <ChatMarkdown text={result} variant="prose" onOpenLink={onOpenLink} />}
        </div>
        {status === 'completed' ? (
          <div className={s.actions}>
            {result && <CopyMessageButton text={result} />}
            {delegated && <span className={s.returnedHint}>已自动回传主导演</span>}
          </div>
        ) : (
          <div className={s.activity} role="status">
            {status === 'running' && (
              <span className={row.spin}>
                <Icon icon={Loading03Icon} size={14} />
              </span>
            )}
            {status === 'failed'
              ? '没有收到回复，请检查模型设置后重试。'
              : status === 'running' && turn.progress
                ? turn.progress
                : SUBAGENT_STATUS_LABELS[status]}
          </div>
        )}
      </section>
    </>
  );
}

const emptyMessages: WorkbenchSnapshot['session']['messages'] = [];

/** 对齐 T3 Code 子线程侧栏：展示子智能体完整工具过程与回复，结果自动回传主导演，无需手动带回。 */
export function AssistantThread({
  thread,
  totalThreads,
  snapshot,
  send,
  backToOverview,
  close,
  stop,
  onOpenLink,
}: Props) {
  const { latest, turns, title } = thread;
  const live = latest.status === 'running';
  const scroll = useConversationScroll(emptyMessages, live, turns);

  return (
    <section
      className={s.thread}
      aria-label={`${title} · ${latest.label}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <header className={s.header}>
        <Button
          variant="ghost"
          className={s.back}
          data-always={totalThreads > 1 || undefined}
          aria-label={totalThreads > 1 ? '返回子智能体列表' : '返回导演'}
          onClick={totalThreads > 1 ? backToOverview : close}
        >
          <Icon icon={ArrowLeft01Icon} size={15} />
          {totalThreads > 1 ? '全部' : '导演'}
        </Button>
        <SubagentAvatar turn={latest} framed />
        <div className={s.headerCopy}>
          <strong className={s.headerTitle} title={title}>
            {title}
          </strong>
          <span className={s.headerSub} title={latest.label}>
            {modelShortName(latest.label)} · {SUBAGENT_STATUS_LABELS[latest.status]} ·{' '}
            <SubagentElapsed key={latest.id} turn={latest} />
          </span>
        </div>
        {live && (
          <Button
            size="xs"
            iconOnly
            variant="ghost"
            className={row.stopBtn}
            aria-label="停止子智能体"
            title="停止子智能体"
            onClick={() => stop(latest)}
          >
            <Icon icon={StopIcon} size={14} />
          </Button>
        )}
        <Button
          className={s.close}
          iconOnly
          variant="ghost"
          aria-label="关闭子智能体对话"
          title="关闭"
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
            {turns.map((turn, idx) => (
              <Exchange
                key={turn.id}
                turn={turn}
                first={idx === 0}
                view={snapshot.view}
                onOpenLink={onOpenLink}
              />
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
