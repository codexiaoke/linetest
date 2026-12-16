import { useState } from 'react';
import type { BuiltinCustomModel } from '@linetest/contracts';
import { Button, Disclosure, FieldLabel, Switch, TextField } from '../../shared';
import { customModel } from './accounts';
import s from './Providers.module.css';

/** 拉取只能得到 ID，允许补填或更正目录外模型的实际能力。 */
export function ManualModel({
  official,
  models,
  onAdd,
}: {
  official: readonly BuiltinCustomModel[];
  models: readonly BuiltinCustomModel[];
  onAdd: (model: BuiltinCustomModel) => void;
}) {
  const [draft, setDraft] = useState(() => customModel(''));
  const [size, setSize] = useState(String(draft.contextWindow));
  const id = draft.id.trim();
  const duplicate = official.some((m) => m.id === id);
  const valid = /^\d+$/u.test(size) && Number.isSafeInteger(Number(size)) && Number(size) > 0;
  return (
    <Disclosure title="手动添加模型 ID">
      <div className={s.stack}>
        <div className={s.pair}>
          <FieldLabel>
            模型 ID
            <TextField
              aria-label="模型 ID"
              value={draft.id}
              onChange={(e) => {
                const value = e.target.value;
                const found = models.find((m) => m.id === value.trim());
                if (found) setSize(String(found.contextWindow));
                setDraft({ ...(found ?? draft), id: value });
              }}
            />
          </FieldLabel>
          <FieldLabel>
            上下文窗口（Token）
            <TextField
              aria-label="上下文窗口"
              inputMode="numeric"
              placeholder="如 128000 / 200000 / 1000000"
              value={size}
              onChange={(e) => setSize(e.target.value)}
            />
          </FieldLabel>
        </div>
        <div className={s.inline}>
          支持看图
          <Switch
            aria-label="支持看图"
            checked={draft.supportsImages}
            onChange={(supportsImages) => setDraft({ ...draft, supportsImages })}
          />
          支持推理
          <Switch
            aria-label="支持推理"
            checked={draft.reasoning}
            onChange={(reasoning) => setDraft({ ...draft, reasoning })}
          />
          <Button
            variant="subtle"
            disabled={!id || duplicate || !valid}
            onClick={() => {
              onAdd({ ...draft, id, contextWindow: Number(size) });
              setDraft(customModel(''));
              setSize('128000');
            }}
          >
            {models.some((m) => m.id === id) ? '更新模型' : '添加模型'}
          </Button>
        </div>
        {duplicate && <small>此模型已在官方目录中，请直接勾选。</small>}
        {!valid && <small>上下文窗口须为正整数。</small>}
      </div>
    </Disclosure>
  );
}
