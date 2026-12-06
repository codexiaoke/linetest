import type { Send } from '../../shared/model/workbench-view';
import { permissionResponse, type Permission } from './card-responses';
import s from '../../shared/styles/primitives.module.css';
import cards from './ChatCards.module.css';
export function PermissionCardView({ item, send }: { item: Permission; send: Send }) {
  return (
    <article className={s.card}>
      <h4>权限确认</h4>
      <p className={cards.messageText}>{item.description}</p>
      {item.response.status === 'pending' ? (
        <div className={s.row}>
          {item.options.map((o) => (
            <button key={o.id} onClick={() => void send(permissionResponse(item, o.id))}>
              {o.label}
            </button>
          ))}
          <button onClick={() => void send(permissionResponse(item, null))}>拒绝权限</button>
        </div>
      ) : (
        <small>
          {item.response.status === 'cancelled'
            ? '已拒绝'
            : '已选择 ' +
              (item.options.find(
                (o) => item.response.status === 'answered' && o.id === item.response.optionId,
              )?.label ?? item.response.optionId)}
        </small>
      )}
    </article>
  );
}
