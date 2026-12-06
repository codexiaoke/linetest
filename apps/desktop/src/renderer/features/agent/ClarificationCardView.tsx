import { useState } from 'react';
import type { Send } from '../../shared/model/workbench-view';
import { clarificationResponse, type Question } from './card-responses';
import s from '../../shared/styles/primitives.module.css';
export function ClarificationCardView({ item, send }: { item: Question; send: Send }) {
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
