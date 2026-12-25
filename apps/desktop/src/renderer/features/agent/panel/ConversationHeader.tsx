import { useCallback, useRef, useState, type ReactNode } from 'react';
import { AiChat02Icon, Clock01Icon, Layers01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { ProviderGlyph } from '../settings/ProviderGlyph';
import { HistoryPopover } from './extras/HistoryPopover';
import { useDismissPopovers } from './useDerivedSessionState';
import s from './ConversationHeader.module.css';

export interface ConversationHeaderProps {
  readonly fusedHeader: boolean;
  readonly headerAgentId: string | undefined;
  readonly headerAgentName: string;
  readonly connectionStatus: WorkbenchSnapshot['session']['connection']['status'];
  readonly state: string;
  readonly busy: boolean;
  readonly canReconnect: boolean;
  readonly hasWork: boolean;
  readonly session: WorkbenchSnapshot['session'];
  readonly subagentCount?: number;
  readonly runningSubagentCount?: number;
  readonly subagentsOpen?: boolean;
  readonly onToggleSubagents?: () => void;
  readonly headerActions?: ReactNode;
  readonly onReconnect: () => void;
  readonly send: Send;
}

function SubagentsHeaderButton({
  count,
  runningCount,
  open,
  onClick,
}: {
  count: number;
  runningCount: number;
  open: boolean;
  onClick: () => void;
}) {
  if (count <= 0) return null;
  const title =
    runningCount > 0
      ? `${runningCount} 个子智能体运行中（共 ${count} 个）`
      : `查看全部 ${count} 个子智能体`;
  return (
    <Button
      size="xs"
      variant="ghost"
      className={s.subagentsBtn}
      data-active={open || undefined}
      data-running={runningCount > 0 || undefined}
      aria-label={`子智能体（${count}）`}
      aria-expanded={open}
      title={title}
      onClick={onClick}
    >
      <Icon icon={Layers01Icon} size={13} />
      <span className={s.subagentsCount}>{count}</span>
      {runningCount > 0 && <span className={s.subagentsDot} aria-hidden="true" />}
    </Button>
  );
}

function HeaderStatusControl({
  canReconnect,
  busy,
  connectionStatus,
  state,
  onReconnect,
}: Pick<
  ConversationHeaderProps,
  'busy' | 'state' | 'canReconnect' | 'connectionStatus' | 'onReconnect'
>) {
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

function historyControls(
  busy: boolean,
  agent: string | undefined,
  hasWork: boolean,
  session: WorkbenchSnapshot['session'],
) {
  const canSwitch = !busy || agent === 'builtin';
  return {
    canSwitch,
    showNewConversation:
      hasWork &&
      canSwitch &&
      (busy || session.messages.length > 0 || session.conversations?.length > 0),
  };
}

function HeaderIdentity({
  headerAgentId,
  headerAgentName,
  connectionStatus,
  state,
  busy,
}: Pick<
  ConversationHeaderProps,
  'headerAgentId' | 'headerAgentName' | 'connectionStatus' | 'state' | 'busy'
>) {
  const titleText = headerAgentId ? `AI 导演 · ${headerAgentName}` : 'AI 导演';
  const dotStatus = busy && connectionStatus === 'ready' ? 'connecting' : connectionStatus;
  return (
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
  );
}

/** 导演面板顶栏：智能体身份、子智能体总览入口、会话历史切换与新建入口。 */
export function ConversationHeader({
  fusedHeader,
  headerAgentId,
  headerAgentName,
  connectionStatus,
  state,
  busy,
  canReconnect,
  hasWork,
  session,
  subagentCount = 0,
  runningSubagentCount = 0,
  subagentsOpen = false,
  onToggleSubagents,
  headerActions,
  onReconnect,
  send,
}: ConversationHeaderProps) {
  const { conversations = [] } = session;
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyMenuRef = useRef<HTMLDivElement>(null);

  useDismissPopovers(
    historyOpen,
    historyMenuRef,
    useCallback(() => setHistoryOpen(false), []),
  );
  const { canSwitch, showNewConversation } = historyControls(busy, headerAgentId, hasWork, session);

  return (
    <header className={s.header} data-fused={fusedHeader || undefined}>
      <HeaderIdentity
        headerAgentId={headerAgentId}
        headerAgentName={headerAgentName}
        connectionStatus={connectionStatus}
        state={state}
        busy={busy}
      />
      <div className={s.headerMeta} ref={historyMenuRef}>
        {hasWork && onToggleSubagents && (
          <SubagentsHeaderButton
            count={subagentCount}
            runningCount={runningSubagentCount}
            open={subagentsOpen}
            onClick={() => {
              setHistoryOpen(false);
              onToggleSubagents();
            }}
          />
        )}
        {hasWork && conversations.length > 0 && (
          <Button
            iconOnly
            className={s.resetBtn}
            aria-label="历史会话"
            aria-expanded={historyOpen}
            title={`历史会话（${conversations.length}）`}
            disabled={!canSwitch}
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
          <HistoryPopover session={session} send={send} onClose={() => setHistoryOpen(false)} />
        )}
      </div>
    </header>
  );
}
