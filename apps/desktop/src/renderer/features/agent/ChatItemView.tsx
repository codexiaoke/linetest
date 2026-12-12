import { Disclosure, Select } from '../../shared/ui';
import type { ReviewView } from './review-labels';
import {
  formatToolCallDisplay,
  stripDirectorDirectives,
  isInternalNoiseTool,
} from './turn-timeline';
import type { ChatItemViewModel } from './card-responses';
import { UserRequestCardView } from './UserRequestCardView';
import type { Send, WorkView } from '../../shared/model';
import { ChatMarkdown } from './ChatMarkdown';
import s from './ChatCards.module.css';
import { ClarificationCardView } from './ClarificationCardView';
import { ModificationCardView } from './ModificationCardView';
import { PermissionCardView } from './PermissionCardView';

type SessionConfigView = Extract<ChatItemViewModel, { kind: 'session_config' }>;

/** 以紧凑行内选择项呈现会话下发配置，原样回传对应的选项 ID。 */
export function ConfigSelect({ config, send }: { config: SessionConfigView; send: Send }) {
  return (
    <div className={s.configChip} title={config.label}>
      <Select
        aria-label={config.label}
        value={config.value}
        options={config.options.map((o) => ({ value: o.id, label: o.label }))}
        onChange={(value) => void send({ type: 'set_session_config', id: config.id, value })}
      />
    </div>
  );
}

/** 各卡按宿主状态启用操作；文本与思考过程按 T3 Code 的 Markdown 排版渲染。 */
export function ChatItemView({
  item,
  role = 'agent',
  send,
  previewId,
  assets = [],
  view,
  batchAccepting = false,
  focusPermission,
}: {
  item: ChatItemViewModel;
  role?: 'user' | 'agent' | 'system';
  send: Send;
  previewId: string | undefined;
  assets?: WorkView['work']['assets'];
  view?: ReviewView;
  batchAccepting?: boolean;
  focusPermission?: () => void;
}) {
  switch (item.kind) {
    case 'text':
      if (role === 'user') {
        return (
          <div className={s.userBubble}>
            <ChatMarkdown text={item.text} variant="bubble" />
          </div>
        );
      }
      if (role === 'system') {
        return <p className={s.messageText}>{item.text}</p>;
      }
      return <ChatMarkdown text={stripDirectorDirectives(item.text)} variant="prose" />;
    case 'thought':
      return (
        <div className={s.thoughtBlock}>
          <Disclosure title="思考过程">
            <div className={s.thoughtContent}>
              <ChatMarkdown text={stripDirectorDirectives(item.text)} variant="muted" />
            </div>
          </Disclosure>
        </div>
      );
    case 'tool_call':
      if (isInternalNoiseTool(item)) return null;
      return <p className={s.messageText}>{formatToolCallDisplay(item, view).label}</p>;
    case 'plan':
      return (
        <div className={s.thoughtBlock}>
          <Disclosure title={`执行计划（${item.entries.length}）`}>
            <div className={s.thoughtContent}>
              {item.entries.map((entry, idx) => (
                <p key={idx} className={s.messageText}>
                  {entry.content}
                </p>
              ))}
            </div>
          </Disclosure>
        </div>
      );
    case 'session_config':
      return <ConfigSelect config={item} send={send} />;
    case 'clarification':
      return <ClarificationCardView item={item} send={send} />;
    case 'user_request':
      return <UserRequestCardView item={item} assets={assets} send={send} />;
    case 'permission':
      return <PermissionCardView item={item} focusPermission={focusPermission} />;
    case 'modification':
      return (
        <ModificationCardView
          card={item.card}
          previewId={previewId}
          send={send}
          view={view}
          batchAccepting={batchAccepting}
        />
      );
  }
}
