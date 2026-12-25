import { useCallback, useMemo, type ReactNode } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import type { ClipView, Send } from '../../../shared/model';
import { AssistantThread } from '../collaboration/AssistantThread';
import { namedTask } from '../collaboration/names';
import { useAssistantThreads } from '../collaboration/threads';
import { ComposerDropOverlay } from '../composer/ComposerAttachmentStrip';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import { MessageContext } from '../message/context';
import { messageTargets, type MessageNavigation } from '../message/targets';
import { ConversationComposer } from './ConversationComposer';
import { ConversationHeader } from './ConversationHeader';
import { ConversationMessages } from './ConversationMessages';
import { useConversationPanelState } from './useConversationPanelState';
import s from './ConversationPanel.module.css';

export interface ConversationPanelProps extends MessageNavigation {
  composer?: ReturnType<typeof useDirectorComposer>;
  snapshot: WorkbenchSnapshot;
  send: Send;
  clip?: ClipView | undefined;
  selection: CanvasSelectionContext | undefined;
  clearSelection: () => void;
  capturing?: boolean;
  pauseForVoice?: () => boolean;
  frame: number;
  /** 空作品专注创作态：导演居中占据主舞台，隐藏空白预览与空时间轴。 */
  focusedStudio?: boolean;
  /** 融合单层顶栏模式：与工作台顶栏齐平为 38px 窗口栏并承载右侧全局操作。 */
  fusedHeader?: boolean;
  headerActions?: ReactNode;
}

/** 参考 T3 Code 聊天面板布局：极简顶栏、无噪点消息流、底部圆角悬浮输入卡与内嵌通道/发送区。 */
export function ConversationPanel({
  composer,
  seek,
  select,
  snapshot,
  send,
  clip,
  selection,
  clearSelection,
  frame,
  capturing = false,
  pauseForVoice,
  focusedStudio = false,
  fusedHeader = false,
  headerActions,
}: ConversationPanelProps) {
  const st = useConversationPanelState({
    ...(composer ? { composer } : {}),
    snapshot,
    send,
    clip,
    selection,
    clearSelection,
    capturing,
    ...(pauseForVoice ? { pauseForVoice } : {}),
    frame,
  });

  const assistants = useAssistantThreads(snapshot, send);
  const { opened, close } = assistants;
  const { connection } = snapshot.session;
  const view = snapshot.view;
  const openExternalLink = useCallback(
    (url: string) => void send({ type: 'open_external_url', url }),
    [send],
  );
  const { permissionButtonRef, composerInputRef, hasVoiceDraftRef, setDraft, setVoiceNote } = st;
  const focusPermission = useCallback(
    () => permissionButtonRef.current?.focus(),
    [permissionButtonRef],
  );
  const editResend = useCallback(
    (text: string) => {
      hasVoiceDraftRef.current = false;
      setDraft(text);
      setVoiceNote(undefined);
      composerInputRef.current?.focus();
    },
    [hasVoiceDraftRef, setDraft, setVoiceNote, composerInputRef],
  );
  const quote = useQuote(st, !!opened, close);
  const notify = st.files.setComposerNotice;
  const targets = useMemo(
    () => messageTargets(view, snapshot.jobs, send, { seek, select }),
    [view, snapshot.jobs, send, seek, select],
  );
  const context = useMemo(() => ({ targets, quote, notify }), [targets, quote, notify]);
  const reconnectAgent = useCallback(
    () => void send({ type: 'reset_session', clearHistory: false }),
    [send],
  );

  return (
    <aside
      id="agent-sidebar"
      className={s.agent}
      data-focused-studio={focusedStudio || undefined}
      aria-label="AI 导演"
      {...st.files.dragHandlers}
    >
      {st.files.dragOver && <ComposerDropOverlay />}
      <ConversationHeader
        fusedHeader={fusedHeader}
        headerAgentId={st.derived.headerAgentId}
        headerAgentName={st.derived.headerAgentName}
        connectionStatus={connection.status}
        state={st.derived.state}
        busy={st.busy}
        canReconnect={st.canReconnect}
        hasWork={view.status !== 'empty'}
        session={snapshot.session}
        headerActions={headerActions}
        onReconnect={reconnectAgent}
        send={send}
      />
      <MessageContext value={context}>
        <div className={s.conversations} data-split={!!opened || undefined}>
          <div className={s.primaryConversation}>
            <ConversationMessages
              assistants={assistants}
              listRef={st.scroll.listRef}
              timelineRef={st.scroll.timelineRef}
              onWheel={st.scroll.onWheel}
              onScroll={st.scroll.onScroll}
              showScrollBottom={st.scroll.showScrollBottom}
              onScrollToBottom={() => st.scroll.scrollToBottom('smooth')}
              onDisableFollow={st.scroll.disableFollow}
              snapshot={snapshot}
              blocks={st.derived.blocks}
              chains={st.derived.chains}
              plans={st.derived.plans}
              busy={st.busy}
              tailHasLiveWork={st.derived.tailHasLiveWork}
              isEmptyWork={st.derived.isEmptyWork}
              showSuggestions={
                view.status === 'base' && !st.busy && !st.derived.pendingCards.length
              }
              focusedStudio={focusedStudio}
              quickActions={st.derived.quickActions}
              capturing={capturing}
              shortcutDisabled={capturing || st.derived.missingKey || st.derived.needsDisclosure}
              batchAccepting={st.batchAccepting}
              send={send}
              onOpenLink={openExternalLink}
              onFocusPermission={focusPermission}
              onEditResend={editResend}
              onSubmitShortcut={(prompt, references) =>
                void st.submitPrompt(prompt, 'shortcut', references)
              }
            />
            <ConversationComposer
              snapshot={snapshot}
              send={send}
              composer={composer}
              selection={selection}
              clearSelection={clearSelection}
              frame={frame}
              focusedStudio={focusedStudio}
              capturing={capturing}
              state={st}
              onReconnect={reconnectAgent}
            />
          </div>
          {opened && (
            <AssistantThread
              key={opened.id}
              thread={opened}
              snapshot={snapshot}
              send={send}
              close={close}
              stop={assistants.stop}
              onOpenLink={openExternalLink}
            />
          )}
        </div>
      </MessageContext>
    </aside>
  );
}

function useQuote(
  { composerInputRef, draft, model, derived, files }: ReturnType<typeof useConversationPanelState>,
  opened: boolean,
  close: () => void,
) {
  const { targets } = derived;
  const { setComposerNotice } = files;
  const quoteGap = draft && !draft.endsWith('\n') ? '\n\n' : '';
  const quote = useCallback(
    (text: string) => {
      const input = composerInputRef.current;
      if (!input || !text.trim()) return;
      if (opened) close();
      // 导演草稿里已经点名时，不能把引用悄悄交给另一位协作者。
      if (namedTask(draft, targets, model)) {
        setComposerNotice('草稿里已点名其他模型。请先发送或移除点名，再引用给导演。');
        return;
      }
      input.focus();
      input.replaceBeforeCaret(0, quoteGap + text.trim().replace(/^/gm, '> ') + '\n\n');
      if (opened) requestAnimationFrame(() => composerInputRef.current?.focus());
    },
    [composerInputRef, quoteGap, opened, close, draft, model, targets, setComposerNotice],
  );
  return quote;
}
