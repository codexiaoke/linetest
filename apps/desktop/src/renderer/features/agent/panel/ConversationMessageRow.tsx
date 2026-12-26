import { memo, useContext, useEffect, useState } from 'react';
import { Copy01Icon, Edit02Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { MessageContext, copyText as writeText } from '../message/context';
import { PlanCardView } from '../cards/PlanCardView';
import { SettledModificationsGroup } from '../cards/SettledModificationsGroup';
import { UserMessageTags } from '../composer/ComposerAttachmentStrip';
import { displayDirectorPrompt } from '../composer/director-presets';
import { ReferenceChips } from '../composer/ReferenceChips';
import type { Card } from '../review/card-responses';
import { ChatItemView } from '../stream/ChatItemView';
import { ChatMarkdown } from '../stream/ChatMarkdown';
import { formatClockTime, type TimelineBlock } from '../stream/timeline-types';
import { buildTurnCardSections } from '../stream/turn-card-sections';
import { WorkLogGroup } from '../stream/WorkLogGroup';
import { AssistantRow } from '../collaboration/AssistantRow';
import type { AssistantThreads, Thread } from '../collaboration/threads';
import collab from '../collaboration/Assistant.module.css';
import cards from '../stream/ChatCards.module.css';

export function CopyMessageButton({ text }: { text: string }) {
  const context = useContext(MessageContext);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="xs"
      className={cards.copyBtn}
      aria-label="复制回复内容"
      title="复制"
      onClick={() => {
        void writeText(text, context?.notify).then(setCopied);
      }}
    >
      <Icon icon={copied ? Tick02Icon : Copy01Icon} size={12} />
      {copied ? '已复制' : '复制'}
    </Button>
  );
}

export interface ConversationBlockRowProps {
  readonly block: TimelineBlock;
  readonly chains: ReadonlyMap<string, readonly Card[]>;
  readonly plans: ReadonlyMap<string, readonly Card[]>;
  readonly hideAutoAccepted: boolean;
  readonly view: WorkbenchSnapshot['view'];
  readonly busy: boolean;
  readonly batchAccepting: boolean;
  readonly send: Send;
  readonly onOpenLink: (url: string) => void;
  readonly onToggleDisclosure: () => void;
  readonly onFocusPermission: () => void;
  readonly onEditResend: (text: string) => void;
  readonly assistants?: AssistantThreads | undefined;
  readonly turnSubagents?: readonly Thread[] | undefined;
  readonly onOpenSubagentTaskId?: ((taskId: string) => void) | undefined;
}

function buildTurnSubagentSlots(
  assistants: AssistantThreads | undefined,
  turnSubagents: readonly Thread[] | undefined,
) {
  if (!assistants || !turnSubagents?.length) {
    return { hasSubagents: false, runningCount: 0, pinned: undefined, all: undefined };
  }
  const pinnedList = turnSubagents.filter(
    (t) => t.latest.status === 'running' || t.latest.status === 'failed',
  );
  const runningCount = turnSubagents.filter((t) => t.latest.status === 'running').length;
  return {
    hasSubagents: true,
    runningCount,
    pinned: pinnedList.length ? (
      <div className={collab.pinnedSubagents}>
        {pinnedList.map((thread) => (
          <AssistantRow key={thread.id} thread={thread} assistants={assistants} inline />
        ))}
      </div>
    ) : undefined,
    all: turnSubagents.map((thread) => (
      <AssistantRow key={thread.id} thread={thread} assistants={assistants} inline />
    )),
  };
}

