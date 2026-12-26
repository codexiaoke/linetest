import type { RefObject, UIEvent, WheelEvent } from 'react';
import { ArrowDown01Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons';
import type { PromptReference, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { AssistantRow } from '../collaboration/AssistantRow';
import {
  partitionTurnSubagents,
  withAssistants,
  type AssistantThreads,
} from '../collaboration/threads';
import { SelectionTools } from '../message/SelectionTools';
import { DirectorStart } from '../composer/DirectorActions';
import type { Card } from '../review/card-responses';
import type { TimelineBlock } from '../stream/timeline-types';
import { ConversationBlockRow } from './ConversationMessageRow';
import type { QuickActionItem } from './panel-helpers';
import s from './ConversationPanel.module.css';

export interface ConversationMessagesProps {
  readonly assistants: AssistantThreads;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly timelineRef: RefObject<HTMLDivElement | null>;
  readonly onWheel: (e: WheelEvent<HTMLDivElement>) => void;
  readonly onScroll: (e: UIEvent<HTMLDivElement>) => void;
  readonly showScrollBottom: boolean;
  readonly onScrollToBottom: () => void;
  readonly onDisableFollow: () => void;
  readonly snapshot: WorkbenchSnapshot;
  readonly blocks: readonly TimelineBlock[];
  readonly chains: ReadonlyMap<string, readonly Card[]>;
  readonly plans: ReadonlyMap<string, readonly Card[]>;
  readonly busy: boolean;
  readonly tailHasLiveWork: boolean;
  readonly isEmptyWork: boolean;
  readonly showSuggestions: boolean;
  readonly focusedStudio: boolean;
  readonly quickActions: readonly QuickActionItem[];
  readonly capturing: boolean;
  readonly shortcutDisabled: boolean;
  readonly batchAccepting: boolean;
  readonly send: Send;
  readonly onOpenLink: (url: string) => void;
  readonly onFocusPermission: () => void;
  readonly onEditResend: (text: string) => void;
  readonly onSubmitShortcut: (prompt: string, references?: PromptReference[]) => void;
}

function EmptyConversationHero({
  hasWork,
  quickActions,
  shortcutDisabled,
  onSubmitShortcut,
}: {
  hasWork: boolean;
  quickActions: readonly QuickActionItem[];
  shortcutDisabled: boolean;
  onSubmitShortcut: (prompt: string) => void;
}) {
  return (
    <div className={s.emptyHero}>
      <h3>告诉我你想怎么改这条视频</h3>
      <p>
        {hasWork
          ? '点下面常用指令直接开始，或在下方打字、按住空格说话。'
          : '打开或新建作品后即可对话。'}
      </p>
      {quickActions.length > 0 && (
        <ul className={s.directorEntries} aria-label="快捷指令">
          {quickActions.map((action) => (
            <li key={action.label}>
              <Button disabled={shortcutDisabled} onClick={() => onSubmitShortcut(action.prompt)}>
                {action.label}
                <Icon icon={ArrowRight01Icon} size={14} />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 对话消息流、空态快捷引导与滚动到底部悬浮按钮。 */
export function ConversationMessages(props: ConversationMessagesProps) {
  const { connection, messages } = props.snapshot.session;
  const view = props.snapshot.view;
  const hideAutoAccepted = props.snapshot.agentPermissionMode !== 'approval_required';
  const { byTurn, standalone } = partitionTurnSubagents(props.blocks, props.assistants.threads);
  const rows = withAssistants(props.blocks, messages, standalone);
  const empty = messages.length + rows.length === 0;
  const showEmptyHero = empty && !props.busy && !props.isEmptyWork;
  const showDirectorStart =
    props.showSuggestions && props.isEmptyWork && empty && view.status !== 'empty';

  return (
    <div className={s.messagesStage}>
      <div
        ref={props.listRef}
        className={s.messages}
        onWheel={props.onWheel}
        onScroll={props.onScroll}
      >
        {showEmptyHero && (
          <EmptyConversationHero
            hasWork={view.status !== 'empty'}
            quickActions={props.quickActions}
            shortcutDisabled={props.shortcutDisabled}
            onSubmitShortcut={(prompt) => props.onSubmitShortcut(prompt)}
          />
        )}
        {(!empty || props.busy) && (
          <div ref={props.timelineRef} className={s.timeline}>
            {rows.map((block) => {
              if (block.kind === 'assistant') {
                return (
                  <AssistantRow
                    key={block.id}
                    thread={block.thread}
                    assistants={props.assistants}
                  />
                );
              }
              const turnSubagents = block.kind === 'agent_turn' ? byTurn.get(block.id) : undefined;
              return (
                <ConversationBlockRow
                  key={block.id}
                  block={block}
                  chains={props.chains}
                  plans={props.plans}
                  hideAutoAccepted={hideAutoAccepted}
                  view={view}
                  busy={props.busy}
                  batchAccepting={props.batchAccepting}
                  send={props.send}
                  onOpenLink={props.onOpenLink}
                  onToggleDisclosure={props.onDisableFollow}
                  onFocusPermission={props.onFocusPermission}
                  onEditResend={props.onEditResend}
                  assistants={turnSubagents ? props.assistants : undefined}
                  turnSubagents={turnSubagents}
                  onOpenSubagentTaskId={props.assistants.selectByTaskId}
                />
              );
            })}
            {props.busy && !props.tailHasLiveWork && (
              <div className={s.workingRow} role="status">
                <span className={s.workingDot} aria-hidden="true" />
                <span>{connection.status === 'ready' ? '正在构思…' : '正在连接 AI 导演…'}</span>
              </div>
            )}
          </div>
        )}
        {showDirectorStart && (
          <DirectorStart
            startDraft={props.onEditResend}
            submit={(prompt, references) => props.onSubmitShortcut(prompt, references)}
            assets={view.work.assets}
            analysis={props.snapshot.assetAnalysis}
            capturing={props.capturing}
            disabled={props.shortcutDisabled}
            focusedStudio={props.focusedStudio}
            onImportMedia={
              view.status === 'base' ? () => void props.send({ type: 'import_asset' }) : undefined
            }
          />
        )}
      </div>
      <SelectionTools listRef={props.listRef} pause={props.onDisableFollow} />
      {props.showScrollBottom && (
        <Button
          size="xs"
          variant="subtle"
          className={s.scrollBottomBtn}
          aria-label="滚动到底部"
          onClick={props.onScrollToBottom}
        >
          <Icon icon={ArrowDown01Icon} size={12} />
          滚动到底部
        </Button>
      )}
    </div>
  );
}
