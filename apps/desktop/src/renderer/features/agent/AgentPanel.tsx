import { Badge, Button, Icon, TextArea } from '../../shared/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import {
  AiChat02Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  Clock01Icon,
  Copy01Icon,
  Delete02Icon,
  PlusSignIcon,
  Shield01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import type { ClipView, Send } from '../../shared/model';
import { ChatItemView } from './ChatItemView';
import { ChatMarkdown } from './ChatMarkdown';
import { AgentChannelSelect } from './AgentChannelSelect';
import { AgentModelPicker } from './AgentModelPicker';
import { AgentPermissionPicker } from './AgentPermissionPicker';
import { DirectorStart, DirectorSuggestions } from './DirectorActions';
import {
  displayDirectorPrompt,
  formatDirectorPrompt,
  getDirectorSuggestions,
  isDirectorWorkEmpty,
  type DirectorStylePreset,
} from './director-presets';
import { ModificationReviewBar } from './ModificationReviewBar';
import type { Card } from './card-responses';
import { ProviderGlyph } from './ProviderGlyph';
import { SelectedClipQuickBar } from './SelectedClipQuickBar';
import { formatClockTime, groupTimelineBlocks } from './turn-timeline';
import { WorkLogGroup } from './WorkLogGroup';

import s from './AgentPanel.module.css';
import cards from './ChatCards.module.css';

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

function agentDisplayName(agentId: string | undefined): string {
  if (!agentId) return 'ACP 智能体';
  return AGENT_DISPLAY_NAMES[agentId] ?? agentId;
}

function reviewScope({ view, session }: WorkbenchSnapshot) {
  if (view.status !== 'empty')
    return JSON.stringify([
      view.workDirectory,
      view.work.metadata.id,
      session.activeConversationId,
    ]);
}

function modificationCards(messages: WorkbenchSnapshot['session']['messages']): Card[] {
  return messages.flatMap(({ items }) =>
    items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
  );
}

const CONNECTION_LABELS = {
  disconnected: '未连接',
  connecting: '连接中',
  ready: '已连接',
  failed: '连接失败',
};

interface Props {
  snapshot: WorkbenchSnapshot;
  send: Send;
  clip: ClipView | undefined;
  selection: CanvasSelectionContext | undefined;
  clearSelection: () => void;
  capturing?: boolean;
  frame: number;
}

function CopyMessageButton({ text }: { text: string }) {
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
        void navigator.clipboard?.writeText(text).then(() => setCopied(true));
      }}
    >
      <Icon icon={copied ? Tick02Icon : Copy01Icon} size={12} />
      {copied ? '已复制' : '复制'}
    </Button>
  );
}

