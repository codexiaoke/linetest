import { useState } from 'react';
import type {
  BuiltinProviderAccount,
  BuiltinProviderCatalog,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Switch } from '../../../shared/ui';
import { BuiltinProviderPicker } from './BuiltinProviderPicker';
import { AccountEditor } from './builtin/AccountEditor';
import { ModelRouting } from './builtin/ModelRouting';
import { createAccount, customProvider, providerSummaries } from './builtin/accounts';
import s from './builtin/Providers.module.css';
import d from './AgentSettingsDetail.module.css';

export const BUILTIN_DISCLOSURE =
  '对话文字和导演查看的抽帧截图会直接发送给所选模型厂商，用量由厂商计费。联网查资料默认开启，导演可发送搜索词并读取公开网页，可随时在设置中关闭。原始素材、作品文件与配置保留在本机。';

/** 联网偏好不依赖模型目录，即使读取目录失败也能关闭联网。 */
export function WebResearchSettings({
  snapshot,
  send,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
}) {
  return (
    <section className={s.card} aria-label="联网查资料">
      <div className={s.line}>
        <strong>联网查资料</strong>
        <Switch
          aria-label="联网查资料"
          checked={snapshot.webResearch?.enabled ?? true}
          onChange={(enabled) =>
            void send({ type: 'save_web_research_config', config: { enabled } })
          }
        />
      </div>
      <small>
        导演可检索最新资料、读取公开网页。配置 DeepSeek Key 后可全网搜索，公开 HTTPS
        网页也可由本机安全读取。可随时关闭。
      </small>
    </section>
  );
}

/** 仅保留选中账号的 ID 或新账号初始值。保存后的账号列表和路由均以主进程快照为准。 */
export function BuiltinDirectorSettings({
  snapshot,
  catalog,
  send,
}: {
  snapshot: WorkbenchSnapshot;
  catalog: BuiltinProviderCatalog;
  send: Send;
}) {
  const accounts = providerSummaries(snapshot, catalog);
  const [selection, setSelection] = useState<string | BuiltinProviderAccount>(
    () =>
      accounts[0]?.id ??
      createAccount(
        catalog,
        catalog.providers.find((p) => p.id === 'deepseek')?.id ??
          catalog.providers.find((p) => p.group === 'domestic')?.id ??
          catalog.providers[0]?.id ??
          customProvider,
        crypto.randomUUID(),
      ),
  );
  const id = typeof selection === 'string' ? selection : selection.id;
  const selected =
    accounts.find((a) => a.id === id) ?? (typeof selection === 'string' ? accounts[0] : selection);
  function add(provider: string) {
    const account = createAccount(catalog, provider, crypto.randomUUID());
    const count = accounts.filter((a) => a.provider === provider).length;
    setSelection({ ...account, name: count ? account.name + ' ' + (count + 1) : account.name });
  }
  return (
    <div className={s.root}>
      <p className={d.disclosureNote}>{BUILTIN_DISCLOSURE}</p>
      <div className={s.columns}>
        <nav aria-label="厂商账号" className={s.rail}>
          <strong>厂商账号</strong>
          {accounts.map((a) => (
            <Button
              key={a.id}
              className={s.account}
              aria-pressed={a.id === selected?.id}
              onClick={() => setSelection(a.id)}
            >
              <strong>{a.name}</strong>
              <small>
                {a.provider} · {a.enabled ? '已启用' : '已停用'}
              </small>
              <small data-configured={a.apiKeyConfigured}>
                {a.apiKeyConfigured ? '已配置 Key' : '未配置 Key'}
              </small>
            </Button>
          ))}
          <BuiltinProviderPicker
            adding
            providers={catalog.providers}
            value=""
            disabled={false}
            onChange={add}
          />
        </nav>
        {selected && (
          <AccountEditor
            key={selected.id}
            account={selected}
            catalog={catalog}
            send={send}
            onDelete={() => setSelection(accounts.find((a) => a.id !== selected.id)?.id ?? '')}
          />
        )}
      </div>
      <ModelRouting
        accounts={accounts}
        catalog={catalog}
        routing={snapshot.builtinRouting}
        send={send}
      />
    </div>
  );
}
