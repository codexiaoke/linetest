import { useState } from 'react';
import {
  type BuiltinDirectorConfig,
  type BuiltinProviderCatalog,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { Alert02Icon } from '@hugeicons/core-free-icons';
import { userError, type Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import d from './AgentSettingsDetail.module.css';
import { BuiltinDirectorFields, computeBuiltinDirectorState } from './BuiltinDirectorFields';
import { resolveSavedProviderLabel } from './agent-settings-helpers';

export const BUILTIN_DISCLOSURE =
  '对话文字和导演查看的抽帧截图会直接发送给所选模型厂商。原始素材、作品文件与配置保留在本机。用量由厂商直接计费。';

function preferredModel(provider?: BuiltinProviderCatalog['providers'][number]): string {
  return provider?.models.find((m) => m.supportsImages)?.id ?? provider?.models[0]?.id ?? '';
}

function initialProvider(
  saved: WorkbenchSnapshot['builtinDirector'],
  catalog: BuiltinProviderCatalog,
): BuiltinDirectorConfig['provider'] {
  return (
    saved?.provider ??
    catalog.providers.find((p) => p.group === 'domestic')?.id ??
    catalog.providers[0]?.id ??
    'openai_compatible'
  );
}

function resolveFeedbackTone(message: string): 'success' | 'error' | undefined {
  if (!message) return undefined;
  return message === '已保存' || message === '已连通' ? 'success' : 'error';
}

function deriveDirectorStatus(
  saved: WorkbenchSnapshot['builtinDirector'],
  catalog: BuiltinProviderCatalog,
): string {
  if (!saved?.apiKeyConfigured) return '尚未配置模型 Key，填写后即可作为 Linetest 导演使用';
  return `已配置 · ${resolveSavedProviderLabel(saved, catalog)} · ${saved.model}`;
}

function nextProviderFields(
  id: string,
  saved: WorkbenchSnapshot['builtinDirector'],
  catalog: BuiltinProviderCatalog,
) {
  const restoreCustom = id === 'openai_compatible' && saved?.provider === id;
  return {
    model: restoreCustom ? saved.model : preferredModel(catalog.providers.find((p) => p.id === id)),
    address: restoreCustom ? (saved.baseUrl ?? '') : '',
    customImages: restoreCustom && saved.supportsImages,
  };
}

function BuiltinDirectorActions({
  saveDisabled,
  testDisabled,
  message,
  onTest,
  onNotices,
}: {
  saveDisabled: boolean;
  testDisabled: boolean;
  message: string;
  onTest: () => void;
  onNotices: () => void;
}) {
  return (
    <div className={d.actionFooter}>
      <div className={d.actionPrimaryGroup}>
        <Button type="submit" variant="primary" disabled={saveDisabled}>
          保存
        </Button>
        <Button type="button" variant="subtle" disabled={testDisabled} onClick={onTest}>
          连接测试
        </Button>
        {message && (
          <span role="status" className={d.feedbackStatus} data-tone={resolveFeedbackTone(message)}>
            {message}
          </span>
        )}
      </div>
      <Button type="button" className={d.ghostLinkBtn} onClick={onNotices}>
        第三方许可
      </Button>
    </div>
  );
}

/** 密码框只保存本次输入；切换目的地址时清空草稿，成功保存后用公开摘要显示配置状态。 */
export function BuiltinDirectorSettings({
  saved,
  catalog,
  send,
  embedded = false,
}: {
  saved: WorkbenchSnapshot['builtinDirector'];
  catalog: BuiltinProviderCatalog;
  send: Send;
  embedded?: boolean;
}) {
  const [provider, setProvider] = useState<BuiltinDirectorConfig['provider']>(() =>
    initialProvider(saved, catalog),
  );
  const [model, setModel] = useState<string>(() => {
    const entry = catalog.providers.find((p) => p.id === initialProvider(saved, catalog));
    return saved?.model ?? preferredModel(entry);
  });
  const [address, setAddress] = useState(saved?.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [customImages, setCustomImages] = useState(
    saved?.provider === 'openai_compatible' && saved.supportsImages,
  );
  const derived = computeBuiltinDirectorState({
    saved,
    catalog,
    provider,
    model,
    address,
    apiKey: key,
    customImages,
    pending,
  });

  async function submit(test: boolean) {
    if (pending) return;
    setPending(true);
    setMessage('');
    const config = {
      provider,
      model,
      ...(derived.custom ? { baseUrl: address, supportsImages: customImages } : {}),
      ...(key ? { apiKey: key } : {}),
    };
    try {
      if (test) {
        await window.linetest.dispatch({ type: 'test_builtin_director', config });
        setMessage('已连通');
      } else if (await send({ type: 'save_builtin_director', config })) {
        setKey('');
        setMessage('已保存');
      }
    } catch (error) {
      setMessage(userError(error, '连接失败，请检查设置。'));
    } finally {
      setPending(false);
    }
  }

  function handleChangeProvider(id: string) {
    if (id === provider) return;
    setProvider(id);
    const next = nextProviderFields(id, saved, catalog);
    setModel(next.model);
    setAddress(next.address);
    setCustomImages(next.customImages);
    setKey('');
    setMessage('');
  }

  const body = (
    <form
      className={d.detailRows}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      <div className={d.detailRowStacked}>
        <div className={d.rowLabel}>
          <strong>状态</strong>
          <small>{deriveDirectorStatus(saved, catalog)}</small>
        </div>
        <p className={d.disclosureNote}>{BUILTIN_DISCLOSURE}</p>
      </div>
      <h4 className={d.detailSectionTitle}>模型配置</h4>
      <BuiltinDirectorFields
        catalog={catalog}
        provider={provider}
        entry={derived.entry}
        model={model}
        address={address}
        apiKey={key}
        custom={derived.custom}
        customImages={customImages}
        configured={derived.configured}
        pending={pending}
        activeModelEntry={derived.activeModelEntry}
        onChangeProvider={handleChangeProvider}
        onChangeModel={(v) => {
          setModel(v);
          setMessage('');
        }}
        onChangeAddress={(v) => {
          setAddress(v);
          setKey('');
          setMessage('');
        }}
        onChangeCustomImages={(v) => {
          setCustomImages(v);
          setMessage('');
        }}
        onChangeApiKey={(v) => {
          setKey(v);
          setMessage('');
        }}
      />
      {!derived.supportsImages && (
        <div className={d.warningBanner} role="note">
          <Icon icon={Alert02Icon} size={15} />
          <span>该模型不能查看画面截图，导演的视觉自检会受限</span>
        </div>
      )}
      <BuiltinDirectorActions
        saveDisabled={derived.saveDisabled}
        testDisabled={derived.testDisabled}
        message={message}
        onTest={() => void submit(true)}
        onNotices={() => void send({ type: 'reveal_builtin_notices' })}
      />
    </form>
  );

  if (embedded) return body;
  return (
    <section className={d.detail} aria-label="Linetest 配置">
      <div className={d.detailHead}>
        <div className={d.detailTitle}>
          <h3>Linetest</h3>
        </div>
      </div>
      {body}
    </section>
  );
}
