import { useState } from 'react';
import type { BuiltinProviderAccount, BuiltinProviderCatalog } from '@linetest/contracts';
import { Button, Switch, userError, type Send } from '../../shared';
import { BuiltinDirectorFields } from '../BuiltinDirectorFields';
import { BuiltinModelPicker } from '../BuiltinModelPicker';
import { editAccount, providerInput, type Accounts } from './accounts';
import s from './Providers.module.css';
import d from '../AgentSettingsDetail.module.css';

type Props = {
  account: Accounts[number] | BuiltinProviderAccount;
  catalog: BuiltinProviderCatalog;
  send: Send;
  onDelete: () => void;
};

/** 每个账号独立挂载表单。拉取、测试和保存共享同一份经契约校验的请求参数。 */
export function AccountEditor({ account, catalog, send, onDelete }: Props) {
  const saved = 'apiKeyConfigured' in account ? account : undefined;
  const [draft, setDraft] = useState(() =>
    'apiKeyConfigured' in account ? editAccount(account, catalog) : account,
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [fetched, setFetched] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { configured, request } = providerInput(draft, saved);
  const canSave = Boolean(request && draft.enabledModelIds.length);

  function update(patch: Partial<BuiltinProviderAccount>) {
    if ('provider' in patch || 'baseUrl' in patch || 'apiFormat' in patch || 'apiKey' in patch)
      setFetched([]);
    setDraft({ ...draft, ...patch });
    setMessage('');
    setConfirmDelete(false);
  }

  async function submit(action: 'fetch' | 'save' | 'test' | 'delete') {
    if (pending) return;
    setPending(true);
    setMessage('');
    try {
      if (action === 'delete') {
        if (await send({ type: 'delete_builtin_provider', providerId: account.id })) onDelete();
        return;
      }
      if (!request) return;
      if (action === 'fetch') {
        const ids = await window.linetest.fetchBuiltinProviderModels?.(request);
        if (!ids) return setMessage('当前版本无法拉取模型，请手动添加。');
        const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
        setFetched(unique);
        setMessage(
          unique.length ? `已拉取 ${unique.length} 个模型` : '接口未返回模型，请手动添加。',
        );
      } else if (action === 'test') {
        await window.linetest.dispatch({
          type: 'test_builtin_provider',
          ...request,
          modelId: draft.enabledModelIds[0],
        });
        setMessage('已连通');
      } else if (await send({ type: 'save_builtin_provider', ...request })) {
        setDraft({ ...request.provider, apiKey: undefined });
        setMessage('已保存');
      }
    } catch (error) {
      const fallback = '操作失败，请检查账号和接口地址。';
      const reason = userError(error, fallback);
      const secret = request?.provider.apiKey;
      setMessage(secret && reason.includes(secret) ? fallback : reason);
    } finally {
      setPending(false);
    }
  }

  return (
    <fieldset disabled={pending} className={s.stack}>
      <div className={s.line}>
        <strong>{saved ? '账号设置' : '新账号'}</strong>
        <span className={s.inline}>
          启用
          <Switch
            aria-label="启用账号"
            checked={draft.enabled}
            onChange={(enabled) => update({ enabled })}
          />
        </span>
      </div>
      <BuiltinDirectorFields
        draft={draft}
        catalog={catalog}
        configured={configured}
        pending={pending}
        update={update}
      />
      {draft.baseUrl && !request && (draft.apiKey || configured) && (
        <small>请检查账号名称、HTTPS 接口地址和 Key。</small>
      )}
      <BuiltinModelPicker
        key={draft.provider}
        draft={draft}
        catalog={catalog}
        fetched={fetched}
        update={update}
        canFetch={Boolean(request)}
        onFetch={() => void submit('fetch')}
      />
      <div className={s.inline}>
        <Button variant="primary" disabled={!canSave} onClick={() => void submit('save')}>
          保存
        </Button>
        <Button variant="subtle" disabled={!canSave} onClick={() => void submit('test')}>
          连接测试
        </Button>
        {saved && (
          <Button
            variant="danger"
            onClick={() => (confirmDelete ? void submit('delete') : setConfirmDelete(true))}
          >
            {confirmDelete ? '确认删除账号' : '删除账号'}
          </Button>
        )}
        {confirmDelete && <Button onClick={() => setConfirmDelete(false)}>取消</Button>}
        <Button
          className={d.ghostLinkBtn}
          onClick={() => void send({ type: 'reveal_builtin_notices' })}
        >
          第三方许可
        </Button>
      </div>
      {message && (
        <span
          role="status"
          className={d.feedbackStatus}
          data-tone={message.startsWith('已') ? 'success' : 'error'}
        >
          {message}
        </span>
      )}
    </fieldset>
  );
}
