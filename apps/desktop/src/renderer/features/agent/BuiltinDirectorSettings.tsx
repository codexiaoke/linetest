import { useState } from 'react';
import {
  BUILTIN_MODEL_PROVIDERS,
  type BuiltinDirectorConfig,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, FieldLabel, Select, TextField } from '../../shared/ui';
import { primitives as p } from '../../shared/styles';
import s from './AgentPanel.module.css';

export const BUILTIN_DISCLOSURE =
  '对话文字和导演查看的抽帧截图会直接发送给所选模型厂商。原始素材、作品文件与配置保留在本机。用量由厂商直接计费。';
const options = Object.entries(BUILTIN_MODEL_PROVIDERS).map(([value, preset]) => ({
  value,
  label: preset.label,
}));

/** 密码框只保存本次输入；切换目的地址时清空草稿，成功保存后用公开摘要显示配置状态。 */
export function BuiltinDirectorSettings({
  saved,
  send,
}: {
  saved: WorkbenchSnapshot['builtinDirector'];
  send: Send;
}) {
  const [provider, setProvider] = useState<BuiltinDirectorConfig['provider']>(
    saved?.provider ?? 'deepseek',
  );
  const [model, setModel] = useState<string>(
    saved?.model ?? BUILTIN_MODEL_PROVIDERS.deepseek.model,
  );
  const [address, setAddress] = useState(saved?.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const custom = provider === 'openai_compatible';
  const configured =
    saved?.apiKeyConfigured &&
    saved.provider === provider &&
    (!custom || saved.baseUrl === address);
  async function submit(test: boolean) {
    if (pending) return;
    setPending(true);
    setMessage('');
    const config = {
      provider,
      model,
      ...(custom ? { baseUrl: address } : {}),
      ...(key ? { apiKey: key } : {}),
    };
    try {
      if (test) {
        await window.linetest.dispatch({ type: 'test_builtin_director', config });
        setMessage('连接成功');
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
        <FieldLabel>
          模型厂商
          <Select
            aria-label="模型厂商"
            value={provider}
            options={options}
            disabled={pending}
            onChange={(value) => {
              if (!Object.hasOwn(BUILTIN_MODEL_PROVIDERS, value)) return;
              const selected = value as BuiltinDirectorConfig['provider'];
              setProvider(selected);
              setModel(
                saved?.provider === selected
                  ? saved.model
                  : BUILTIN_MODEL_PROVIDERS[selected].model,
              );
              setAddress(saved?.provider === selected ? (saved.baseUrl ?? '') : '');
              setKey('');
              setMessage('');
            }}
          />
        </FieldLabel>
        <FieldLabel>
          模型名称
          <TextField
            required
            value={model}
            disabled={pending}
            onChange={(e) => {
              setModel(e.target.value);
              setMessage('');
            }}
          />
        </FieldLabel>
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
          <Button type="submit" disabled={pending}>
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
    </section>
  );
}
