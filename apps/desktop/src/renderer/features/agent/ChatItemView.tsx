import type { ChatItemViewModel } from './card-responses';
import type { Send } from '../../shared/model/workbench-view';
import s from './ChatCards.module.css';
import { ClarificationCardView } from './ClarificationCardView';
import { ModificationCardView } from './ModificationCardView';
import { PermissionCardView } from './PermissionCardView';
type SessionConfigView = Extract<ChatItemViewModel, { kind: 'session_config' }>;

/** 展示会话下发的标签，原样回传对应的选项 ID。 */
export function ConfigSelect({ config, send }: { config: SessionConfigView; send: Send }) {
  return (
    <label>
      {config.label}
      <select
        value={config.value}
        onChange={(e) =>
          void send({ type: 'set_session_config', id: config.id, value: e.target.value })
        }
      >
        {config.options.map((o) => (
          <option value={o.id} key={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
/** 各卡按宿主状态启用操作；调参只触发 tune_card，接受操作由宿主单独处理。 */
export function ChatItemView({
  item,
  send,
  previewId,
}: {
  item: ChatItemViewModel;
  send: Send;
  previewId: string | undefined;
}) {
  switch (item.kind) {
    case 'text':
      return <p className={s.messageText}>{item.text}</p>;
    case 'thought':
      return (
        <details className={s.thought}>
          <summary>思考过程</summary>
          <p>{item.text}</p>
        </details>
      );
    case 'session_config':
      return <ConfigSelect config={item} send={send} />;
    case 'clarification':
      return <ClarificationCardView item={item} send={send} />;

    case 'permission':
      return <PermissionCardView item={item} send={send} />;
    case 'modification':
      return <ModificationCardView card={item.card} previewId={previewId} send={send} />;
  }
}
