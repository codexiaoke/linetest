import { useState } from 'react';
import { userError, type Send } from '../../../shared/model';
import { primitives as s } from '../../../shared/styles';
import { Button, Checkbox, FieldLabel, Select, TextField } from '../../../shared/ui';
import { clarificationResponse, clarificationText, type Question } from '../review/card-responses';

export function ClarificationCardView({ item, send }: { item: Question; send: Send }) {
  const [validation, setValidation] = useState('');
  const prompt = clarificationText(item.prompt);
  const selected = item.selectedLabels?.map(clarificationText).join('、');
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
          setValidation(userError(error));
        }
      }}
    >
      <h4>导演想问你</h4>
      {prompt && <p>{prompt}</p>}
      {pending ? (
        <>
          <small>回答后导演会接着做</small>
          <fieldset className={s.form}>
            {item.fields.map((f) => (
              <div key={f.id}>
                {f.kind === 'multiple_choice' ? (
                  <fieldset>
                    <legend>
                      {clarificationText(f.label)}
                      {f.required ? ' *' : ''}
                    </legend>
                    {f.options.map((o) => (
                      <Checkbox
                        key={o.id}
                        name={f.id}
                        value={o.id}
                        label={clarificationText(o.label)}
                      />
                    ))}
                  </fieldset>
                ) : (
                  <FieldLabel>
                    {clarificationText(f.label)}
                    {f.required ? ' *' : ''}
                    {f.kind === 'text' ? (
                      <TextField name={f.id} required={f.required} />
                    ) : (
                      <Select
                        aria-label={clarificationText(f.label)}
                        name={f.id}
                        defaultValue=""
                        required={f.required}
                        options={[
                          { value: '', label: '请选择' },
                          ...f.options.map((o) => ({
                            value: o.id,
                            label: clarificationText(o.label),
                          })),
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
              先不回答
            </Button>
          </div>
        </>
      ) : (
        <small>
          {item.status === 'answered' ? '已回答' + (selected ? '：' + selected : '') : '已取消'}
        </small>
      )}
    </form>
  );
}
