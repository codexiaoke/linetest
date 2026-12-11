import { useState } from 'react';
import {
  type BuiltinProviderCatalog,
  type BuiltinDirectorConfig,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { Alert02Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon, Switch, TextField } from '../../shared/ui';
import a from './AgentSettings.module.css';
import { BuiltinModelPicker, formatContextWindow } from './BuiltinModelPicker';
import { BuiltinProviderPicker } from './BuiltinProviderPicker';

export const BUILTIN_DISCLOSURE =
  '对话文字和导演查看的抽帧截图会直接发送给所选模型厂商。原始素材、作品文件与配置保留在本机。用量由厂商直接计费。';

function preferredModel(provider?: BuiltinProviderCatalog['providers'][number]) {
  return provider?.models.find((m) => m.supportsImages)?.id ?? provider?.models[0]?.id ?? '';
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
  const [provider, setProvider] = useState<BuiltinDirectorConfig['provider']>(
    saved?.provider ??
      catalog.providers.find((p) => p.group === 'domestic')?.id ??
      catalog.providers[0]?.id ??
      'openai_compatible',
  );
  const entry = catalog.providers.find((p) => p.id === provider);
  const [model, setModel] = useState<string>(saved?.model ?? preferredModel(entry));
  const [address, setAddress] = useState(saved?.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const custom = provider === 'openai_compatible';
  const [customImages, setCustomImages] = useState(
    saved?.provider === 'openai_compatible' && saved.supportsImages,
  );
  const activeModelEntry = custom ? undefined : entry?.models.find((m) => m.id === model);
  const supportsImages = custom ? customImages : activeModelEntry?.supportsImages;
  const configured =
    saved?.apiKeyConfigured &&
    saved.provider === provider &&
    (!custom || saved.baseUrl === address.trim().replace(/\/+$/, ''));
  const savedProviderName = saved
    ? (catalog.providers.find((p) => p.id === saved.provider)?.name ??
      (saved.provider === 'openai_compatible' ? '自定义接口' : saved.provider))
    : undefined;
  const feedbackTone =
    message === '已保存' || message === '已连通' ? 'success' : message ? 'error' : undefined;

  async function submit(test: boolean) {
    if (pending) return;
    setPending(true);
    setMessage('');
    const config = {
      provider,
      model,
      ...(custom ? { baseUrl: address, supportsImages: customImages } : {}),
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
      setMessage(error instanceof Error ? error.message : '连接失败');
    } finally {
      setPending(false);
    }
  }

  const body = (
    <form
      className={a.detailRows}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      <div className={a.detailRowStacked}>
        <div className={a.rowLabel}>
          <strong>状态</strong>
          <small>
            {saved?.apiKeyConfigured
              ? `已配置 · ${savedProviderName} · ${saved.model}`
              : '尚未配置模型 Key，填写后即可作为 Linetest 导演使用'}
          </small>
        </div>
        <p className={a.disclosureNote}>{BUILTIN_DISCLOSURE}</p>
      </div>

      <h4 className={a.detailSectionTitle}>模型配置</h4>

      <div className={a.detailRow}>
        <div className={a.rowLabel}>
          <strong>模型厂商</strong>
          <small>按国内、海外与自定义 OpenAI 兼容接口选择</small>
        </div>
        <div className={a.rowControl}>
          <BuiltinProviderPicker
            value={provider}
            providers={catalog.providers}
            disabled={pending}
            onChange={(id) => {
              if (id === provider) return;
              setProvider(id);
              const restoreCustom = id === 'openai_compatible' && saved?.provider === id;
              setModel(
                restoreCustom
                  ? saved.model
                  : preferredModel(catalog.providers.find((p) => p.id === id)),
              );
              setAddress(restoreCustom ? (saved.baseUrl ?? '') : '');
              setCustomImages(restoreCustom && saved.supportsImages);
              setKey('');
              setMessage('');
            }}
          />
        </div>
      </div>

      <div className={a.detailRow}>
        <div className={a.rowLabel}>
          <strong>模型名称</strong>
          {activeModelEntry ? (
            <div className={a.capabilityRow}>
              {activeModelEntry.supportsImages && (
                <span className={a.capabilityChip} data-tone="accent">
                  支持看图
                </span>
              )}
              {activeModelEntry.reasoning && <span className={a.capabilityChip}>推理</span>}
              <span className={a.capabilityChip}>
                上下文 {formatContextWindow(activeModelEntry.contextWindow)}
              </span>
            </div>
          ) : (
            <small>{custom ? '填写上游接口返回的模型 ID' : '选择该厂商下的默认对话模型'}</small>
          )}
        </div>
        <div className={a.rowControl}>
          {custom ? (
            <TextField
              aria-label="模型名称"
              required
              value={model}
              disabled={pending}
              placeholder="例如 gpt-4.1 / deepseek-chat"
              onChange={(e) => {
                setModel(e.target.value);
                setMessage('');
              }}
            />
          ) : (
            <BuiltinModelPicker
              models={entry?.models ?? []}
              value={model}
              disabled={pending}
              onChange={(id) => {
                setModel(id);
                setMessage('');
              }}
            />
          )}
        </div>
      </div>

      {custom && (
        <div className={a.detailRow}>
          <div className={a.rowLabel}>
            <strong>接口地址</strong>
            <small>兼容 OpenAI Chat Completions 的 Base URL</small>
          </div>
          <div className={a.rowControl}>
            <TextField
              aria-label="接口地址"
              required
              type="url"
              value={address}
              disabled={pending}
              placeholder="https://api.example.com/v1"
              onChange={(e) => {
                setAddress(e.target.value);
                setKey('');
                setMessage('');
              }}
            />
          </div>
        </div>
      )}

      {custom && (
        <div className={a.detailRow}>
          <div className={a.rowLabel}>
            <strong>支持图片输入</strong>
            <small>开启后导演可查看画面抽帧进行视觉自检</small>
          </div>
          <div className={a.rowControl}>
            <Switch
              aria-label="支持图片输入"
              checked={customImages}
              disabled={pending}
              onChange={(checked) => {
                setCustomImages(checked);
                setMessage('');
              }}
            />
          </div>
        </div>
      )}

      <div className={a.detailRow}>
        <div className={a.rowLabel}>
          <strong>模型 Key</strong>
          <small>
            {configured ? '已安全保存，留空保存将保留原 Key' : '仅保存在本机，不会回显明文'}
          </small>
        </div>
        <div className={a.rowControl}>
          <TextField
            aria-label="模型 Key"
            autoComplete="new-password"
            type="password"
            value={key}
            disabled={pending}
            placeholder={configured ? '已配置' : '未配置模型 Key'}
            onChange={(e) => {
              setKey(e.target.value);
              setMessage('');
            }}
          />
        </div>
      </div>

      {!supportsImages && (
        <div className={a.warningBanner} role="note">
          <Icon icon={Alert02Icon} size={15} />
          <span>该模型不能查看画面截图，导演的视觉自检会受限</span>
        </div>
      )}

      <div className={a.actionFooter}>
        <div className={a.actionPrimaryGroup}>
          <Button
            type="submit"
            variant="primary"
            disabled={pending || !model.trim() || (!configured && !key)}
          >
            保存
          </Button>
          <Button
            type="button"
            variant="subtle"
            disabled={
              pending || !model.trim() || (custom && !address.trim()) || (!key && !configured)
            }
            onClick={() => void submit(true)}
          >
            连接测试
          </Button>
          {message && (
            <span role="status" className={a.feedbackStatus} data-tone={feedbackTone}>
              {message}
            </span>
          )}
        </div>
        <Button
          type="button"
          className={a.ghostLinkBtn}
          onClick={() => void send({ type: 'reveal_builtin_notices' })}
        >
          第三方许可
        </Button>
      </div>
    </form>
  );

  if (embedded) return body;
  return (
    <section className={a.detail} aria-label="Linetest 配置">
      <div className={a.detailHead}>
        <div className={a.detailTitle}>
          <h3>Linetest</h3>
        </div>
      </div>
      {body}
    </section>
  );
}
