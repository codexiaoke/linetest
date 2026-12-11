import { useState } from 'react';
import {
  type BuiltinProviderCatalog,
  type BuiltinDirectorConfig,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, FieldLabel, Select, Switch, TextField } from '../../shared/ui';
import { primitives as p } from '../../shared/styles';
import s from './AgentPanel.module.css';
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
}: {
  saved: WorkbenchSnapshot['builtinDirector'];
  catalog: BuiltinProviderCatalog;
  send: Send;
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
  const supportsImages = custom
    ? customImages
    : entry?.models.find((m) => m.id === model)?.supportsImages;
  const configured =
    saved?.apiKeyConfigured &&
    saved.provider === provider &&
    (!custom || saved.baseUrl === address.trim().replace(/\/+$/, ''));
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
  return (
    <section className={s.settingsCard} aria-label="内置导演配置">
      <div className={s.settingsCopy}>
        <strong>内置导演</strong>
        <small>{BUILTIN_DISCLOSURE}</small>
      </div>
      <form
        className={p.form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
      >
        <div className={s.settingsCopy}>
          <span>模型厂商</span>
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
        <FieldLabel>
          模型名称
          {custom ? (
            <TextField
              required
              value={model}
              disabled={pending}
              onChange={(e) => {
                setModel(e.target.value);
                setMessage('');
              }}
            />
          ) : (
            <Select
              aria-label="模型名称"
              value={model}
              disabled={pending}
              options={(entry?.models ?? []).map((m) => ({
                value: m.id,
                label: [
                  m.name === m.id ? m.id : m.name + '（' + m.id + '）',
                  m.supportsImages && '支持看图',
                  m.reasoning && '推理',
                  '上下文 ' + m.contextWindow.toLocaleString('zh-CN'),
                ]
                  .filter(Boolean)
                  .join(' · '),
              }))}
              onChange={(id) => {
                setModel(id);
                setMessage('');
              }}
            />
          )}
        </FieldLabel>
        {custom && (
          <FieldLabel>
            支持图片输入
            <Switch
              aria-label="支持图片输入"
              checked={customImages}
              disabled={pending}
              onChange={(checked) => {
                setCustomImages(checked);
                setMessage('');
              }}
            />
          </FieldLabel>
        )}
        {!supportsImages && <small>该模型不能查看画面截图，导演的视觉自检会受限</small>}
        {custom && (
          <FieldLabel>
            接口地址
            <TextField
              required
              type="url"
              value={address}
              disabled={pending}
              onChange={(e) => {
                setAddress(e.target.value);
                setKey('');
                setMessage('');
              }}
            />
          </FieldLabel>
        )}
        <FieldLabel>
          模型 Key
          <TextField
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
        </FieldLabel>
        <div className={s.settingsRow}>
          <Button type="submit" disabled={pending || !model.trim() || (!configured && !key)}>
            保存
          </Button>
          <Button
            type="button"
            disabled={
              pending || !model.trim() || (custom && !address.trim()) || (!key && !configured)
            }
            onClick={() => void submit(true)}
          >
            连接测试
          </Button>
          <Button type="button" onClick={() => void send({ type: 'reveal_builtin_notices' })}>
            定位第三方许可
          </Button>
        </div>
        {message && <span role="status">{message}</span>}
      </form>
      <small>
        厂商与模型目录随内置导演版本更新（当前 Pi {catalog.piVersion}，目录生成于{' '}
        {catalog.generatedAt.slice(0, 10)}）
      </small>
    </section>
  );
}
