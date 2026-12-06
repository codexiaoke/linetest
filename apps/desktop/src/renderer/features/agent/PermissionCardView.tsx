import { Button } from '../../shared/ui';
import type { Send } from '../../shared/model';
import { permissionResponse, type Permission } from './card-responses';
import { primitives as s } from '../../shared/styles';
import cards from './ChatCards.module.css';
export function PermissionCardView({ item, send }: { item: Permission; send: Send }) {
  return (
    <article className={s.card}>
      <h4>权限确认</h4>
      <p className={cards.messageText}>{item.description}</p>
      {item.response.status === 'pending' ? (
        <div className={s.row}>
          {item.options.map((o) => (
            <Button key={o.id} onClick={() => void send(permissionResponse(item, o.id))}>
              {o.label}
            </Button>
          ))}
          <Button onClick={() => void send(permissionResponse(item, null))}>拒绝权限</Button>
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
