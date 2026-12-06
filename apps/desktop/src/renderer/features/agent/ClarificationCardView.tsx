import { Button, Checkbox, FieldLabel, Select, TextField } from '../../shared/ui';
import { useState } from 'react';
import type { Send } from '../../shared/model';
import { clarificationResponse, type Question } from './card-responses';
import { primitives as s } from '../../shared/styles';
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
                      <Checkbox key={o.id} name={f.id} value={o.id} label={o.label} />
                    ))}
                  </fieldset>
                ) : (
                  <FieldLabel>
                    {f.label}
                    {f.required ? ' *' : ''}
                    {f.kind === 'text' ? (
                      <TextField name={f.id} required={f.required} />
                    ) : (
                      <Select
                        aria-label={f.label}
                        name={f.id}
                        defaultValue=""
                        required={f.required}
                        options={[
                          { value: '', label: '请选择' },
                          ...f.options.map((o) => ({ value: o.id, label: o.label })),
                        ]}
                      />
                    )}
                  </FieldLabel>
                )}
              </div>
            ))}
          </fieldset>
          {validation && <p role="alert">{validation}</p>}
          <div className={s.row}>
            <Button type="submit" variant="primary">
              提交回答
            </Button>
            <Button type="button" onClick={() => void send(clarificationResponse(item, null))}>
              取消
            </Button>
          </div>
        </>
      ) : (
        <small>{item.status === 'answered' ? '已回答' : '已取消'}</small>
      )}
    </form>
  );
}
