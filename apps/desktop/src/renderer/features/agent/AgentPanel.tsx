import { Badge, Button, Icon, TextArea } from '../../shared/ui';
import { useEffect, useRef, useState } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import { AiChat02Icon, ArrowUpRight01Icon, Shield01Icon } from '@hugeicons/core-free-icons';
import type { ClipView, Send } from '../../shared/model';
import { ConfigSelect, ChatItemView } from './ChatItemView';
import { AgentChannelSelect } from './AgentChannelSelect';
import { SelectedClipQuickBar } from './SelectedClipQuickBar';

import s from './AgentPanel.module.css';
import cards from './ChatCards.module.css';
import { primitives as ui } from '../../shared/styles';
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
/** ACP 消息、权限及连接状态来自宿主；仅保留尚未提交的输入和本次请求的在途状态。 */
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
  const latestSelection = useRef(selection);
  useEffect(() => {
    latestSelection.current = selection;
  }, [selection]);
  const list = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  const { connection, messages, configOptions } = snapshot.session,
    view = snapshot.view;
  const state =
    sending && connection.status === 'ready' ? '生成中' : CONNECTION_LABELS[connection.status];
  useEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  return (
    <aside id="agent-sidebar" className={s.agent} aria-label="ACP 智能体">
      <header className={ui.panelHead}>
        <h2>
          <Icon icon={AiChat02Icon} />
          ACP 智能体
        </h2>
        <AgentChannelSelect preferred={snapshot.preferredAgent} send={send} />
        <span
          className={s.connection}
          role="status"
          aria-label={state}
          title={state}
          data-status={connection.status}
        />
      </header>
      {configOptions.length > 0 && (
        <div className={s.config}>
          {configOptions.map((c) => (
            <ConfigSelect key={c.id} config={c} send={send} />
          ))}
        </div>
      )}
      {connection.status === 'failed' && <p className={ui.danger}>{connection.message}</p>}
      <div
        ref={list}
        className={s.messages}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
        }}
      >
        {!messages.length && (
          <div className={s.agentEmpty}>
            <Icon icon={AiChat02Icon} size={27} />
            <h3>开始对话</h3>
            <p>
              {view.status === 'empty'
                ? '打开或新建作品后即可对话。'
                : '描述想改的镜头，或框选画面提问。'}
            </p>
          </div>
        )}
        {messages.map((m) => (
          <section key={m.id} className={cards.message} data-role={m.role}>
            <small>{{ user: '你', agent: '智能体', system: '系统' }[m.role]}</small>
            {m.items.map((item, i) => (
              <ChatItemView
                key={
                  'requestId' in item
                    ? item.requestId
                    : item.kind === 'modification'
                      ? item.card.cardId
                      : i
                }
                item={item}
                previewId={view.status === 'preview' ? view.cardId : undefined}
                send={send}
              />
            ))}
          </section>
        ))}
      </div>
      <div className={s.composer}>
        {clip && <SelectedClipQuickBar clip={clip} send={send} editable={view.status === 'base'} />}
        <form
          className={s.prompt}
          onSubmit={async (e) => {
            e.preventDefault();
            if (sending || capturing || !draft.trim() || view.status === 'empty') return;
            const context =
              selection ??
              (clip
                ? { clipId: clip.id, aspectRatio: view.work.aspectRatio, frameIndex: frame }
                : undefined);
            setSending(true);
            const ok = await send({
              type: 'send_prompt',
              text: draft.trim(),
              ...(context ? { selection: context } : {}),
            });
            setSending(false);
            if (ok) {
              setDraft('');
              if (latestSelection.current === selection) clearSelection();
            }
          }}
        >
          {selection && (
            <Button
              type="button"
              className={s.chip}
              aria-label="移除画布上下文"
              onClick={clearSelection}
            >
              {selection.region ? '画布选区' : (selection.elementId ?? '片段')} · 帧{' '}
              {selection.frameIndex}
              {capturing ? ' · 正在截图' : selection.image ? ' · 含截图' : ' · 仅选区信息'} ×
            </Button>
          )}
          <TextArea
            aria-label="智能体指令"
            placeholder="输入指令…"
            value={draft}
            disabled={sending || view.status === 'empty'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className={s.sendLine}>
            <small title="按住 Command 或 Ctrl 再按回车发送">⌘ / Ctrl ↵</small>
            <Button
              type="submit"
              variant="primary"
              disabled={sending || capturing || !draft.trim() || view.status === 'empty'}
            >
              {sending ? '生成中' : '发送'}
              <Icon icon={ArrowUpRight01Icon} />
            </Button>
          </div>
        </form>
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
  return (
    <div className={s.settingsStack}>
      <div className={s.settingsCard}>
        <div className={s.settingsRow}>
          <div className={s.settingsCopy}>
            <strong>默认 ACP 通道</strong>
            <small>选择自动探测本机已安装的智能体适配器，或指定固定通道。</small>
          </div>
          <AgentChannelSelect preferred={snapshot.preferredAgent} send={send} />
        </div>
      </div>

      <div className={s.settingsCard}>
        <div className={s.settingsRow}>
          <div className={s.settingsCopy}>
            <strong>运行状态</strong>
            <small>打开作品并发送首条消息时由主进程自动建立本地 ACP 会话。</small>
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
