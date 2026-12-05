import { useEffect, useRef, useState } from 'react';
import type {
  CanvasSelectionContext,
  ProvenanceSpec,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { AiChat02Icon, ArrowUpRight01Icon } from '@hugeicons/core-free-icons';
import { activeTake, command, type ClipView, type Send } from './workbench-model';
import { ConfigSelect, ChatCard } from './ChatCards';
import { Icon } from './Controls';
import { AgentSelect } from './AgentSelect';
import s from './Workbench.module.css';
function sourceText(src: ProvenanceSpec['source']) {
  switch (src.kind) {
    case 'code':
      return src.file + ' · L' + src.startLine + '–' + src.endLine;
    case 'data':
      return [src.file, src.sheet, src.range].filter(Boolean).join(' · ');
    case 'asset':
      return [src.assetId, src.origin].filter(Boolean).join(' · ');
    case 'screenshot':
      return src.origin;
  }
}
function ClipBar({ clip, send, editable }: { clip: ClipView; send: Send; editable: boolean }) {
  const payload = activeTake(clip)?.payload,
    ids = new Set([
      ...clip.locks.elementIds,
      ...(payload?.kind === 'primitive_scene' ? payload.objects.map((o) => o.id) : []),
    ]);
  return (
    <div className={s.clipBar} aria-label="选中片段快捷条">
      <header>
        <strong>{clip.title || clip.id}</strong>
        <button
          disabled={!editable}
          onClick={() =>
            void send(
              command({ type: clip.locks.locked ? 'unlock_clip' : 'lock_clip', clipId: clip.id }),
            )
          }
        >
          {clip.locks.locked ? '解锁片段' : '锁定片段'}
        </button>
      </header>
      <label className={s.row}>
        采用候选
        <select
          aria-label="采用候选"
          value={clip.activeTakeId}
          disabled={!editable || clip.locks.locked}
          onChange={(e) =>
            void send(command({ type: 'switch_take', clipId: clip.id, takeId: e.target.value }))
          }
        >
          {clip.takes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <details>
        <summary>
          出处 {clip.provenance.length} · 元素锁 {clip.locks.elementIds.length}
        </summary>
        {!clip.provenance.length && <small>暂无出处记录</small>}
        {clip.provenance.map((p) => (
          <p key={p.id}>{sourceText(p.source)}</p>
        ))}
        {Array.from(ids, (id) => (
          <button
            key={id}
            disabled={!editable}
            onClick={() =>
              void send(
                command({
                  type: clip.locks.elementIds.includes(id) ? 'unlock_clip' : 'lock_clip',
                  clipId: clip.id,
                  elementId: id,
                }),
              )
            }
          >
            {clip.locks.elementIds.includes(id) ? '解锁' : '锁定'}元素 · {id}
          </button>
        ))}
      </details>
    </div>
  );
}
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
export function AgentPanel({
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
  const state = {
    disconnected: '未连接',
    connecting: '连接中',
    ready: sending ? '生成中' : '已连接',
    failed: '连接失败',
  }[connection.status];
  useEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  return (
    <aside className={s.agent} aria-label="ACP 智能体">
      <header className={s.panelHead}>
        <h2>
          <Icon icon={AiChat02Icon} />
          智能体
        </h2>
        <span className={s.connection} data-status={connection.status}>
          {state}
        </span>
        <AgentSelect preferred={snapshot.preferredAgent} send={send} />
      </header>
      {configOptions.length > 0 && (
        <div className={s.config}>
          {configOptions.map((c) => (
            <ConfigSelect key={c.id} config={c} send={send} />
          ))}
        </div>
      )}
      {connection.status === 'failed' && <p className={s.danger}>{connection.message}</p>}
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
          <section key={m.id} className={s.message} data-role={m.role}>
            <small>{{ user: '你', agent: '智能体', system: '系统' }[m.role]}</small>
            {m.items.map((item, i) => (
              <ChatCard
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
        {clip && <ClipBar clip={clip} send={send} editable={view.status === 'base'} />}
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
            <button
              type="button"
              className={s.chip}
              aria-label="移除画布上下文"
              onClick={clearSelection}
            >
              {selection.region ? '画布选区' : (selection.elementId ?? '片段')} · 帧{' '}
              {selection.frameIndex}
              {capturing ? ' · 正在截图' : selection.image ? ' · 含截图' : ' · 仅选区信息'} ×
            </button>
          )}
          <textarea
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
            <small>ACP</small>
            <button
              className={s.primary}
              disabled={sending || capturing || !draft.trim() || view.status === 'empty'}
            >
              {sending ? '生成中' : '发送'}
              <Icon icon={ArrowUpRight01Icon} />
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
}
