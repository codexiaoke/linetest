import { Disclosure, Select } from '../../shared/ui';
import type { ChatItemViewModel } from './card-responses';
import type { Send } from '../../shared/model';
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
        <div className={s.thoughtBlock}>
          <Disclosure title="思考过程">
            <p className={s.thoughtText}>{item.text}</p>
          </Disclosure>
        </div>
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
