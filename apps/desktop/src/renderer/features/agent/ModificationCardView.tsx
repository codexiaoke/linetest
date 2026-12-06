import type { Send } from '../../shared/model/workbench-view';
import { tuneCard, type Card } from './card-responses';
import s from '../../shared/styles/primitives.module.css';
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
        <span className={s.badge}>{STATUS[card.status]}</span>
      </header>
      <p>{card.summary}</p>
      {blocked && <p className={s.danger}>请先解锁涉及的片段或元素，再接受修改。</p>}
      <details>
        <summary>涉及命令 · {card.commands.length}</summary>
        {card.commands.map((c, i) => (
          <div key={i}>
            <code>{c.type}</code> {'clipId' in c ? c.clipId : ''}
          </div>
        ))}
      </details>
      {card.stagingScenePaths.map((path) => (
        <code key={path}>{path}</code>
      ))}
      <fieldset disabled={!pending && !blocked} className={s.form}>
        {card.tunableParams.map((p) => (
          <label key={p.id}>
            {p.label}
            {p.kind === 'slider' ? (
              <>
                <output>{p.value}</output>
                <input
                  aria-label={p.label}
                  type="range"
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  value={p.value}
                  onChange={(e) => tune(p.id, e.target.valueAsNumber)}
                />
              </>
            ) : p.kind === 'toggle' ? (
              <input
                type="checkbox"
                checked={p.value}
                onChange={(e) => tune(p.id, e.target.checked)}
              />
            ) : (
              <select value={p.value} onChange={(e) => tune(p.id, e.target.value)}>
                {p.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            )}
          </label>
        ))}
      </fieldset>
      {(pending || blocked) && (
        <div className={s.row}>
          <button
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
          </button>
          <button
            className={s.primary}
            disabled={blocked}
            onClick={() =>
              void send({ type: 'review_card', cardId: card.cardId, action: 'accept' })
            }
          >
            接受
          </button>
          <button
            onClick={() =>
              void send({ type: 'review_card', cardId: card.cardId, action: 'reject' })
            }
          >
            拒绝
          </button>
        </div>
      )}
    </article>
  );
}
