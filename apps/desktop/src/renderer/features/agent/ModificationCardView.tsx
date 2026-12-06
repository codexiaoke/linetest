import { Badge, Button, Disclosure, Select, Slider, Switch } from '../../shared/ui';
import type { Send } from '../../shared/model';
import { tuneCard, type Card } from './card-responses';
import { primitives as s } from '../../shared/styles';
import cards from './ChatCards.module.css';
const STATUS = {
  pending: '待审阅',
  blocked_by_lock: '定稿锁拦截',
  accepted: '已接受',
  rejected: '已拒绝',
};
/** 定稿锁拦截与是否允许试看、接受均由宿主卡片状态决定。 */
export function ModificationCardView({
  card,
  send,
  previewId,
}: {
  card: Card;
  send: Send;
  previewId: string | undefined;
}) {
  const blocked = card.status === 'blocked_by_lock',
    pending = card.status === 'pending',
    preview = card.cardId === previewId;
  const tune = (paramId: string, value: boolean | string | number) =>
    void send(tuneCard(card, paramId, value));
  return (
    <article className={[s.card, cards.modification].join(' ')} data-status={card.status}>
      <header>
        <h4>修改卡</h4>
        <Badge tone={blocked ? 'danger' : pending ? 'warning' : 'default'}>
          {STATUS[card.status]}
        </Badge>
      </header>
      <p>{card.summary}</p>
      {blocked && <p className={s.danger}>请先解锁涉及的片段或元素，再接受修改。</p>}
      <Disclosure title={'涉及命令 · ' + card.commands.length}>
        {card.commands.map((c, i) => (
          <div key={i}>
            <code>{c.type}</code> {'clipId' in c ? c.clipId : ''}
          </div>
        ))}
      </Disclosure>
      {card.stagingScenePaths.map((path) => (
        <code key={path}>{path}</code>
      ))}
      <fieldset disabled={!pending && !blocked} className={cards.params}>
        {card.tunableParams.map((p) => (
          <div key={p.id} className={cards.param}>
            <span>{p.label}</span>
            {p.kind === 'slider' ? (
              <>
                <output>{p.value}</output>
                <Slider
                  aria-label={p.label}
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  value={p.value}
                  disabled={!pending && !blocked}
                  onChange={(v) => tune(p.id, v)}
                />
              </>
            ) : p.kind === 'toggle' ? (
              <Switch
                aria-label={p.label}
                checked={p.value}
                disabled={!pending && !blocked}
                onChange={(v) => tune(p.id, v)}
              />
            ) : (
              <Select
                aria-label={p.label}
                value={p.value}
                disabled={!pending && !blocked}
                options={p.options.map((value) => ({ value, label: value }))}
                onChange={(v) => tune(p.id, v)}
              />
            )}
          </div>
        ))}
      </fieldset>
      {(pending || blocked) && (
        <div className={s.row}>
          <Button
            disabled={blocked}
            onClick={() =>
              void send({
                type: 'review_card',
                cardId: card.cardId,
                action: preview ? 'end_preview' : 'preview',
              })
            }
          >
            {preview ? '退出试看' : '试看'}
          </Button>
          <Button
            variant="primary"
            disabled={blocked}
            onClick={() =>
              void send({ type: 'review_card', cardId: card.cardId, action: 'accept' })
            }
          >
            接受
          </Button>
          <Button
            onClick={() =>
              void send({ type: 'review_card', cardId: card.cardId, action: 'reject' })
            }
          >
            拒绝
          </Button>
        </div>
      )}
    </article>
  );
}
