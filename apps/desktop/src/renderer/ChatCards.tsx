import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from './workbench-model';
import s from './Workbench.module.css';
import { clarificationResponse, permissionResponse, tuneCard } from './card-responses';
type Item = WorkbenchSnapshot['session']['messages'][number]['items'][number];
type FormCard = Extract<Item, { kind: 'clarification' }>;
type Config = Extract<Item, { kind: 'session_config' }>;
const STATUS = {
  pending: '待审阅',
  blocked_by_lock: '定稿锁拦截',
  accepted: '已接受',
  rejected: '已拒绝',
};
/** 展示会话下发的标签，原样回传对应的选项 ID。 */
export function ConfigSelect({ config, send }: { config: Config; send: Send }) {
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
function Clarification({ item, send }: { item: FormCard; send: Send }) {
  const [validation, setValidation] = useState('');
  const pending = item.status === 'pending';
  return (
    <form
      className={s.card}
      onSubmit={(e) => {
        e.preventDefault();
        try {
          const request = clarificationResponse(item, new FormData(e.currentTarget));
          setValidation('');
          void send(request);
        } catch (error) {
          setValidation(error instanceof Error ? error.message : String(error));
        }
      }}
    >
      <h4>澄清表单</h4>
      <p>{item.prompt}</p>
      {pending ? (
        <>
          <fieldset className={s.form}>
            {item.fields.map((f) => (
              <div key={f.id}>
                {f.kind === 'multiple_choice' ? (
                  <fieldset>
                    <legend>
                      {f.label}
                      {f.required ? ' *' : ''}
                    </legend>
                    {f.options.map((o) => (
                      <label className={s.check} key={o.id}>
                        <input type="checkbox" name={f.id} value={o.id} />
                        {o.label}
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <label>
                    {f.label}
                    {f.required ? ' *' : ''}
                    {f.kind === 'text' ? (
                      <input name={f.id} required={f.required} />
                    ) : (
                      <select name={f.id} required={f.required} defaultValue="">
                        <option value="">请选择</option>
                        {f.options.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                )}
              </div>
            ))}
          </fieldset>
          {validation && <p role="alert">{validation}</p>}
          <div className={s.row}>
            <button className={s.primary}>提交回答</button>
            <button type="button" onClick={() => void send(clarificationResponse(item, null))}>
              取消
            </button>
          </div>
        </>
      ) : (
        <small>{item.status === 'answered' ? '已回答' : '已取消'}</small>
      )}
    </form>
  );
}
/** 各卡按宿主状态启用操作；调参只触发 tune_card，接受操作由宿主单独处理。 */
export function ChatCard({
  item,
  send,
  previewId,
}: {
  item: Item;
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
      return <Clarification item={item} send={send} />;
    case 'permission':
      return (
        <article className={s.card}>
          <h4>权限确认</h4>
          <p className={s.messageText}>{item.description}</p>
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
    case 'modification': {
      const card = item.card,
        blocked = card.status === 'blocked_by_lock',
        pending = card.status === 'pending',
        preview = card.cardId === previewId;
      const tune = (paramId: string, value: boolean | string | number) =>
        void send(tuneCard(card, paramId, value));
      return (
        <article className={s.card} data-status={card.status}>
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
  }
}
