import { useState, type FormEvent } from 'react';
import { PronunciationRuleSchema, type PronunciationRule } from '@linetest/contracts';
import { command, type Send } from '../../shared/model';
import { Button, Dialog, FieldLabel, Switch, TextField } from '../../shared/ui';
import s from './ScriptTab.module.css';

/** 词典草稿随弹窗打开，保存整组规则供宿主统一校验和撤销。 */
export function PronunciationDialog({
  rules,
  send,
  close,
}: {
  rules: readonly PronunciationRule[];
  send: Send;
  close: () => void;
}) {
  const [draft, setDraft] = useState(() => rules.map((rule) => ({ ...rule })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function update(id: string, changes: Partial<Omit<PronunciationRule, 'id'>>) {
    setDraft((previous) =>
      previous.map((rule) => (rule.id === id ? { ...rule, ...changes } : rule)),
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const parsed = PronunciationRuleSchema.array().safeParse(draft);
    if (!parsed.success) {
      setError('请为每条规则填写术语和读音。');
      return;
    }
    setError('');
    setSaving(true);
    try {
      if (await send(command({ type: 'set_pronunciation_dict', rules: parsed.data }))) close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog title="读音词典" size="wide" close={() => !saving && close()}>
      <form className={s.dictionary} aria-label="读音词典规则" onSubmit={save}>
        {!draft.length && <p className={s.muted}>暂无读音规则。</p>}
        {draft.map((rule, index) => (
          <div key={rule.id} className={s.ruleRow} role="group" aria-label={'规则 ' + (index + 1)}>
            <FieldLabel>
              术语
              <TextField
                required
                maxLength={80}
                value={rule.term}
                disabled={saving}
                onChange={(event) => update(rule.id, { term: event.currentTarget.value })}
              />
            </FieldLabel>
            <FieldLabel>
              读音
              <TextField
                required
                maxLength={120}
                value={rule.reading}
                disabled={saving}
                onChange={(event) => update(rule.id, { reading: event.currentTarget.value })}
              />
            </FieldLabel>
            <div className={s.actions}>
              <div className={s.actions}>
                <Switch
                  aria-label="区分大小写"
                  checked={rule.caseSensitive ?? false}
                  disabled={saving}
                  onChange={(caseSensitive) => update(rule.id, { caseSensitive })}
                />
                <span>区分大小写</span>
              </div>
              <Button
                size="xs"
                variant="danger"
                aria-label={'删除规则 ' + (index + 1)}
                disabled={saving}
                onClick={() =>
                  setDraft((previous) => previous.filter((item) => item.id !== rule.id))
                }
              >
                删除
              </Button>
            </div>
          </div>
        ))}
        {error && (
          <p role="alert" className={s.audioError}>
            {error}
          </p>
        )}
        <div className={s.dictionaryActions}>
          <Button
            disabled={saving}
            onClick={() =>
              setDraft((previous) => [
                ...previous,
                { id: crypto.randomUUID(), term: '', reading: '' },
              ])
            }
          >
            新增规则
          </Button>
          <Button disabled={saving} onClick={close}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? '保存中…' : '保存词典'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
