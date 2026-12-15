import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AiChat02Icon,
  Clock01Icon,
  Delete02Icon,
  PlusSignIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { ProviderGlyph } from '../settings/ProviderGlyph';
import { formatClockTime } from '../stream/timeline-types';
import { agentDisplayName } from './panel-helpers';
import s from './ConversationHeader.module.css';

type ConversationSummary = NonNullable<WorkbenchSnapshot['session']['conversations']>[number];

interface HistoryPopoverProps {
  readonly conversations: readonly ConversationSummary[];
  readonly activeConversationId: string | undefined;
  readonly send: Send;
  readonly onClose: () => void;
}

function HistoryPopover({
  conversations,
  activeConversationId,
  send,
  onClose,
}: HistoryPopoverProps) {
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

export interface ConversationHeaderProps {
  readonly fusedHeader: boolean;
  readonly headerAgentId: string | undefined;
  readonly headerAgentName: string;
  readonly connectionStatus: WorkbenchSnapshot['session']['connection']['status'];
  readonly state: string;
  readonly busy: boolean;
  readonly canReconnect: boolean;
  readonly hasWork: boolean;
  readonly messageCount: number;
  readonly conversations: readonly ConversationSummary[];
  readonly activeConversationId: string | undefined;
  readonly headerActions?: ReactNode;
  readonly onReconnect: () => void;
  readonly send: Send;
}

function HeaderStatusControl({
  canReconnect,
  busy,
  connectionStatus,
  state,
  onReconnect,
}: {
  canReconnect: boolean;
  busy: boolean;
  connectionStatus: WorkbenchSnapshot['session']['connection']['status'];
  state: string;
  onReconnect: () => void;
}) {
  if (canReconnect) {
    return (
      <Button
        size="xs"
        variant="subtle"
        className={s.statusAction}
        aria-label={`${state}，点击重新连接`}
        title="点击重新连接 AI 导演"
        onClick={onReconnect}
      >
        {state} · 重连
      </Button>
    );
  }
  if (!busy && connectionStatus !== 'connecting') return null;
  return <span className={s.statusLabel}>{state}</span>;
}

/** 导演面板顶栏：智能体身份、连接状态、会话历史切换与新建入口。 */
export function ConversationHeader({
  fusedHeader,
  headerAgentId,
  headerAgentName,
  connectionStatus,
  state,
  busy,
  canReconnect,
  hasWork,
  messageCount,
  conversations,
  activeConversationId,
  headerActions,
  onReconnect,
  send,
}: ConversationHeaderProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!historyOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(event.target as Node)) {
        setHistoryOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [historyOpen]);

  const showNewConversation = hasWork && !busy && (messageCount > 0 || conversations.length > 0);
  const titleText = headerAgentId ? `AI 导演 · ${headerAgentName}` : 'AI 导演';
  const dotStatus = busy && connectionStatus === 'ready' ? 'connecting' : connectionStatus;

  return (
    <header className={s.header} data-fused={fusedHeader || undefined}>
      <div className={s.headerTitle}>
        {headerAgentId ? (
          <ProviderGlyph id={headerAgentId} size={14} />
        ) : (
          <Icon icon={AiChat02Icon} size={15} />
        )}
        <h2 title={titleText}>AI 导演</h2>
        <span
          className={s.connection}
          role="status"
          aria-label={state}
          title={headerAgentId ? `${headerAgentName} · ${state}` : state}
          data-status={dotStatus}
        />
      </div>
      <div className={s.headerMeta} ref={historyMenuRef}>
        {hasWork && conversations.length > 0 && (
          <Button
            iconOnly
            className={s.resetBtn}
            aria-label="历史会话"
            aria-expanded={historyOpen}
            title={`历史会话（${conversations.length}）`}
            disabled={busy}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <Icon icon={Clock01Icon} size={13} />
          </Button>
        )}
        {showNewConversation && (
          <Button
            iconOnly
            className={s.resetBtn}
            aria-label="新对话"
            title="新建对话（保留历史会话）"
            onClick={() => {
              setHistoryOpen(false);
              void send({ type: 'create_conversation' });
            }}
          >
            <Icon icon={PlusSignIcon} size={13} />
          </Button>
        )}
        <HeaderStatusControl
          canReconnect={canReconnect}
          busy={busy}
          connectionStatus={connectionStatus}
          state={state}
          onReconnect={onReconnect}
        />
        {headerActions}
        {historyOpen && (
          <HistoryPopover
            conversations={conversations}
            activeConversationId={activeConversationId}
            send={send}
            onClose={() => setHistoryOpen(false)}
          />
        )}
      </div>
    </header>
  );
}