/** 渲染单条时间线块（用户气泡、系统提示、子智能体回执或导演回合与修改卡）。 */
export const ConversationBlockRow = memo(function ConversationBlockRow({
  block,
  chains,
  plans,
  hideAutoAccepted,
  view,
  busy,
  batchAccepting,
  send,
  onOpenLink,
  onToggleDisclosure,
  onFocusPermission,
  onEditResend,
  assistants,
  turnSubagents,
  onOpenSubagentTaskId,
}: ConversationBlockRowProps) {
  if (block.kind === 'user') {
    const userText = displayDirectorPrompt(block.text);
    return (
      <section className={cards.message} data-role="user">
        <div className={cards.messageBody}>
          <div className={cards.userBubble}>
            <UserMessageTags skills={block.skills} attachments={block.attachments} />
            <ReferenceChips references={block.references} />
            <ChatMarkdown text={userText} variant="bubble" onOpenLink={onOpenLink} />
          </div>
        </div>
        <div className={cards.userFoot}>
          <CopyMessageButton text={userText} />
          {view.status !== 'empty' && !busy && (
            <Button
              size="xs"
              className={cards.copyBtn}
              aria-label="填入输入框编辑重发"
              title="填入输入框继续编辑"
              onClick={() => onEditResend(userText)}
            >
              <Icon icon={Edit02Icon} size={12} />
              编辑重发
            </Button>
          )}
        </div>
      </section>
    );
  }
  if (block.kind === 'system') {
    return (
      <section className={cards.message} data-role="system">
        <div className={cards.messageBody}>
          <p className={cards.messageText}>{block.text}</p>
        </div>
      </section>
    );
  }
  if (block.kind === 'subagent_wake') {
    const time = formatClockTime(block.createdAt);
    const firstId = block.taskIds[0];
    return (
      <div className={collab.wakeRow} role="status">
        <Button
          variant="ghost"
          className={collab.wakeBtn}
          disabled={!firstId || !onOpenSubagentTaskId}
          onClick={() => firstId && onOpenSubagentTaskId?.(firstId)}
        >
          <span className={collab.ok} aria-hidden="true">
            <Icon icon={Tick02Icon} size={12} />
          </span>
          <span>{block.summary}</span>
          {time && <span className={collab.wakeTime}>{time}</span>}
        </Button>
      </div>
    );
  }
  const copyText = block.finalText.trim();
  // 按原创建顺序分段渲染：自动接受的修改卡默认静默不刷屏，只展示需要确认或人工审阅过的卡。
  const cardSections = buildTurnCardSections(block.cards, chains, plans, hideAutoAccepted);
  const subagentSlots = buildTurnSubagentSlots(assistants, turnSubagents);
  return (
    <section className={cards.message} data-role="agent">
      <div className={cards.messageBody}>
        <WorkLogGroup
          turn={block}
          hasSubagents={subagentSlots.hasSubagents}
          runningSubagentCount={subagentSlots.runningCount}
          pinnedSubagents={subagentSlots.pinned}
          subagents={subagentSlots.all}
          onOpenLink={onOpenLink}
          onToggleDisclosure={onToggleDisclosure}
        />
        {copyText && (
          <ChatMarkdown text={block.finalText} variant="prose" onOpenLink={onOpenLink} />
        )}
        {cardSections.map((section) =>
          section.kind === 'whole_plan' ? (
            <PlanCardView
              key={section.key}
              cards={section.cards}
              send={send}
              view={view}
              batchAccepting={batchAccepting}
            />
          ) : section.kind === 'settled_group' ? (
            <SettledModificationsGroup
              key={section.key}
              cards={section.cards}
              send={send}
              view={view}
            />
          ) : (
            <ChatItemView
              key={section.key}
              item={section.item}
              focusPermission={onFocusPermission}
              assets={view.status === 'empty' ? [] : view.work.assets}
              role="agent"
              previewId={view.status === 'preview' ? view.cardId : undefined}
              view={view}
              batchAccepting={batchAccepting}
              send={send}
            />
          ),
        )}
      </div>
      {copyText && block.status !== 'running' && (
        <div className={cards.assistantFoot}>
          <CopyMessageButton text={copyText} />
        </div>
      )}
    </section>
  );
});