/** 参考 T3 Code 聊天面板布局：极简顶栏、无噪点消息流、底部圆角悬浮输入卡与内嵌通道/发送区。 */
function ConversationPanel({
  snapshot,
  send,
  clip,
  selection,
  clearSelection,
  frame,
  capturing = false,
}: Props) {
  const [draft, setDraft] = useState(''),
    [sending, setSending] = useState(false);
  const submittingRef = useRef(false);
  const [batchAccepting, setBatchAccepting] = useState(false);
  const [directorStyle, setDirectorStyle] = useState<DirectorStylePreset>();
  const [draftPlaceholder, setDraftPlaceholder] = useState<string>();
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const latestSelection = useRef(selection);
  useEffect(() => {
    latestSelection.current = selection;
  }, [selection]);
  const list = useRef<HTMLDivElement>(null),
    timelineRef = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    lastScrollTop = useRef(0),
    programmaticScroll = useRef(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const {
      connection,
      messages,
      configOptions,
      prompting,
      conversations = [],
      activeConversationId,
    } = snapshot.session,
    view = snapshot.view;
  const currentReviewScope = reviewScope(snapshot);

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
  const busy = sending || prompting;
  const blocks = useMemo(() => groupTimelineBlocks(messages, busy), [messages, busy]);
  const latestTurn = blocks.findLast((block) => block.kind !== 'system');
  const tailHasLiveWork =
    busy && latestTurn?.kind === 'agent_turn' && latestTurn.workEntries.length > 0;
  const pendingCards = useMemo(
    () => modificationCards(messages).filter(({ status }) => status === 'pending'),
    [messages],
  );
  const isEmptyWork = view.status !== 'empty' && isDirectorWorkEmpty(view.work);
  // 试看快照含未接受的候选，快捷建议只使用正式作品。
  const suggestions =
    view.status === 'base' && !isEmptyWork && !busy ? getDirectorSuggestions(view.work) : [];
  const state =
    busy && connection.status === 'ready' ? '生成中' : CONNECTION_LABELS[connection.status];
  const headerAgentId =
    (connection.status === 'ready' ? connection.agentId : undefined) ??
    snapshot.preferredAgent?.id ??
    snapshot.detectedAgents?.[0]?.id;
  const headerAgentName = agentDisplayName(headerAgentId);
  const clipTitles = useMemo(() => {
    const map = new Map<string, string>();
    if (view.status === 'empty') return map;
    for (const track of view.work.tracks) {
      for (const item of track.clips) {
        if (item.title) map.set(item.id, item.title);
      }
    }
    return map;
  }, [view]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = list.current;
    if (!el) return;
    follow.current = true;
    setShowScrollBottom(false);
    programmaticScroll.current = true;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (behavior === 'smooth' && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: maxTop, behavior: 'smooth' });
    } else {
      el.scrollTop = maxTop;
    }
    lastScrollTop.current = el.scrollTop;
    window.requestAnimationFrame(() => {
      programmaticScroll.current = false;
    });
  }, []);

  // 流式输出和消息追加时同步锁底；避免因高度突增被 onScroll 误判为用户上滑。
  const useSyncEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
  useSyncEffect(() => {
    const el = list.current;
    if (!el) return;
    if (follow.current) {
      programmaticScroll.current = true;
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      lastScrollTop.current = el.scrollTop;
      setShowScrollBottom(false);
      window.requestAnimationFrame(() => {
        programmaticScroll.current = false;
      });
    } else {
      const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
      setShowScrollBottom(dist > 40);
    }
  }, [messages, busy]);

  // 监听内容区与视口尺寸变化（如代码块/图片撑高或窗口缩放），处于跟随时始终紧贴底部。
  useEffect(() => {
    const el = list.current;
    const content = timelineRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (follow.current) {
        programmaticScroll.current = true;
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        lastScrollTop.current = el.scrollTop;
        setShowScrollBottom(false);
        window.requestAnimationFrame(() => {
          programmaticScroll.current = false;
        });
      } else {
        setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
      }
    });
    observer.observe(el);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [messages.length]);

  const canSend = !busy && !capturing && Boolean(draft.trim()) && view.status !== 'empty';

  async function submitPrompt(rawText: string, source: 'draft' | 'shortcut') {
    const fromDraft = source === 'draft';
    const text = formatDirectorPrompt(rawText, fromDraft ? directorStyle : undefined);
    if (!text || submittingRef.current || busy || capturing || view.status === 'empty') return;
    // 两次触发可能发生在同一次渲染提交前，直接在发 IPC 前关闭闸门。
    submittingRef.current = true;
    const ctx = fromDraft ? latestSelection.current : undefined;
    setSending(true);
    scrollToBottom('auto');
    try {
      const sent = await send({ type: 'send_prompt', text, ...(ctx ? { selection: ctx } : {}) });
      if (sent && fromDraft) {
        setDraft('');
        setDraftPlaceholder(undefined);
        if (ctx && latestSelection.current === ctx) clearSelection();
      }
    } finally {
      submittingRef.current = false;
      setSending(false);
    }
  }

  return (
    <aside id="agent-sidebar" className={s.agent} aria-label="ACP 智能体">
      <header className={s.header}>
        <div className={s.headerTitle}>
          {headerAgentId ? (
            <ProviderGlyph id={headerAgentId} size={14} />
          ) : (
            <Icon icon={AiChat02Icon} size={15} />
          )}
          <h2 title={headerAgentName}>{headerAgentName}</h2>
          <span
            className={s.connection}
            role="status"
            aria-label={state}
            title={state}
            data-status={busy && connection.status === 'ready' ? 'connecting' : connection.status}
          />
        </div>
        <div className={s.headerMeta} ref={historyMenuRef}>
          {view.status !== 'empty' && conversations.length > 0 && (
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
          {view.status !== 'empty' &&
            !busy &&
            (messages.length > 0 || conversations.length > 0) && (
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
          <span className={s.statusLabel}>{state}</span>
          {historyOpen && (
            <div className={s.historyPopover} role="dialog" aria-label="会话列表">
              <div className={s.historyHead}>
                <span>会话管理（{conversations.length}）</span>
                <Button
                  size="xs"
                  variant="ghost"
                  className={s.historyNewBtn}
                  onClick={() => {
                    setHistoryOpen(false);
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
                  const time = formatClockTime(conv.updatedAt);
                  const meta = [
                    conv.messageCount > 0 ? `${conv.messageCount} 条` : '空对话',
                    conv.agentId ? agentDisplayName(conv.agentId) : undefined,
                    time,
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
                          setHistoryOpen(false);
                          if (!active) {
                            void send({ type: 'select_conversation', conversationId: conv.id });
                          }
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
                        onClick={() =>
                          void send({ type: 'delete_conversation', conversationId: conv.id })
                        }
                      >
                        <Icon icon={Delete02Icon} size={12} />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </header>

      <div className={s.messagesStage}>
        <div
          ref={list}
          className={s.messages}
          onWheel={(e) => {
            if (e.deltaY < 0) {
              follow.current = false;
              const el = e.currentTarget;
              setShowScrollBottom(el.scrollHeight - el.clientHeight - el.scrollTop > 40);
            }
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const currentTop = el.scrollTop;
            const distFromBottom = el.scrollHeight - el.clientHeight - currentTop;
            if (!programmaticScroll.current) {
              if (distFromBottom <= 32) {
                follow.current = true;
                setShowScrollBottom(false);
              } else if (currentTop < lastScrollTop.current - 2) {
                follow.current = false;
                setShowScrollBottom(distFromBottom > 40);
              } else if (!follow.current) {
                setShowScrollBottom(distFromBottom > 40);
              }
            }
            lastScrollTop.current = currentTop;
          }}
        >
          {!messages.length && !busy ? (
            view.status === 'empty' ? (
              <div className={s.emptyHero}>
                <span className={s.emptyMark} aria-hidden="true">
                  <Icon icon={AiChat02Icon} size={22} />
                </span>
                <h3>开始对话</h3>
                <p>打开或新建作品后即可对话。</p>
              </div>
            ) : isEmptyWork ? (
              <DirectorStart
                mode={snapshot.agentPermissionMode}
                send={send}
                style={directorStyle}
                selectStyle={(style) =>
                  setDirectorStyle(directorStyle === style ? undefined : style)
                }
                startDraft={(placeholder) => {
                  setDraftPlaceholder(placeholder);
                  composerInput.current?.focus();
                }}
                submit={(prompt) => void submitPrompt(prompt, 'shortcut')}
                hasVideo={view.work.assets.some((asset) => asset.kind === 'video')}
                disabled={capturing}
              />
            ) : (
              <DirectorSuggestions
                suggestions={suggestions}
                submit={(prompt) => void submitPrompt(prompt, 'shortcut')}
                disabled={capturing}
              />
            )
          ) : (
            <div ref={timelineRef} className={s.timeline}>
              {blocks.map((block) => {
                if (block.kind === 'user') {
                  return (
                    <section key={block.id} className={cards.message} data-role="user">
                      <div className={cards.messageBody}>
                        <div className={cards.userBubble}>
                          <ChatMarkdown text={displayDirectorPrompt(block.text)} variant="bubble" />
                        </div>
                      </div>
                    </section>
                  );
                }
                if (block.kind === 'system') {
                  return (
                    <section key={block.id} className={cards.message} data-role="system">
                      <div className={cards.messageBody}>
                        <p className={cards.messageText}>{block.text}</p>
                      </div>
                    </section>
                  );
                }
                const copyText = block.finalText.trim();
                return (
                  <section key={block.id} className={cards.message} data-role="agent">
                    <div className={cards.messageBody}>
                      <WorkLogGroup turn={block} showDirectorStages={block === latestTurn} />
                      {copyText && <ChatMarkdown text={block.finalText} variant="prose" />}
                      {block.cards.map((item, i) => (
                        <ChatItemView
                          key={
                            'requestId' in item
                              ? item.requestId
                              : item.kind === 'modification'
                                ? item.card.cardId
                                : i
                          }
                          item={item}
                          role="agent"
                          previewId={view.status === 'preview' ? view.cardId : undefined}
                          clipTitles={clipTitles}
                          batchAccepting={batchAccepting}
                          send={send}
                        />
                      ))}
                    </div>
                    {copyText && block.status !== 'running' && (
                      <div className={cards.assistantFoot}>
                        <CopyMessageButton text={copyText} />
                      </div>
                    )}
                  </section>
                );
              })}
              {busy && !tailHasLiveWork && (
                <div className={s.workingRow} role="status">
                  <span className={s.workingDot} aria-hidden="true" />
                  <span>
                    {connection.status === 'ready' ? '思考与生成中…' : '正在连接本地 ACP 通道…'}
                  </span>
                </div>
              )}
              <DirectorSuggestions
                suggestions={suggestions}
                submit={(prompt) => void submitPrompt(prompt, 'shortcut')}
                disabled={capturing}
              />
            </div>
          )}
        </div>
        {showScrollBottom && (
          <Button
            size="xs"
            variant="subtle"
            className={s.scrollBottomBtn}
            aria-label="滚动到底部"
            onClick={() => scrollToBottom('smooth')}
          >
            <Icon icon={ArrowDown01Icon} size={12} />
            滚动到底部
          </Button>
        )}
      </div>

      <div className={s.composerDock}>
        {connection.status === 'failed' && (
          <div className={s.errorBanner} role="alert">
            {connection.message}
          </div>
        )}

        {view.status !== 'empty' && (
          <ModificationReviewBar
            key={currentReviewScope}
            cards={pendingCards}
            send={send}
            accepting={batchAccepting}
            setAccepting={setBatchAccepting}
            readCardStatus={async (cardId) => {
              const latest = await window.linetest.getSnapshot();
              if (reviewScope(latest) === currentReviewScope)
                return modificationCards(latest.session.messages).find(
                  (card) => card.cardId === cardId,
                )?.status;
            }}
          />
        )}
        <div className={s.composerShell}>
          {clip && (
            <SelectedClipQuickBar clip={clip} send={send} editable={view.status === 'base'} />
          )}

          <form
            className={s.composerCard}
            onSubmit={(e) => {
              e.preventDefault();
              void submitPrompt(draft, 'draft');
            }}
          >
            {(selection || directorStyle) && (
              <div className={s.attachmentStrip}>
                {selection && (
                  <div className={s.contextChip}>
                    {selection.image && (
                      <img
                        src={'data:' + selection.image.mimeType + ';base64,' + selection.image.data}
                        alt="画布选区截图"
                        className={s.contextThumb}
                      />
                    )}
                    <span className={s.contextLabel}>
                      画布选区 · F{selection.frameIndex ?? frame} · {selection.aspectRatio}
                    </span>
                    <Button
                      iconOnly
                      className={s.contextClose}
                      aria-label="移除画布上下文"
                      title="移除画布上下文"
                      onClick={clearSelection}
                    >
                      <Icon icon={Cancel01Icon} size={11} />
                    </Button>
                  </div>
                )}
                {directorStyle && (
                  <div className={s.contextChip}>
                    <span className={s.contextLabel}>风格：{directorStyle.label}</span>
                    <Button
                      iconOnly
                      className={s.contextClose}
                      aria-label="移除成片风格"
                      title="移除成片风格"
                      onClick={() => setDirectorStyle(undefined)}
                    >
                      <Icon icon={Cancel01Icon} size={11} />
                    </Button>
                  </div>
                )}
              </div>
            )}

            <TextArea
              ref={composerInput}
              className={s.composerInput}
              aria-label="智能体指令"
              placeholder={
                view.status === 'empty'
                  ? '打开或新建作品后即可提问…'
                  : (draftPlaceholder ?? '描述想做的视频，或框选画面提问…')
              }
              value={draft}
              disabled={busy || view.status === 'empty'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (
                  (e.key === 'Enter' && !e.shiftKey) ||
                  ((e.ctrlKey || e.metaKey) && e.key === 'Enter')
                ) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />

            <div className={s.composerFooter}>
              <AgentPermissionPicker mode={snapshot.agentPermissionMode} send={send} />
              <div className={s.footerActions}>
                <AgentModelPicker
                  preferred={snapshot.preferredAgent}
                  detected={snapshot.detectedAgents}
                  agentConfigs={snapshot.agentConfigs}
                  activeAgentId={connection.status === 'ready' ? connection.agentId : undefined}
                  connectionStatus={connection.status}
                  configOptions={configOptions}
                  send={send}
                />
                {busy ? (
                  <Button
                    type="button"
                    className={s.stopCircle}
                    aria-label="停止生成"
                    title="停止本轮生成"
                    onClick={() => void send({ type: 'cancel_prompt' })}
                  >
                    <span className={s.stopSquare} aria-hidden="true" />
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    className={s.sendCircle}
                    aria-label="发送"
                    title="发送 (Enter)"
                    disabled={!canSend}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path
                        d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </Button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </aside>
  );
}

/** 设置页与对话侧栏共用通道选择器。活跃通道仅在宿主握手成功后显示。 */
export function AgentPanel(
  props: Props | { mode: 'settings'; snapshot: WorkbenchSnapshot; send: Send },
) {
  if (!('mode' in props)) return <ConversationPanel {...props} />;
  const { snapshot, send } = props;
  const { connection } = snapshot.session;
  const detected = snapshot.detectedAgents;
  return (
    <div className={s.settingsStack}>
      <div className={s.settingsCard}>
        <div className={s.settingsRow}>
          <div className={s.settingsCopy}>
            <strong>默认 ACP 通道</strong>
            <small>
              {detected.length > 0
                ? '已在本机检测到 ' + detected.map((a) => a.command).join('、') + '，默认直接选用。'
                : '自动探测本机已安装的智能体适配器，或指定自定义命令。'}
            </small>
          </div>
          <AgentChannelSelect preferred={snapshot.preferredAgent} detected={detected} send={send} />
        </div>
      </div>

      <div className={s.settingsCard}>
        <div className={s.settingsRow}>
          <div className={s.settingsCopy}>
            <strong>运行状态</strong>
            <small>打开作品或切换通道时自动后台预热本地 ACP 会话，并缓存各通道的模型配置。</small>
          </div>
          <span className={s.statusPill} data-status={connection.status}>
            <i aria-hidden="true" />
            连接状态 · {CONNECTION_LABELS[connection.status]}
          </span>
        </div>
        {connection.status === 'ready' && (
          <div className={s.settingsMeta}>
            <div>
              <span>活跃通道</span>
              <code>活跃通道 · {connection.agentId ?? '宿主未提供'}</code>
            </div>
            <div>
              <span>会话标识</span>
              <code>会话 · {connection.sessionId}</code>
            </div>
          </div>
        )}
        {connection.status === 'failed' && (
          <p className={s.settingsAlert} role="alert">
            {connection.message}
          </p>
        )}
      </div>

      <div className={s.settingsCard}>
        <div className={s.settingsCardHead}>
          <Icon icon={Shield01Icon} size={15} />
          <strong>本地安全边界</strong>
          <Badge>只读工具桥</Badge>
        </div>
        <ul className={s.guardList}>
          <li>仅限访问当前打开的作品目录，不可读写全局配置或外部路径</li>
          <li>一切时间轴与画面修改须经宿主校验并生成修改卡，用户确认后生效</li>
          <li>已定稿锁定的片段与元素受硬性保护，智能体无法越权解锁</li>
        </ul>
      </div>
    </div>
  );
}
