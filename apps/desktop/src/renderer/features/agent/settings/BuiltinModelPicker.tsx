import { useState } from 'react';
import type {
  BuiltinCustomModel,
  BuiltinProviderAccount,
  BuiltinProviderCatalog,
} from '@linetest/contracts';
import { Button, Checkbox, TextField } from '../../../shared/ui';
import { ManualModel } from './builtin/ManualModel';
import { customModel, providerModels } from './builtin/accounts';
import s from './builtin/Providers.module.css';

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const thousands = Math.round(tokens / 1_000);
    return `${thousands}K`;
  }
  return tokens.toLocaleString('zh-CN');
}

/** 拉回的 ID 只有勾选才加入账号。目录模型的原生能力不能被同名网关条目覆盖。 */
export function BuiltinModelPicker({
  draft,
  catalog,
  fetched,
  update,
  onFetch,
  canFetch,
}: {
  draft: BuiltinProviderAccount;
  catalog: BuiltinProviderCatalog;
  fetched: string[];
  update: (patch: Partial<BuiltinProviderAccount>) => void;
  onFetch: () => void;
  canFetch: boolean;
}) {
  const [query, setQuery] = useState('');
  const [visionOnly, setVisionOnly] = useState(false);
  const official = catalog.providers.find((p) => p.id === draft.provider)?.models ?? [];
  const models = providerModels(draft, catalog);
  const known = new Set(models.map((m) => m.id));
  const extra = fetched.filter((id) => !known.has(id)).map((id) => customModel(id));
  const ids = draft.enabledModelIds;
  const needle = query.trim().toLowerCase();
  const visible = [...models, ...extra].filter(
    (m) =>
      (!visionOnly || m.supportsImages) && `${m.name ?? ''} ${m.id}`.toLowerCase().includes(needle),
  );
  function add(model: BuiltinCustomModel) {
    update({
      customModels: [...draft.customModels.filter((m) => m.id !== model.id), model],
      enabledModelIds: ids.includes(model.id) ? ids : [...ids, model.id],
    });
  }

  return (
    <>
      <div className={s.line}>
        <strong>启用模型 · {ids.length}</strong>
        <Button
          size="xs"
          variant="subtle"
          disabled={!canFetch}
          onClick={() => {
            setQuery('');
            setVisionOnly(false);
            onFetch();
          }}
        >
          拉取模型列表
        </Button>
      </div>
      {(models.length + extra.length > 4 || query || visionOnly) && (
        <div className={s.search}>
          <TextField
            type="search"
            aria-label="搜索模型"
            placeholder="搜索模型名称或 ID"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button aria-pressed={visionOnly} onClick={() => setVisionOnly(!visionOnly)}>
            仅看图
          </Button>
        </div>
      )}
      {visible.length > 0 ? (
        <div className={s.models}>
          {visible.map((m) => {
            const checked = ids.includes(m.id);
            const remote = !known.has(m.id);
            return (
              <div key={m.id} className={s.model}>
                <Checkbox
                  name="enabledModelIds"
                  value={m.id}
                  label={m.name ?? m.id}
                  defaultChecked={checked}
                  key={String(checked)}
                  onChange={(next) => {
                    if (remote && next) add(m);
                    else
                      update({
                        enabledModelIds: next ? [...ids, m.id] : ids.filter((id) => id !== m.id),
                      });
                  }}
                />
                <small>
                  {remote
                    ? '勾选添加 · 默认纯文字 · 上下文 128K'
                    : [
                        m.name && m.name !== m.id && m.id,
                        m.supportsImages && '支持看图',
                        m.reasoning && '推理',
                        '上下文 ' + formatContextWindow(m.contextWindow),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                </small>
              </div>
            );
          })}
        </div>
      ) : (
        <small>
          {models.length || extra.length ? '没有匹配的模型' : '请拉取模型列表或手动添加模型。'}
        </small>
      )}
      {models.length > 0 && !ids.length && (
        <small>请至少勾选一个模型。要停用账号，请关闭启用开关。</small>
      )}
      {ids.length > 0 && !models.some((m) => m.supportsImages && ids.includes(m.id)) && (
        <small>所选模型不能查看画面截图，可在下方选择视觉辅助模型。</small>
      )}
      <ManualModel official={official} models={draft.customModels} onAdd={add} />
    </>
  );
}
